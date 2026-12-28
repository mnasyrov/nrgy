import { describe, expect, it } from 'vitest';
import { atom, compute, getAtomNode, syncEffect } from './reactivity';
import type { Atom } from './types';

function chain(length: number) {
  const root = atom(0);
  let end: Atom<number> = root;
  for (let i = 0; i < length; i++) {
    const parent = end;
    end = compute(() => parent() + 1);
    end();
  }
  return { root, end };
}

describe('deep computed chains', () => {
  it('keeps the root connected across repeated writes', () => {
    const { root, end } = chain(2400);
    const values: number[] = [];
    const errors: unknown[] = [];
    const sub = syncEffect(end, (value) => values.push(value), {
      onError: (error) => errors.push(error),
    });
    for (let i = 1; i <= 5; i++) root.set(i);
    expect(errors).toEqual([]);
    expect(values).toEqual([2400, 2401, 2402, 2403, 2404, 2405]);
    expect(getAtomNode(root).observerRefs?.live).toBe(1);
    sub.destroy();
    expect(getAtomNode(root).observerRefs?.items ?? []).toHaveLength(0);
    root.set(6);
    expect(end()).toBe(2406);
    expect(values).toHaveLength(6);
  });
  it('destroys a long observed chain in depth-first order', () => {
    const { root, end } = chain(10000);
    const log: string[] = [];
    const early = syncEffect(root, () => {}, {
      onDestroy: () => log.push('early'),
    });
    const last = syncEffect(end, () => {}, {
      onDestroy: () => log.push('end'),
    });
    const late = syncEffect(root, () => {}, {
      onDestroy: () => log.push('late'),
    });
    root.destroy();
    // The cold reads in chain() attached no observers before early.
    expect(log).toEqual(['early', 'end', 'late']);
    expect(getAtomNode(end).observerRefs?.items ?? []).toHaveLength(0);
    for (const sub of [early, last, late]) sub.destroy();
    expect(log).toHaveLength(3);
  });
});

describe('validation of shared inputs', () => {
  it.each([2, 10, 11, 48])('reconnects a lazy fork at depth %i', (depth) => {
    const { root, end } = chain(depth);
    const other = atom(5);
    const gate = atom(true);
    const selected = compute(() => (gate() ? end() : other()));
    const joined = compute(() => selected() + end());

    expect(joined()).toBe(2 * depth);
    root.set(1);
    expect(joined()).toBe(2 * (depth + 1));
    gate.set(false);
    expect(joined()).toBe(depth + 6);
    expect(getAtomNode(root).observerRefs?.live ?? 0).toBe(0);

    const values: number[] = [];
    const sub = syncEffect(joined, (value) => values.push(value));
    gate.set(true);
    root.set(2);
    other.set(9);
    sub.destroy();
    expect(values).toEqual([depth + 6, 2 * (depth + 1), 2 * (depth + 2)]);
    expect(getAtomNode(root).observerRefs?.live).toBe(0);
    root.set(3);
    expect(joined()).toBe(2 * (depth + 3));
  });

  it('resets equality after destruction even when the first input changed', () => {
    const first = atom(0);
    const { root, end } = chain(32);
    const comparisons: number[] = [];
    const joined = compute(() => first() + end(), {
      equal: (previous, next) => {
        comparisons.push(previous);
        return previous === next;
      },
    });

    expect(joined()).toBe(32);
    first.set(1);
    root.destroy();
    expect(joined()).toBe(33);
    expect(comparisons).toEqual([]);
    first.set(2);
    expect(joined()).toBe(34);
    expect(comparisons).toEqual([33]);
  });
});
