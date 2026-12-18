import { describe, expect, it, vi } from 'vitest';
import {
  atom,
  compute,
  effect,
  RUNTIME,
  syncEffect,
} from '../reactivity/reactivity';

import { batch } from './batch';
import { runEffects } from './runEffects';

describe('batch()', () => {
  it('should call the specified action', () => {
    const callback = vi.fn();
    batch(callback);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('should handle inner batch updates correctly', () => {
    const locks = [];

    locks.push(RUNTIME.batchLock);

    batch(() => {
      locks.push(RUNTIME.batchLock);

      batch(() => {
        locks.push(RUNTIME.batchLock);
      });

      locks.push(RUNTIME.batchLock);
    });

    locks.push(RUNTIME.batchLock);

    expect(locks).toEqual([0, 1, 2, 1, 0]);
  });

  it('should release lock on errors correctly', () => {
    const locks = [];

    locks.push(RUNTIME.batchLock);

    expect(() => {
      batch(() => {
        locks.push(RUNTIME.batchLock);

        batch(() => {
          locks.push(RUNTIME.batchLock);
          throw new Error();
        });

        locks.push(RUNTIME.batchLock);
      });
    }).toThrowError();

    locks.push(RUNTIME.batchLock);

    expect(locks).toEqual([0, 1, 2, 0]);
  });

  it('should defer all sync notifications of atoms until the action is finished', () => {
    const s1 = atom('foo');
    const s2 = atom('bar');
    const result = compute(() => `${s1()} ${s2()}`);

    const callback = vi.fn();
    syncEffect(result, callback);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith('foo bar');

    callback.mockClear();
    batch(() => {
      s1.set('Hello');
      s2.set('world!');
    });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith('Hello world!');
  });

  it('should defer all async notifications of atoms until the action is finished', async () => {
    const s1 = atom('foo');
    const s2 = atom('bar');
    const result = compute(() => `${s1()} ${s2()}`);

    const callback = vi.fn();
    effect(result, callback);
    runEffects();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith('foo bar');

    callback.mockClear();
    batch(() => {
      s1.set('Hello');
      s2.set('world!');
    });
    runEffects();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith('Hello world!');
  });

  it('preserves the first write position within each queue across nested batches', () => {
    const a = atom(0);
    const b = atom(0);
    const log: string[] = [];
    const subscriptions = [
      effect(a, (v) => log.push('later A' + v)),
      syncEffect(a, (v) => log.push('now A' + v)),
      effect(b, (v) => log.push('later B' + v)),
      syncEffect(b, (v) => log.push('now B' + v)),
    ];
    try {
      runEffects();
      log.length = 0;
      batch(() => {
        b.set(1);
        batch(() => a.set(2));
        b.set(3);
        expect(b()).toBe(3);
        runEffects();
        expect(log).toEqual([]);
      });
      expect(log).toEqual(['now B3', 'now A2']);
      runEffects();
      expect(log).toEqual(['now B3', 'now A2', 'later B3', 'later A2']);
    } finally {
      for (const sub of subscriptions) sub.destroy();
    }
  });

  it.each([
    true,
    false,
  ])('delivers direct readers in subscription order before a derived reader (sync = %s)', (sync) => {
    const a = atom(0);
    const log: string[] = [];
    const derived = effect(
      compute(() => a() * 2),
      (v) => log.push('derived' + v),
      { sync },
    );
    const first = effect(a, (v) => log.push('first' + v), { sync });
    const second = effect(a, (v) => log.push('second' + v), { sync });
    try {
      runEffects();
      log.length = 0;
      batch(() => a.set(1));
      if (!sync) expect(log).toEqual([]);
      runEffects();
      expect(log).toEqual(['first1', 'second1', 'derived2']);
    } finally {
      derived.destroy();
      first.destroy();
      second.destroy();
    }
  });

  it('keeps pending work ahead of a later cancellation and skips cancelled deliveries', () => {
    const a = atom(0);
    const b = atom(0);
    const log: string[] = [];
    const first = effect(a, (v) => log.push('pending' + v));
    const cancel = effect(b, (v) => {
      log.push('cancel' + v);
      if (v === 1) last.destroy();
    });
    const last = effect(b, (v) => log.push('last' + v));
    try {
      runEffects();
      log.length = 0;
      a.set(1);
      batch(() => {
        b.set(1);
        a.set(2);
      });
      expect(log).toEqual([]);
      runEffects();
      expect(log).toEqual(['pending2', 'cancel1']);
    } finally {
      first.destroy();
      cancel.destroy();
      last.destroy();
    }
  });
});
