import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushMicrotasks } from '../internals/test/flushMicrotasks';
import {
  createMicrotaskScheduler,
  createSyncTaskScheduler,
} from './schedulers';

function rethrow(error: unknown): never {
  throw error;
}

function thrownBy(action: () => void): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected an exception');
}

describe('scheduler recovery', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it.each([
    ['sync', createSyncTaskScheduler],
    ['microtask', createMicrotaskScheduler],
  ] as const)('drains ready %s tasks once and preserves a nested pause', async (_, create) => {
    const queue = create<() => void>((task) => task());
    const first = new Error('first');
    const log: number[] = [];
    queue.pause();
    queue.schedule(() => {
      log.push(1);
      queue.schedule(() => log.push(4));
      throw first;
    });
    queue.schedule(() => {
      log.push(2);
      queue.pause();
      throw new Error('second');
    });
    queue.schedule(() => log.push(3));

    expect(
      thrownBy(() => {
        queue.resume();
        queue.execute();
      }),
    ).toBe(first);
    expect(log).toEqual([1, 2]);
    queue.schedule(() => log.push(5));
    queue.resume();
    await flushMicrotasks();
    expect(log).toEqual([1, 2, 3, 4, 5]);
    expect(queue.isEmpty()).toBe(true);
  });

  it('finishes nested tasks even when the first direct task throws', () => {
    const queue = createSyncTaskScheduler<() => void>((task) => task());
    const log: number[] = [];
    const error = thrownBy(() =>
      queue.schedule(() => {
        queue.schedule(() => {
          log.push(1);
          throw new Error('second');
        });
        queue.schedule(() => log.push(2));
        throw undefined;
      }),
    );
    expect(error).toBeUndefined();
    expect(log).toEqual([1, 2]);
    expect(queue.isEmpty()).toBe(true);
  });

  it('releases the source when no subscription can be returned', async () => {
    const { atom, compute, getAtomNode, syncEffect } = await import(
      './reactivity'
    );
    const source = atom(0);
    const query = compute(source);
    const failure = new Error('initial');
    const log: number[] = [];
    const disposed = vi.fn(() => rethrow(new Error('cleanup')));

    expect(
      thrownBy(() =>
        syncEffect(
          query,
          (value) => {
            log.push(value);
            if (value === 0) throw failure;
          },
          { onError: rethrow, onDestroy: disposed },
        ),
      ),
    ).toBe(failure);

    source.set(1);
    expect(log).toEqual([0]);
    expect(disposed).toHaveBeenCalledTimes(1);
    for (const input of [source, query]) {
      const list = getAtomNode(input).observerRefs;
      expect(list?.live ?? 0).toBe(0);
      expect(list?.items.length ?? 0).toBe(0);
    }
  });

  it('resumes all queues after onError throws at the end of a batch', async () => {
    const { atom, syncEffect, effect, RUNTIME } = await import('./reactivity');
    const source = atom(0);
    const first = new Error('action');
    const log: string[] = [];
    const sub = syncEffect(
      source,
      (v) => {
        if (v === 1) throw first;
      },
      { onError: rethrow },
    );

    expect(
      thrownBy(() =>
        RUNTIME.batch(() => {
          source.set(1);
          syncEffect(atom(1), () => log.push('sync'));
          effect(atom(2), () => log.push('async'));
          RUNTIME.microtaskScheduler.schedule(() => log.push('microtask'));
        }),
      ),
    ).toBe(first);
    expect(log).toEqual(['sync']);
    await flushMicrotasks();
    expect(log).toEqual(['sync', 'async', 'microtask']);

    syncEffect(atom(1), () => log.push('next sync'));
    effect(atom(2), () => log.push('next async'));
    RUNTIME.microtaskScheduler.schedule(() => log.push('next microtask'));
    RUNTIME.runEffects();
    expect(log.slice(3)).toEqual(['next sync', 'next async', 'next microtask']);
    sub.destroy();
  });

  it('preserves the original failure of a batch when a resumed task also throws', async () => {
    const { atom, syncEffect, RUNTIME: runtime } = await import('./reactivity');
    const first = new Error('batch');
    const log: string[] = [];
    expect(
      thrownBy(() =>
        runtime.batch(() => {
          runtime.batch(() => {
            syncEffect(atom(0), () => rethrow(new Error('second')), {
              onError: rethrow,
            });
            runtime.microtaskScheduler.schedule(() => log.push('ready'));
          });
          throw first;
        }),
      ),
    ).toBe(first);
    runtime.runEffects();
    expect(log).toEqual(['ready']);
  });

  it('flushes deferred effects and microtasks before propagating the first failure', async () => {
    const { atom, effect, RUNTIME } = await import('./reactivity');
    const first = new Error('deferred');
    const log: string[] = [];
    effect(
      atom(1),
      () => {
        effect(atom(2), () => log.push('nested'));
        throw first;
      },
      { onError: rethrow },
    );
    effect(atom(3), () => log.push('sibling'));
    RUNTIME.microtaskScheduler.schedule(() => log.push('microtask'));
    RUNTIME.microtaskScheduler.schedule(() => log.push('last'));

    expect(thrownBy(() => RUNTIME.runEffects())).toBe(first);
    expect(log).toEqual(['sibling', 'nested', 'microtask', 'last']);
    effect(atom(4), () => log.push('next'));
    await flushMicrotasks();
    expect(log).toEqual(['sibling', 'nested', 'microtask', 'last', 'next']);
  });

  it('does not leave siblings dirty after multiple callback failures', async () => {
    const { atom, syncEffect } = await import('./reactivity');
    const source = atom(0);
    const first = new Error('first');
    const second = new Error('second');
    const seen: number[] = [];
    const readers = [first, second].map((failure) =>
      syncEffect(
        source,
        (value) => {
          if (value === 1) throw failure;
        },
        { onError: rethrow },
      ),
    );
    const sibling = syncEffect(source, (value) => seen.push(value));
    expect(thrownBy(() => source.set(1))).toBe(first);
    source.set(2);
    expect(seen).toEqual([0, 1, 2]);
    sibling.destroy();
    for (const reader of readers) reader.destroy();
  });

  it.each([
    true,
    false,
  ])('keeps marked siblings reachable after a direct failure (derived = %s)', async (derived) => {
    const { atom, compute, syncEffect } = await import('./reactivity');
    const source = atom(0);
    const first = new Error('callback');
    const seen: number[] = [];
    const sub = syncEffect(
      source,
      (v) => {
        if (v === 1) throw first;
      },
      { onError: rethrow },
    );
    const sibling = syncEffect(derived ? compute(source) : source, (v) =>
      seen.push(v),
    );
    expect(thrownBy(() => source.set(1))).toBe(first);
    source.set(2);
    expect(seen).toEqual([0, 1, 2]);
    sibling.destroy();
    sub.destroy();
  });
});
