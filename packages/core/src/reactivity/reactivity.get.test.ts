import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createAtomSubject } from '../utils/atomSubject';
import { readonlyAtom } from '../utils/readonlyAtom';
import { runAsUntracked } from '../utils/runAsUntracked';
import { atom, combineAtoms, compute, syncEffect } from './reactivity';
import type { Atom } from './types';

describe('Atom.get()', () => {
  it('keeps a stable reader that works without a receiver', () => {
    const count = atom(1);
    const { get, set } = count;
    expectTypeOf(get).toEqualTypeOf<() => number>();
    expect(get()).toBe(1);
    set(2);
    expect(get()).toBe(count());
    expect(count.get).toBe(get);
    count.destroy();
    expect(get()).toBe(count());
  });

  it('tracks both read forms and reuses the lazy computed value', () => {
    const value = atom(2);
    const calculate = vi.fn(() => value.get() + value());
    const total: Atom<number> = compute(calculate);
    const { get } = total;
    expect(calculate).not.toHaveBeenCalled();
    expect(get()).toBe(4);
    expect(total()).toBe(4);
    expect(calculate).toHaveBeenCalledTimes(1);

    const seen: number[] = [];
    const sub = syncEffect(compute(get), (v) => seen.push(v));
    value.set(3);
    expect(seen).toEqual([4, 6]);
    expect(total.get()).toBe(6);
    expect(calculate).toHaveBeenCalledTimes(2);
    sub.destroy();
  });

  it('respects untracked reads', () => {
    const count = atom(1);
    const offset = atom(2);
    const sum = compute(() => count.get() + runAsUntracked(offset.get));
    expect(sum.get()).toBe(3);
    offset.set(10);
    expect(sum.get()).toBe(3);
    count.set(2);
    expect(sum()).toBe(12);
  });

  it('reads shared state through views, readonly atoms and tuples', () => {
    const count = atom(0);
    const view = count.withUpdates({ get: (v, n: number) => v + n });
    const read = readonlyAtom(view);
    const pair = combineAtoms([view, read]);
    expectTypeOf(pair.get()).toEqualTypeOf<[number, number]>();
    expect(pair.get()).toEqual([0, 0]);
    view.updates.get(3);
    expect(view.get()).toBe(count());
    expect(read.get()).toBe(3);
    expect(pair.get()).toEqual([3, 3]);
  });

  it('propagates errors and recovery through the same reader', () => {
    const subject = createAtomSubject(0);
    const error = new Error('unavailable');
    subject.error(error);
    expect(subject.get).toThrow(error);
    expect(subject).toThrow(error);
    subject.next(1);
    expect(subject.get()).toBe(1);
    subject.destroy();
  });
});
