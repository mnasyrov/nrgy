import { describe, expect, it } from 'vitest';
import { createScope } from '../scope/createScope';
import { batch } from '../utils/batch';
import { runEffects } from '../utils/runEffects';
import { atom, compute, effect, getAtomNode, syncEffect } from './reactivity';

describe('effect ownership', () => {
  it('invalidates old positions before cleanup replaces the parent', () => {
    const left = atom(0);
    const right = atom(10);
    const switchToRight = atom(false);
    const selected = compute(() => (switchToRight() ? right() : left()));
    const scope = createScope();
    const seen: number[] = [];

    syncEffect(selected, () => {}, {
      onDestroy() {
        expect(oldSibling.index).toBe(-1);
        switchToRight.set(true);
        scope.syncEffect(selected, (v) => seen.push(v));
        scope.syncEffect(selected, (v) => seen.push(-v));
        // The second slot now belongs to a different effect.
        sibling.destroy();
      },
    });
    const sibling = syncEffect(selected, () => {});
    const oldSibling = getAtomNode(selected).observerRefs!.items[1]!;
    left.destroy();
    sibling.destroy();
    right.set(11);

    expect(oldSibling.source).toBeUndefined();
    expect(seen).toEqual([10, -10, 11, -11]);
    scope.destroy();
    expect(getAtomNode(right).observerRefs!.live).toBe(0);
  });

  it('clears the source on the effect itself before a throwing cleanup', () => {
    const input = atom(0);
    const failure = new Error('cleanup');
    const { destroy } = syncEffect(input, () => {}, {
      onDestroy() {
        expect(owner.source).toBeUndefined();
        throw failure;
      },
    });
    const owner = getAtomNode(input).observerRefs!.items[0]!;
    expect(owner.node).toBe(owner);
    expect(owner.source).toBe(getAtomNode(input));
    expect(destroy).toThrow(failure);
    destroy();
    expect(getAtomNode(input).observerRefs!.items).toHaveLength(0);
  });
});

describe.each([true, false])('queued effects (sync = %s)', (sync) => {
  it('detaches both edges but delivers only the uncancelled final value', () => {
    const input = atom(0);
    const seen: number[] = [];
    const options = { sync, waitChanges: true };
    const first = effect(input, (v) => seen.push(v), options);
    const second = effect(input, (v) => seen.push(-v), options);
    runEffects();
    const [a, b] = getAtomNode(input).observerRefs!.items;

    batch(() => {
      input.set(1);
      input.destroy();
      for (const edge of [a!, b!]) {
        expect(edge.index).toBe(-1);
        expect(edge.source).toBeUndefined();
      }
      second.destroy();
    });
    runEffects();
    first.destroy();
    expect(seen).toEqual([1]);
  });

  it('keeps delivery order after reverse removal and reconnection', () => {
    const input = atom(0);
    const child = compute(input);
    const seen: number[] = [];
    const options = { sync, waitChanges: true };
    const readers = Array.from({ length: 64 }, (_, i) =>
      effect(input, () => seen.push(i), options),
    );
    runEffects();
    batch(() => {
      input.set(1);
      while (readers.length > 3) readers.pop()!.destroy();
    });
    runEffects();
    expect(seen).toEqual([0, 1, 2]);

    for (const value of [2, 3]) {
      seen.length = 0;
      const derived = effect(child, () => seen.push(4), options);
      const direct = effect(input, () => seen.push(3), options);
      runEffects();
      batch(() => input.set(value));
      runEffects();
      expect(seen).toEqual([0, 1, 2, 3, 4]);
      direct.destroy();
      derived.destroy();
    }
    for (const reader of readers) reader.destroy();
    expect(getAtomNode(input).observerRefs!.items).toHaveLength(0);
    expect(getAtomNode(child).observerRefs!.items).toHaveLength(0);
  });
});
