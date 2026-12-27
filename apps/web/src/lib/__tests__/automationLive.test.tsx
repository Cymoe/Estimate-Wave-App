import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { getFunctionName } from 'convex/server';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stop = jest.fn();
let notify: () => void;
let result: { date: string } | undefined;
const client = {
  watchQuery: jest.fn((fn: Parameters<typeof getFunctionName>[0], args: { tick: number }) => ({
    fn, args,
    localQueryResult: () => result,
    onUpdate: (cb: () => void) => {
      notify = cb;
      return stop;
    },
  })),
};
jest.mock('convex/react', () => ({ useConvex: () => client }));

import { useAutomations } from '../live';

function Probe() {
  const board = useAutomations();
  return <span>{board?.date}</span>;
}

it('renews the current owner’s review query each minute and on tab return without dropping the open view', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(Date.parse('2026-11-21T05:59:00Z'));
  const el = document.createElement('div');
  const root = createRoot(el);
  try {
    result = { date: '2026-11-20' };
    await act(async () => root.render(<Probe />));
    const [fn, args] = client.watchQuery.mock.calls[0];
    expect(getFunctionName(fn)).toBe('opsAutomations:dashboard');
    expect(args).toEqual({ tick: Math.floor(Date.now() / 60000) });
    expect(el.textContent).toBe('2026-11-20');

    result = undefined;
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(client.watchQuery.mock.calls[1][1]).toEqual({ tick: args.tick + 1 });
    expect(el.textContent).toBe('2026-11-20');
    result = { date: '2026-11-21' };
    await act(async () => notify());
    expect(el.textContent).toBe('2026-11-21');

    jest.setSystemTime(Date.now() + 5 * 60_000);
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(client.watchQuery.mock.calls[2][1]).toEqual({ tick: args.tick + 6 });
  } finally {
    await act(async () => root.unmount());
    jest.useRealTimers();
  }
  expect(stop).toHaveBeenCalledTimes(3);
});
