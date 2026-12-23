import { outreachAPI } from '../api';

const mockQuery = jest.fn();
const mockAction = jest.fn();
const mockMutation = jest.fn();
const mockWatch = jest.fn();
jest.mock('../convex', () => ({
  convex: {
    query: (...args: unknown[]) => mockQuery(...args),
    action: (...args: unknown[]) => mockAction(...args),
    mutation: (...args: unknown[]) => mockMutation(...args),
    watchQuery: (...args: unknown[]) => mockWatch(...args),
  },
}));
jest.mock('../../../convex/_generated/api', () => ({
  api: {
    outreach: { enrich: 'enrich', retryFailed: 'retryFailed', retryNewSources: 'retryNewSources' },
    outreachReceipts: { review: 'review', reprocess: 'reprocess' },
    outreachCosts: { latest: 'latest', campaign: 'campaign' },
  },
}));

const providerBudget = { runKey: 'test-run', capCents: 0 };
const list = { organizationId: 'org', listId: 'selected' };

beforeEach(() => jest.clearAllMocks());

it('sends a zero cap unchanged, and omits the budget on independent research requests', async () => {
  await outreachAPI.enrich('org', ['one'], ['email'], undefined, true, 'selected', providerBudget);
  await outreachAPI.enrich('org', ['two'], ['research'], 'Question', undefined, null);
  expect(mockMutation.mock.calls).toEqual([
    ['enrich', { ...list, contactIds: ['one'], fields: ['email'], bulk: true, providerBudget }],
    ['enrich', { organizationId: 'org', listId: null, contactIds: ['two'], fields: ['research'], question: 'Question' }],
  ]);
});

it.each(['retryFailed', 'retryNewSources'] as const)('sends a budget to %s only for the approved run', async (method) => {
  await outreachAPI[method]('org', true, 'selected', providerBudget);
  await outreachAPI[method]('org', false, 'selected', providerBudget);
  expect(mockMutation.mock.calls).toEqual([
    [method, { ...list, dryRun: true }],
    [method, { ...list, dryRun: false, providerBudget }],
  ]);
});

it('subscribes only to the selected list and stops delivering updates after it closes', () => {
  const unsub = jest.fn();
  const render = jest.fn();
  const report = { ...providerBudget, usedMicros: 0, blocked: 4 };
  const onUpdate = jest.fn(() => unsub);
  mockWatch.mockReturnValue({ localQueryResult: () => report, onUpdate });
  const stop = outreachAPI.watchCosts('org', 'selected', render, jest.fn());
  expect(mockWatch).toHaveBeenCalledWith('latest', list);
  expect(render).toHaveBeenCalledWith(report);
  stop();
  expect(unsub).toHaveBeenCalledTimes(1);
  expect(mockMutation).not.toHaveBeenCalled();
});

it('reads only the requested receipt page and rechecks by ID without invoking a paid lookup', async () => {
  await outreachAPI.reviewReceipts('org', 'selected', 'next');
  await outreachAPI.reviewReceipts('org', undefined);
  expect(mockQuery.mock.calls).toEqual([['review', { ...list, cursor: 'next' }], ['review', { organizationId: 'org' }]]);
  expect(mockAction).not.toHaveBeenCalled();
  await outreachAPI.reprocessReceipt('org', 'selected', 'one');
  expect(mockAction.mock.calls).toEqual([['reprocess', { ...list, id: 'one' }]]);
  expect(mockMutation).not.toHaveBeenCalled();
});

it('watches only the selected campaign without buying anything and ignores late updates after closing', () => {
  const balance = { capMicros: 19_800_000, usedMicros: 19_799_999, remainingMicros: 1 };
  const render = jest.fn();
  const stop = jest.fn();
  let refresh!: () => void;
  mockWatch.mockReturnValue({
    localQueryResult: () => balance,
    onUpdate: (notify: () => void) => { refresh = notify; return stop; },
  });
  const close = outreachAPI.watchCampaignCosts('org', 'selected', render, jest.fn());
  expect(mockWatch).toHaveBeenCalledWith('campaign', list);
  expect(render).toHaveBeenCalledWith(balance);
  close();
  refresh();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(render).toHaveBeenCalledTimes(1);
  expect(mockMutation).not.toHaveBeenCalled();
  expect(mockAction).not.toHaveBeenCalled();
});
