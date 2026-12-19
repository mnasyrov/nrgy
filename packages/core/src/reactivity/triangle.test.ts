import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { atom, compute, syncEffect } from './reactivity';

describe('direct and indirect reads of the same atom', () => {
  it.each([
    false,
    true,
  ])('keeps the first queue position across a read in batch (branch first = %s)', (branchFirst) => {
    const root = atom(1);
    const double = compute(() => root() * 2);
    const sum = compute(() =>
      branchFirst ? double() + root() : root() + double(),
    );
    const tail = compute(() => sum() + 1);
    const other = atom(0);
    const seen: string[] = [];
    const marker = syncEffect(other, (v) => seen.push('other' + v));
    const reader = syncEffect(tail, (v) => seen.push('tail' + v));
    seen.length = 0;

    batch(() => {
      root.set(2);
      expect(tail()).toBe(7);
      other.set(1);
      root.set(3);
      expect(seen).toEqual([]);
    });
    expect(seen).toEqual(['tail10', 'other1']);

    // The intermediate branch now has an independent reader.
    const extra = syncEffect(double, (v) => seen.push('double' + v));
    seen.length = 0;
    root.set(4);
    extra.destroy();
    root.set(5);
    expect(seen).toEqual(['double8', 'tail13', 'tail16']);
    reader.destroy();
    marker.destroy();
  });

  it('reconnects the branch selected by a detached read', () => {
    const root = atom(1);
    const odd = compute(() => root() * 2);
    const even = compute(() => -root());
    const sum = compute(() => {
      const value = root();
      const branch = value % 2 ? odd : even;
      return value + branch() + branch();
    });
    const tail = compute(sum);
    const seen: number[] = [];
    const first = syncEffect(tail, (v) => seen.push(v));
    root.set(2);
    first.destroy();
    root.set(3);
    expect(tail()).toBe(15);
    expect(seen).toEqual([5, -2]);

    const next = syncEffect(tail, (v) => seen.push(v));
    root.set(4);
    root.set(5);
    next.destroy();
    root.set(6);
    expect(tail()).toBe(-6);
    expect(seen).toEqual([5, -2, 15, -4, 25]);
  });

  it('reports successive branch errors and delivers the recovered sum once', () => {
    const root = atom(1);
    const branch = compute(() => {
      const value = root();
      if (value < 0) throw new Error(String(value));
      return value * 2;
    });
    const sum = compute(() => root() + branch());
    const seen: (number | string)[] = [];
    const reader = syncEffect(compute(sum), (v) => seen.push(v), {
      onError: (error) => seen.push((error as Error).message),
    });

    root.set(-1);
    root.set(-2);
    root.set(2);
    reader.destroy();
    expect(seen).toEqual([3, '-1', '-2', 6]);
  });
});
