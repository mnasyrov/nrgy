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
    expect(log).toEqual(['end', 'early', 'late']);
    expect(getAtomNode(end).observerRefs?.items ?? []).toHaveLength(0);
    for (const sub of [early, last, late]) sub.destroy();
    expect(log).toHaveLength(3);
  });
});
