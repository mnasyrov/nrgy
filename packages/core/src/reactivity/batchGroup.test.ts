import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { runEffects } from '../utils/runEffects';
import { atom, compute, effect, getAtomNode, RUNTIME } from './reactivity';

describe.each([true, false])('batch groups (sync = %s)', (sync) => {
  const options = { sync, waitChanges: true };

  it('drops the group on failure and skips a cancelled reader', () => {
    const input = atom(0);
    const seen: number[] = [];
    const first = effect(input, (v) => seen.push(v), options);
    const second = effect(input, (v) => seen.push(-v), options);
    const last = effect(input, () => seen.push(99), options);
    runEffects();
    const group = getAtomNode(input).observerRefs!;
    const failure = new Error('batch failed');

    expect(() =>
      batch(() => {
        batch(() => input.set(1));
        expect(RUNTIME.scheduledGroup).toBe(group);
        last.destroy();
        input.set(2);
        runEffects();
        expect(seen).toEqual([]);
        throw failure;
      }),
    ).toThrow(failure);
    expect(RUNTIME.scheduledGroup).toBeUndefined();
    runEffects();
    expect(seen).toEqual([2, -2]);
    first.destroy();
    second.destroy();
  });

  it('clears the group before a reader starts another batch', () => {
    const input = atom(0);
    const seen: number[] = [];
    const groups: unknown[] = [];
    const first = effect(
      input,
      (v) => {
        groups.push(RUNTIME.scheduledGroup);
        seen.push(v);
        if (v === 1) {
          batch(() => {
            input.set(2);
            input.set(3);
          });
        }
      },
      options,
    );
    const second = effect(input, (v) => seen.push(-v), options);
    runEffects();
    batch(() => input.set(1));
    expect(RUNTIME.scheduledGroup).toBeUndefined();
    runEffects();
    expect(seen).toEqual([1, -3, 3]);
    expect(groups).toEqual([undefined, undefined]);
    first.destroy();
    second.destroy();
  });

  it('invalidates a branch added to an already scheduled group', () => {
    const input = atom(0);
    const enabled = atom(false);
    const child = compute(() => (enabled() ? input() : -1));
    const seen: string[] = [];
    const first = effect(input, (v) => seen.push(`a${v}`), options);
    const second = effect(input, (v) => seen.push(`b${v}`), options);
    const derived = effect(child, (v) => seen.push(`c${v}`), options);
    runEffects();

    batch(() => {
      input.set(1);
      expect(RUNTIME.scheduledGroup).toBe(getAtomNode(input).observerRefs);
      enabled.set(true);
      expect(child()).toBe(1);
      input.set(2);
      expect(child()).toBe(2);
    });
    runEffects();
    expect(seen).toEqual(['a2', 'b2', 'c2']);
    first.destroy();
    second.destroy();
    derived.destroy();
  });
});
