import { describe, expect, it } from 'vitest';
import { createScope } from '../scope/createScope';
import { runEffects } from '../utils/runEffects';
import { atom, compute, syncEffect } from './reactivity';

describe('repeated writes through a shared computation', () => {
  it('keeps a pending deferred reader in its original queue position', () => {
    const scope = createScope();
    const input = atom(0);
    const shared = compute(input);
    const trigger = atom(0);
    const marker = atom(0);
    const seen: string[] = [];
    scope.syncEffect(shared, (v) => seen.push('a' + v));
    scope.syncEffect(shared, (v) => seen.push('b' + v));
    scope.effect(shared, (v) => seen.push('late' + v));
    scope.effect(trigger, (v) => {
      if (!v) return;
      // A duplicate task for the previous write would jump this marker.
      marker.set(v);
      input.set(v);
    });
    scope.effect(marker, (v) => seen.push('marker' + v));
    runEffects();
    for (let i = 1; i <= 40; i++) {
      input.set(i);
      runEffects();
    }

    seen.length = 0;
    input.set(41);
    trigger.set(43);
    input.set(42);
    expect(seen).toEqual(['a41', 'b41', 'a42', 'b42']);
    seen.length = 0;
    runEffects();
    scope.destroy();
    expect(seen).toEqual(['late42', 'a43', 'b43', 'marker43', 'late43']);
  });

  it('lets a nested write refresh one reader and cancel a later sibling', () => {
    const scope = createScope();
    const input = atom(0);
    const shared = compute(input);
    const seen: string[] = [];
    scope.syncEffect(shared, (v) => {
      seen.push('a' + v);
      if (v === 41) input.set(42);
    });
    scope.syncEffect(shared, (v) => {
      seen.push('b' + v);
      if (v === 42) third.destroy();
    });
    const third = scope.syncEffect(shared, (v) => seen.push('c' + v));
    scope.syncEffect(shared, (v) => seen.push('d' + v));
    for (let i = 1; i <= 40; i++) input.set(i);

    seen.length = 0;
    input.set(41);
    expect(seen).toEqual(['a41', 'a42', 'b42', 'd42']);
    scope.destroy();
    input.set(43);
    expect(shared()).toBe(43);
    expect(seen).toEqual(['a41', 'a42', 'b42', 'd42']);
  });
});

describe('previous branch invalidation', () => {
  it.each([
    false,
    true,
  ])('expires the previous input after active writes (computed = %s)', (derived) => {
    const gate = atom(true);
    const previous = atom(1);
    const branch = derived ? compute(previous) : previous;
    const current = atom(5);
    const selected = compute(() => ({ value: gate() ? branch() : current() }));
    const parent = compute(selected);
    const seen: number[] = [];
    const reader = syncEffect(selected, (v) => seen.push(v.value));

    gate.set(false);
    current.set(6);
    const before = parent();
    // Only a previous plain atom can invalidate the selection one last time.
    previous.set(2);
    const after = selected();
    expect(after === before).toBe(derived);
    expect(parent()).toBe(after);
    previous.set(3);
    expect(selected()).toBe(after);

    gate.set(true);
    previous.set(4);
    reader.destroy();
    expect(seen).toEqual(derived ? [1, 5, 6, 3, 4] : [1, 5, 6, 6, 3, 4]);
  });
});
