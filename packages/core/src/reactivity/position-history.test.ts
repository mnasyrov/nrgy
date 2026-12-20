import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { runEffects } from '../utils/runEffects';
import { atom, compute, effect, getAtomNode, syncEffect } from './reactivity';

describe('input indexing on rotating branches', () => {
  it('ignores displaced inputs when deciding whether to build an index', () => {
    const selector = atom(0);
    const groups = Array.from({ length: 8 }, (_, i) =>
      Array.from({ length: 7 }, () => atom(i)),
    );
    const selected = compute(() => {
      const group = groups[selector()];
      let value = 0;
      for (const source of group) value += source();
      // Repeated reads do not add distinct inputs.
      return value + group[1]() - group[1]();
    });
    const node = getAtomNode(selected);
    if (!('dependencies' in node)) throw new Error('Expected a computation');
    const values: number[] = [];
    const sub = syncEffect(selected, (value) => values.push(value));
    try {
      for (let i = 1; i <= 40; i++) {
        selector.set(i % groups.length);
        expect(node.reads).toBe(8);
        expect(node.dependencies).toHaveLength(15);
        expect(node.bySource).toBeUndefined();
        expect(values[i]).toBe((i % groups.length) * 7);
      }
    } finally {
      sub.destroy();
    }
    expect(node.dependencies).toHaveLength(8);
    const retained = [selector, ...groups[selector()]];
    node.dependencies.forEach((ref, i) => {
      expect(ref.source).toBe(getAtomNode(retained[i]));
      expect(ref.index).toBe(-1);
    });
    for (const source of [selector, ...groups.flat()])
      expect(getAtomNode(source).observerRefs?.live ?? 0).toBe(0);
  });

  it('still indexes wide reads and preserves their order after reversal', () => {
    const reverse = atom(false);
    const inputs = Array.from({ length: 17 }, (_, i) => atom(i));
    const backward = [...inputs].reverse();
    const selected = compute(() => {
      const row = reverse() ? backward : inputs;
      let sum = row[0]();
      for (const input of row) sum += input();
      return sum;
    });
    const node = getAtomNode(selected);
    if (!('dependencies' in node)) throw new Error('Expected a computation');
    const log: number[] = [];
    const sub = syncEffect(selected, (v) => log.push(v));
    try {
      reverse.set(true);
      inputs[16].set(17);
      reverse.set(false);
      expect(log).toEqual([136, 152, 154, 137]);
      expect(node.bySource?.size).toBe(18);
      for (const ref of node.dependencies)
        expect(node.bySource?.get(ref.source)).toBe(ref);
    } finally {
      sub.destroy();
    }
  });
});

describe.each([true, false])('rotating input order (sync = %s)', (sync) => {
  it.each([
    2, 7, 17,
  ])('lets an active sibling cancel the reader of a returning group of %i', (width) => {
    const index = atom(0);
    const groups = Array.from({ length: 8 }, () =>
      Array.from({ length: width }, () => atom(0)),
    );
    const selected = compute(() => {
      let sum = 0;
      for (const source of groups[index()]) sum += source();
      return sum;
    });
    const first = groups[0][width - 1];
    const sibling = compute(first);
    const log: string[] = [];
    const reader = effect(selected, (v) => log.push('x' + v), { sync });
    const other = effect(
      sibling,
      (v) => {
        log.push('y' + v);
        if (v) reader.destroy();
      },
      { sync },
    );
    try {
      runEffects();
      // Leave the group long enough to disconnect its previous inputs.
      for (const i of [1, 2, 0, 1, 2, 3, 4, 5, 6, 7, 0]) {
        index.set(i);
        runEffects();
      }
      log.length = 0;
      batch(() => {
        first.set(1);
        expect(log).toEqual([]);
      });
      runEffects();
      expect(log).toEqual(['y1']);
      expect(getAtomNode(selected).observerRefs?.live ?? 0).toBe(0);
    } finally {
      reader.destroy();
      other.destroy();
    }

    const next = effect(selected, (v) => log.push('new' + v), { sync });
    try {
      runEffects();
      first.set(2);
      runEffects();
      expect(log).toEqual(['y1', 'new1', 'new2']);
    } finally {
      next.destroy();
    }
    for (const input of [index, ...groups.flat(), selected, sibling])
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
  });
});
it('indexes a growing list whose only new input is always first', () => {
  const count = atom(1);
  const inputs = Array.from({ length: 64 }, (_, i) => atom(i + 1));
  const selected = compute(() => {
    let sum = 0;
    for (let i = count() - 1; i >= 0; i--) sum += inputs[i]();
    return sum;
  });
  const node = getAtomNode(selected);
  if (!('dependencies' in node)) throw new Error('Expected a computation');
  for (let n = 1; n <= inputs.length; n++) {
    count.set(n);
    expect(selected()).toBe((n * (n + 1)) / 2);
  }
  expect(node.bySource?.size).toBe(inputs.length + 1);
  for (const ref of node.dependencies)
    expect(node.bySource?.get(ref.source)).toBe(ref);
  inputs[0].set(2);
  expect(selected()).toBe(2081);
});

it('does not build an index for a repeated read at the threshold', () => {
  const wide = atom(false);
  const inputs = Array.from({ length: 16 }, (_, i) => atom(i));
  const selected = compute(() => {
    const n = wide() ? 16 : 15;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += inputs[i]();
    return sum + inputs[1]();
  });
  const node = getAtomNode(selected);
  if (!('dependencies' in node)) throw new Error('Expected a computation');
  expect(selected()).toBe(106);
  expect(node.reads).toBe(16);
  expect(node.bySource).toBeUndefined();
  wide.set(true);
  expect(selected()).toBe(121);
  expect(node.bySource?.size).toBe(17);
});

it('indexes failed inputs even when only the first input is new', () => {
  const count = atom(1);
  const error = new Error('failed input');
  const inputs = Array.from({ length: 64 }, () =>
    compute<number>(() => {
      throw error;
    }),
  );
  const selected = compute(() => {
    const n = count();
    let caught = 0;
    // The old first input moves to the end, so the rest are in place.
    for (let i = -1; i < n - 1; i++) {
      try {
        inputs[i === -1 ? n - 1 : i]();
      } catch (e) {
        if (e !== error) throw e;
        caught++;
      }
    }
    return caught;
  });
  const node = getAtomNode(selected);
  if (!('dependencies' in node)) throw new Error('Expected a computation');
  const values: number[] = [];
  const sub = syncEffect(selected, (v) => values.push(v));
  try {
    for (let n = 2; n <= inputs.length; n++) count.set(n);
    expect(values).toEqual(inputs.map((_, i) => i + 1));
    expect(node.bySource?.size).toBe(inputs.length + 1);
    for (const ref of node.dependencies)
      expect(node.bySource?.get(ref.source)).toBe(ref);
  } finally {
    sub.destroy();
  }
  for (const input of inputs)
    expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
});
