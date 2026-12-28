import { describe, expect, it } from 'vitest';
import { createScope } from '../scope/createScope';
import type { Scope } from '../scope/types';
import { batch } from '../utils/batch';
import { runEffects } from '../utils/runEffects';
import { atom, compute, syncEffect } from './reactivity';

function warmRoutes(scope: Scope) {
  // 34 independent paths of 31 computations and one effect cross the
  // 1,024-slot index limit without exhausting the traversal budget.
  const routes = Array.from({ length: 34 }, () => {
    const source = atom(0);
    const head = compute(source);
    let tail = head;
    for (let i = 1; i < 31; i++) tail = compute(tail);
    const seen: number[] = [];
    const reader = scope.syncEffect(tail, (v) => seen.push(v));
    return { source, head, tail, reader, seen };
  });
  const unrelated = atom(0);
  for (let i = 1; i <= 40; i++) {
    // First fill the cache. Closely spaced edits can then discard
    // warmup counts before another route has been built.
    if (i > 20 && i <= 25) {
      syncEffect(unrelated, () => {}).destroy();
      // Cool down before route 0 so route 33 is built last.
      for (let j = 0; j < 8; j++) unrelated.set(8 * i + j);
    }
    for (const { source } of routes) source.set(i);
  }
  expect(routes.every(({ seen }) => seen.length === 41)).toBe(true);
  return routes;
}

describe('editing warmed routes across the index limit', () => {
  it.each([0, 33])('switches a selector onto and off route %i', (index) => {
    const scope = createScope();
    try {
      const enabled = atom(false);
      const { source, head, seen } = warmRoutes(scope)[index];
      let reads = 0;
      const selected = compute(() => {
        reads++;
        return enabled() ? head() : -1;
      });
      const changes: number[] = [];
      scope.syncEffect(selected, (v) => changes.push(v));

      enabled.set(true);
      source.set(41);
      enabled.set(false);
      const before = reads;
      source.set(42);
      expect(reads).toBe(before);
      expect(seen.slice(-2)).toEqual([41, 42]);
      enabled.set(true);
      expect(changes).toEqual([-1, 40, 41, -1, 42]);
    } finally {
      scope.destroy();
    }
  });

  it('replaces a cancelled last reader with a deferred reader', () => {
    const scope = createScope();
    const { source, tail, reader, seen } = warmRoutes(scope)[33];
    const changes: number[] = [];
    try {
      batch(() => {
        source.set(41);
        reader.destroy();
      });
      source.set(42);
      scope.effect(tail, (v) => changes.push(v));
      runEffects();
      batch(() => {
        source.set(43);
        source.set(44);
      });
      expect(changes).toEqual([42]);
      runEffects();
      expect(changes).toEqual([42, 44]);
    } finally {
      scope.destroy();
    }
    source.set(45);
    runEffects();
    expect(tail()).toBe(45);
    expect(seen.slice(-1)).toEqual([40]);
    expect(changes).toEqual([42, 44]);
  });
});

describe('releasing a source during route warmup', () => {
  it.each([
    'computed',
    'direct',
    'destroy',
  ])('reconnects after the last reader leaves via %s', (mode) => {
    const scope = createScope();
    try {
      const hot = warmRoutes(scope)[0];
      const input = atom(0);
      const alternate = atom(3);
      const switched = atom(false);
      const view = compute(() => (switched() ? alternate() : input()));
      const before: number[] = [];
      const after: number[] = [];
      const first = scope.syncEffect(view, (v) => before.push(v));
      input.set(1);

      // One write started a counter, but the route is still cold.
      if (mode === 'destroy') input.destroy();
      else {
        const last =
          mode === 'direct' ? scope.syncEffect(input, () => {}) : undefined;
        first.destroy();
        last?.destroy();
      }
      switched.set(true);
      input.set(2);
      scope.syncEffect(view, (v) => after.push(v));
      batch(() => {
        hot.source.set(41);
        alternate.set(4);
        hot.source.set(42);
      });
      expect(hot.seen.slice(-2)).toEqual([40, 42]);
      expect(after).toEqual([3, 4]);
      if (mode !== 'destroy') {
        switched.set(false);
        input.set(5);
        expect(after).toEqual([3, 4, 2, 5]);
      }
      expect(before).toEqual([0, 1]);
    } finally {
      scope.destroy();
    }
  });
});
