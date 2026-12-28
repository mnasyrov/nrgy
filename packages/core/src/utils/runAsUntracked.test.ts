import { describe, expect, it, vi } from 'vitest';

import {
  atom,
  batch,
  compute,
  effect,
  runAsUntracked,
  runEffects,
  syncEffect,
} from '../index';
import { AtomUpdateError } from '../reactivity/reactivity';

describe('runAsUntracked()', () => {
  it('should call the specified action and return its result', () => {
    const callback = vi.fn(() => 'result');

    expect(runAsUntracked(callback)).toBe('result');
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('should not subscribe the current reactive context to atoms read inside the callback', () => {
    const a = atom(1);
    const b = atom(10);
    const c = atom(100);

    const result = compute(() => {
      const trackedA = a();
      const untrackedB = runAsUntracked(() => b());
      const trackedC = c();
      return trackedA + untrackedB + trackedC;
    });

    const history: number[] = [];
    effect(result, (value) => history.push(value));
    runEffects();

    expect(history).toEqual([111]);

    b.set(11);
    runEffects();
    expect(history).toEqual([111]);

    c.set(101);
    runEffects();
    expect(history).toEqual([111, 113]);
  });

  it('should restore the tracked context after the callback finishes', () => {
    const a = atom(1);
    const b = atom(10);
    const c = atom(100);

    const result = compute(() => {
      const trackedA = a();
      runAsUntracked(() => b());
      const trackedC = c();
      return trackedA + trackedC;
    });

    const spy = vi.fn();
    effect(result, spy);
    runEffects();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith(101);

    b.set(11);
    runEffects();
    expect(spy).toHaveBeenCalledTimes(1);

    c.set(101);
    runEffects();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith(102);
  });

  it.each([
    'set',
    'update',
    'mutate',
    'withUpdates',
  ] as const)('rejects %s inside compute before callbacks or notifications', (method) => {
    const equal = vi.fn(Object.is);
    const change = vi.fn((state: { count: number }) => {
      state.count++;
      return state;
    });
    const target = atom({ count: 0 }, { label: 'target', equal }).withUpdates({
      increment: change,
    });
    const writes = {
      set: () => target.set({ count: 1 }),
      update: () => target.update(change),
      mutate: () => target.mutate(change),
      withUpdates: () => target.updates.increment(),
    };
    const notify = vi.fn();
    const sub = syncEffect(target, notify);
    const result = compute(() => runAsUntracked(writes[method]));

    expect(result).toThrow(new AtomUpdateError('SourceAtom target'));
    expect(change).not.toHaveBeenCalled();
    expect(equal).not.toHaveBeenCalled();
    expect(target()).toEqual({ count: 0 });
    expect(notify).toHaveBeenCalledTimes(1);
    sub.destroy();
  });

  it('keeps the outer write guard across nested reads, batches and retries', () => {
    const input = atom(1);
    const target = atom(0);
    const inner = compute(() => input() * 2);
    const outer = compute(() => {
      const value = input();
      return runAsUntracked(() => {
        const doubled = inner();
        if (value === 1) batch(() => runAsUntracked(() => target.set(doubled)));
        return doubled;
      });
    });

    expect(() => runAsUntracked(outer)).toThrow(AtomUpdateError);
    expect(outer).toThrow(AtomUpdateError);
    expect(target()).toBe(0);
    runAsUntracked(() => input.set(2));
    expect(outer()).toBe(4);
    target.set(3);
    expect(target()).toBe(3);
  });

  it('keeps the write guard while comparing computed values', () => {
    const source = atom(1);
    const target = atom(0);
    const value = compute(source, {
      equal: () => {
        runAsUntracked(() => target.set(1));
        return false;
      },
    });

    expect(value()).toBe(1);
    source.set(2);
    expect(value).toThrow(AtomUpdateError);
    expect(target()).toBe(0);
  });

  it('keeps the write guard when a nested effect reads its source', () => {
    const source = atom(1);
    const target = atom(0);
    const wrapped = new Proxy(source, {
      apply() {
        const value = source();
        runAsUntracked(() => target.set(value));
        return value;
      },
    });
    const onError = vi.fn();
    const subscribe = compute(() => syncEffect(wrapped, () => {}, { onError }));
    const sub = subscribe();
    expect(onError).toHaveBeenCalledWith(expect.any(AtomUpdateError));
    expect(target()).toBe(0);
    source.set(2);
    expect(target()).toBe(2);
    sub.destroy();
  });

  it('reports a rejected write to the effect and allows its action to write after recovery', () => {
    const source = atom(1);
    const target = atom(0);
    const result = compute(() => {
      const value = source();
      if (value === 1) runAsUntracked(() => target.set(value));
      return value;
    });

    const onError = vi.fn();
    const sub = effect(
      result,
      (value) => runAsUntracked(() => target.set(value)),
      { onError },
    );
    runEffects();
    expect(onError).toHaveBeenCalledWith(expect.any(AtomUpdateError));
    expect(target()).toBe(0);
    source.set(2);
    runEffects();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(target()).toBe(2);
    sub.destroy();
  });

  it('should work in sync effects without tracking nested reads', () => {
    const source = atom(0);
    const nested = atom(10);

    const sourceHistory: number[] = [];
    syncEffect(source, (value) => {
      sourceHistory.push(value);

      runAsUntracked(() => {
        nested();
      });
    });

    expect(sourceHistory).toEqual([0]);

    nested.set(11);
    expect(sourceHistory).toEqual([0]);

    source.set(1);
    expect(sourceHistory).toEqual([0, 1]);
  });
});
