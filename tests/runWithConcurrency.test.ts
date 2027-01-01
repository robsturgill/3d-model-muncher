import { describe, it, expect } from 'vitest';
import { runWithConcurrency } from '../src/utils/runWithConcurrency';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('runWithConcurrency', () => {
  it('never runs more than the limit at once, and runs every item', async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    const result = await runWithConcurrency(Array.from({ length: 25 }, (_, i) => i), 4, async i => {
      peak = Math.max(peak, ++active);
      await tick();
      seen.push(i);
      active--;
    });
    expect(peak).toBe(4);
    expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    expect(result).toEqual({ succeeded: 25, failed: [], notStarted: [] });
  });

  it('carries on past failures and returns each failed item with its error', async () => {
    const result = await runWithConcurrency([1, 2, 3, 4, 5, 6], 2, async i => {
      await tick();
      if (i % 3 === 0) throw new Error(`no ${i}`);
    });
    expect(result.succeeded).toBe(4);
    expect(result.failed.map(f => [f.item, (f.error as Error).message])).toEqual([[3, 'no 3'], [6, 'no 6']]);
    expect(result.notStarted).toEqual([]);
  });

  it('starts nothing new once told to stop, but lets running items finish', async () => {
    let stop = false;
    const finished: number[] = [];
    const result = await runWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async i => {
      if (i === 3) stop = true;
      await tick();
      finished.push(i);
    }, { shouldStop: () => stop });
    expect(finished).toEqual([1, 2, 3]);
    expect(result).toEqual({ succeeded: 3, failed: [], notStarted: [4, 5, 6, 7] });
  });

  it('reports progress after each item', async () => {
    const progress: [number, number][] = [];
    await runWithConcurrency([1, 2, 3], 1, async i => {
      if (i === 2) throw new Error('x');
    }, { onProgress: (ok, bad) => progress.push([ok, bad]) });
    expect(progress).toEqual([[1, 0], [1, 1], [2, 1]]);
  });

  it('does nothing with no items', async () => {
    const result = await runWithConcurrency([], 4, async () => { throw new Error('called'); });
    expect(result).toEqual({ succeeded: 0, failed: [], notStarted: [] });
  });
});
