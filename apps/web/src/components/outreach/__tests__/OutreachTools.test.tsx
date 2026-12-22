import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AgeCheckSheet } from '../AgeCheckSheet';
import type { FreePassStatus, OutreachContact, OutreachListSummary } from '../../../lib/api';
import { SavedMatches } from '../SavedMatches';
import { LeadOceanDiagnostics } from '../LeadOceanDiagnostics';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = (id: string) => ({ id, name: 'Owner Example', status: 'new', kinds:['land'], enrichment: {} } as OutreachContact);
const lists = ['Large parcels', 'Small parcels'].map((title, i) =>
  ({ id: 'list' + i, who: 'land', title, rowCount: 2 } as OutreachListSummary));
let report: (Partial<FreePassStatus> & {evidence?: boolean}) | null;
const mockContacts = jest.fn(async () => ({ rows: [row('2'), row('3'), { ...row('4'), known: true }] }));
const mockAges=jest.fn();
const mockReport = jest.fn();
const mockOceanCheck = jest.fn();
const mockOceanRun = jest.fn();
const mockSavedReview = jest.fn();
const mockReview = jest.fn();
const mockStart = jest.fn();
const mockApprove = jest.fn(async () => ({ chargedAtMost: 200, more: false, generation: 11 }));
jest.mock('../../../lib/api', () => ({ outreachAPI: {
  watchAgeChecks: (_:string, cb:(v:unknown)=>void)=>{cb({lead:false,usa:'off',report:null});return ()=>{}},
  checkAges:(...args:unknown[])=>mockAges(...args),
  checkLeadOcean:(...args: unknown[])=>mockOceanCheck(...args),
  runLeadOcean:(...args: unknown[])=>mockOceanRun(...args),
  reviewSavedOcean:(...args: unknown[])=>mockSavedReview(...args),
  fieldReview:(...args: unknown[])=>mockReview(...args),
  watchCompanyReport: (org:string, listId:string, onChange:(v: unknown)=>void) => {
    mockReport(org,listId);
    onChange(report);
    return () => {};
  },
  contacts: (...args: []) => mockContacts(...args),
  startFreePass: (...args: unknown[]) => mockStart(...args),
  approveFreePage: (...args: []) => mockApprove(...args),
} }));

let root: Root;
let el: HTMLDivElement;
beforeEach(() => {
  jest.clearAllMocks();
  report = null;
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); });
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
const click = async (text: string) => act(async () => button(text).click());

test('age checks require separate confirmation and never run contact lookups', async () => {
  await act(async () => root.render(<AgeCheckSheet organizationId="org" rows={[row('1'), row('2')]} list={lists[0]} lists={lists}
    filtered={false} onClose={jest.fn()} onRefresh={jest.fn()} />));
  expect(mockContacts).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLInputElement>('details input')!.click());
  await click('Check ages only');
  expect(document.body.textContent).toContain('3 unique owners');
  expect(mockAges).not.toHaveBeenCalled();
  await click('Confirm age check');
  expect(mockAges).toHaveBeenCalledWith('org',['1','2','3'],false);
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('filtered age checks only include individuals in this view', async () => {
  const rows: OutreachContact[] = [row('1'), row('1'), {...row('2'),company:'Firm LLC'}, {...row('3'),status:'skip'}];
  await act(async () => root.render(<AgeCheckSheet organizationId="org" rows={rows} list={lists[0]} lists={lists}
    filtered onClose={jest.fn()} onRefresh={jest.fn()} />));
  expect(document.querySelector('details')).toBeNull();
  await click('Check ages only');
  await click('Confirm age check');
  expect(mockAges).toHaveBeenCalledWith('org',['1'],false);
  expect(mockContacts).not.toHaveBeenCalled();
});

async function openInvestors(stats:Record<string,number>) {
  report = { stats, evidence: !!(stats.oceanSaved || stats.oceanCached) };
  await act(async()=>root.render(<SavedMatches organizationId="org" listId="list0" rows={[row('1')]}/>));
  expect(mockReport).toHaveBeenCalledWith('org','list0');
  expect(el.textContent).not.toMatch(/Run LeadOcean|Resume free pass|Free first pass/);
}

test('LeadOcean shows aggregate decisions separately from the selected investor’s anonymous profiles',async()=>{
  await openInvestors({
    oceanV2:1,oceanPriorSearches:30,oceanCounts:15,oceanSearches:5,oceanMissingState:7,oceanEmpty:4,oceanRefined:2,oceanCapped:1,
    oceanReturned:10,oceanConfirmed:2,oceanProbable:3,oceanRejected:5,oceanMasked:1,oceanReasonEmployer:2,
    oceanReasonWeakAffiliation:3,oceanReasonNameMismatch:5,oceanEnriched:2,oceanNoContacts:1,oceanRevealRejected:1,
    oceanProfile1_rejected_nameMismatch:1,
  });
  expect(el.textContent).toContain('2 confirmed · 3 probable · 5 rejected');
  expect(el.textContent).toContain('Searches in the previous run');
  expect(el.textContent).toContain('Missing fields on search profiles');
  expect(el.textContent).toContain('Masked profiles without a full check');
  expect(el.textContent).toContain('Searches with no results');
  expect(el.textContent).toContain('Searches broadened or narrowed');
  expect(el.textContent).toContain('Searches flagged for completeness');
  expect(el.textContent).toContain('This run didn’t record the individual completeness triggers.');
  expect(el.textContent).not.toContain('next-page token');
  expect(el.textContent).toContain('No clear link to the investor');
  expect(el.textContent).toContain('Identity failed the full profile check');
  expect(el.textContent).not.toContain('Profile 1');
  expect(mockReview).not.toHaveBeenCalled();
  mockReview.mockResolvedValueOnce({result:'No additional confirmed match',at:Date.now(),stats:{
    oceanV2:1,oceanRejected:1,oceanProbable:1,oceanProfile1_rejected_nameMismatch:1,
    oceanProfile2_probable_weakLocation:1,oceanProfile3_rejected_unrecognized:1,
  }});
  await act(async()=>{
    const select=el.querySelector('select')!;
    select.value='1';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(mockReview).toHaveBeenCalledWith('org','list0','1');
  expect(el.textContent).toContain('Profile 1 · rejected · Name conflicts with the filing');
  expect(el.textContent).toContain('Profile 2 · probable · Location needs more evidence');
  expect(el.textContent).not.toMatch(/oceanProfile|oceanV2|oceanReason|unrecognized/);
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
});

test('distinguish each search warning, count flagged searches once, and explain overlap', async () => {
  await openInvestors({
    oceanV2:1,oceanCounts:4,oceanSearches:3,oceanCapped:3,oceanOverLimit:1,oceanCursor:2,oceanDepth:1,
    oceanMoreTotal:1,oceanSizeChanged:1,oceanInvalidPage:1,oceanExpected:4,oceanReturned:3,
    oceanSaved:2,oceanCached:1,oceanUnstored:1,oceanReasonIncomplete:2,oceanProbable:2,
    oceanProfile1_probable_incomplete:1,oceanProfile1_score:95,oceanCursorSecret:123456789,
  });
  const details = [...el.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent?.includes('LeadOcean match details'))!;
  const values = Object.fromEntries([...details.querySelectorAll('dt')].map(dt => [dt.textContent,dt.nextElementSibling?.textContent]));
  expect(values).toMatchObject({
    'Searches flagged for completeness':'3',
    'Over the search limit before fetching profiles':'1',
    'Provider returned a next-page token':'2',
    'Provider reached its search depth limit':'1',
    'Reported total exceeds profiles returned':'1',
    'Results differed from the initial count':'1',
    'Invalid or inconsistent page information':'1',
    'Profiles expected from sizing':'4',
    'Profiles returned before reuse':'3',
    'Profiles saved for review':'2',
    'Saved pages reused':'1',
    'Pages ineligible for storage':'1',
    'Search may be incomplete':'2',
  });
  expect(details.textContent).toContain('One search can trigger several flags.');
  expect(el.textContent).not.toMatch(/Profile 1|95\/100|123456789|oceanCursorSecret|didn’t record/);
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
});

test('show scored evidence on an anonymous saved profile review without printing arbitrary fields', async () => {
  const stats = {
    oceanCached:1,oceanProbable:2,oceanScopeChanged:1,
    oceanProfile1_probable_incomplete:1,oceanProfile1_score:95,
    oceanProfile1_signal_fullName:1,oceanProfile1_signal_linkedEmployer:1,oceanProfile1_signal_officerPlace:1,
    oceanProfile1_signal_sensitive:1,oceanProfile2_probable_weakLocation:1,oceanProfile2_score:123456789,
    oceanProfile6_probable_weakAffiliation:1,oceanProfile1_probable_constructor:1,
  };
  await act(async()=>root.render(<LeadOceanDiagnostics investor defaultOpen stats={stats}/>));
  expect(el.querySelector('details')?.open).toBe(true);
  expect(el.textContent).toContain('Search area changed since this page was saved');
  expect(el.textContent).toContain('Profile 1 · probable · Search may be incomplete · Evidence 95/100 · full name, related company, officer location');
  expect(el.textContent).toContain('Profile 2 · probable · Location needs more evidence');
  expect(el.textContent).toContain('A high score can’t override a conflict or an incomplete search.');
  expect(el.textContent).not.toMatch(/sensitive|constructor|123456789|Profile 6|oceanProfile|next-page token/);
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
});

test('recheck all saved matches separately from the original report, without starting or checking an account', async()=>{
  await openInvestors({oceanSaved:2,oceanProbable:2});
  expect(mockSavedReview).not.toHaveBeenCalled();
  mockSavedReview.mockResolvedValueOnce({rows:[{contactId:'1',at:Date.now(),stats:{
    oceanConfirmed:1,oceanCached:1,oceanProfile2_confirmed_employer:1,oceanProfile2_score:90,
  }}],unavailable:0,next:'cursor'}).mockResolvedValueOnce({rows:[],unavailable:1,next:null});
  await click('Recheck saved matches');
  expect(mockSavedReview.mock.calls).toEqual([['org','list0',undefined],['org','list0','cursor']]);
  expect(el.textContent).toContain('1 with a confirmed identity');
  expect(el.textContent).toContain('1 unavailable or changed');
  mockReview.mockResolvedValueOnce({result:'No additional confirmed match',at:Date.now(),stats:{oceanProbable:1}});
  await act(async()=>{
    const select=el.querySelector('select')!;
    select.value='1';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(el.textContent).toContain('No additional confirmed match');
  expect(el.textContent).toContain('Evidence 90/100');
  expect(el.textContent).toContain('No credits');
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('no offer to recheck old probable results without retained evidence',async()=>{
  await openInvestors({oceanProbable:55,oceanCapped:45});
  expect(button('Recheck saved matches')).toBeUndefined();
  expect(el.textContent).toContain('no saved profiles to recheck');
  expect(mockSavedReview).not.toHaveBeenCalled();
});
