// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'tsdown';
import { describe, expect, it } from 'vitest';
import { runEffects } from '../utils/runEffects';
import { atom, compute, effect, getAtomNode, syncEffect } from './reactivity';
import type { Atom, EffectSubscription } from './types';

function expectReleased(...sources: Atom<unknown>[]) {
  for (const source of sources) {
    expect(getAtomNode(source).observerRefs?.items ?? []).toHaveLength(0);
  }
}

describe('recovery after failed reads', () => {
  it.each([
    false,
    true,
  ])('finishes validation after a retry and unrelated teardown (success = %s)', async (success) => {
    // A synchronous validation loop would also block Vitest's own timeout.
    // Bundle the current source in memory so the child never reads stale dist.
    const [bundle] = await build({
      entry: [fileURLToPath(new URL('./reactivity.ts', import.meta.url))],
      config: false,
      format: 'esm',
      dts: false,
      write: false,
      clean: false,
      logLevel: 'error',
    });
    const chunk = bundle.chunks[0];
    if (chunk.type !== 'chunk') throw new Error('Missing reactivity module');
    const code = Buffer.from(chunk.code).toString('base64');
    const output = execFileSync(process.execPath, ['--input-type=module'], {
      timeout: 2000,
      encoding: 'utf8',
      input: `
        import { atom, compute } from 'data:text/javascript;base64,${code}';
        let attempts = 0;
        const child = compute(() => {
          if (++attempts > 1 && ${success}) return 7;
          throw new Error('failed');
        });
        const handled = compute(() => {
          try { return child() } catch { return -1 }
        });
        const outer = compute(handled);
        const first = outer();
        try { child() } catch {}
        const cached = outer();
        atom(0).destroy();
        console.log(JSON.stringify([first, cached, outer(), attempts]));
      `,
    });
    expect(JSON.parse(output)).toEqual([-1, -1, success ? 7 : -1, 2]);
  });

  it.each([
    true,
    false,
  ])('keeps the recovery path when a second subscription retries a cycle (sync = %s)', (sync) => {
    for (const nested of [false, true]) {
      const ok = atom(true);
      const a: Atom<number> = compute(() => (nested ? middle() : b()));
      const middle = compute(() => b());
      const b: Atom<number> = compute(() => (ok() ? 2 : a()));
      const log: string[] = [];
      const watch = (source: Atom<number>, label: string) =>
        effect(source, (v) => log.push(label + v), {
          sync,
          onError: (e) => log.push(label + ': ' + (e as Error).message),
        });
      const first = watch(a, 'a');
      runEffects();
      ok.set(false);
      runEffects();
      const second = watch(b, 'b');
      runEffects();
      ok.set(true);
      runEffects();
      expect(log).toEqual([
        'a2',
        'a: Detected cycle in computations',
        'b: Detected cycle in computations',
        'b2',
        'a2',
      ]);
      second.destroy();
      first.destroy();
      expectReleased(a, b, middle, ok);
    }
  });

  it.each([
    false,
    true,
  ])('recovers with inputs on both sides of a cycle (reverse = %s)', (reverse) => {
    const ok = atom(true);
    const offset = atom(1);
    const a: Atom<number> = compute(() => offset() + b());
    const b: Atom<number> = compute(() => (ok() ? 2 : a()));
    const log: string[] = [];
    const watch = (source: Atom<number>, label: string) =>
      syncEffect(source, (v) => log.push(label + v), {
        onError: () => log.push(label + '!'),
      });
    const first = reverse ? watch(b, 'b') : watch(a, 'a');
    ok.set(false);
    const second = reverse ? watch(a, 'a') : watch(b, 'b');
    ok.set(true);
    offset.set(4);
    expect(log).toEqual(
      reverse
        ? ['b2', 'b!', 'a!', 'b2', 'a3', 'a6']
        : ['a3', 'a!', 'b!', 'b2', 'a3', 'a6'],
    );
    first.destroy();
    second.destroy();
    expectReleased(a, b, ok, offset);
  });

  it('preserves recovery order after retries at different points of a cycle', () => {
    const ok = atom(true);
    const x = atom(0);
    const y = atom(0);
    const z = atom(0);
    const a: Atom<number> = compute(() => x() + b());
    const b: Atom<number> = compute(() => y() + c());
    const c: Atom<number> = compute(() => z() + (ok() ? 2 : a()));
    const log: string[] = [];
    const first = syncEffect(b, (v) => log.push('b' + v), {
      onError: () => log.push('b!'),
    });
    ok.set(false);
    const second = syncEffect(a, (v) => log.push('a' + v), {
      onError: () => log.push('a!'),
    });
    const cycle = [a, b, c];
    for (let i = 0; i < 100; i++) {
      expect(cycle[i % 3]).toThrow('Detected cycle in computations');
      const graph = new Set(cycle.map(getAtomNode));
      for (const node of graph) {
        if ('dependencies' in node) {
          for (const ref of node.dependencies) graph.add(ref.source);
        }
      }
      // Three computations, four atoms and at most one temporary copy
      // per computation. Previous retries must not add another layer.
      expect(graph.size).toBeLessThanOrEqual(10);
    }
    ok.set(true);
    expect(log).toEqual(['b2', 'b!', 'a!', 'b2', 'a2']);
    first.destroy();
    second.destroy();
    expectReleased(a, b, c, x, y, z, ok);
  });

  it('releases every edge on unsubscribe while the cycle is still failing', () => {
    const ok = atom(false);
    const a: Atom<number> = compute(() => b());
    const b: Atom<number> = compute(() => (ok() ? 2 : a()));
    const first = syncEffect(a, () => {});
    const second = syncEffect(b, () => {});
    first.destroy();
    second.destroy();
    expectReleased(a, b, ok);
    ok.set(true);
    expect(a()).toBe(2);
    expectReleased(a, b, ok);
  });

  it('recovers after reading the other end of a cycle that began on the first read', () => {
    const ok = atom(false);
    const a: Atom<number> = compute(() => b());
    const b: Atom<number> = compute(() => (ok() ? 2 : a()));
    const log: unknown[] = [];
    const sub = syncEffect(a, (v) => log.push(v), {
      onError: (e) => log.push((e as Error).message),
    });
    expect(b).toThrow('Detected cycle in computations');
    ok.set(true);
    expect(log).toEqual(['Detected cycle in computations', 2]);
    sub.destroy();
    expectReleased(a, b, ok);
  });
});

describe('teardown while a cached parent is read', () => {
  it.each([
    false,
    true,
  ])('reconnects a surviving input when subscribing during teardown = %s', (during) => {
    const a = atom(1);
    const b = atom(1);
    const middle = compute(() => a() + b());
    const outer = compute(middle);
    const seen: number[] = [];
    let sub: EffectSubscription | undefined;
    const subscribe = () => {
      sub = syncEffect(outer, (v) => seen.push(v));
    };
    syncEffect(a, () => {}, { onDestroy: () => outer() });
    syncEffect(middle, () => {});
    if (during) syncEffect(a, () => {}, { onDestroy: subscribe });
    a.destroy();
    if (!during) subscribe();
    b.set(5);
    expect(seen).toEqual([2, 6]);
    expect(outer()).toBe(6);
    sub?.destroy();
    expectReleased(a, b, middle, outer);
  });

  it('discards the equality baseline after a cascading reset', () => {
    const a = atom(1);
    const middle = compute(a, { equal: () => true });
    const outer = compute(middle);
    const seen: number[] = [];
    syncEffect(a, () => {}, { onDestroy: () => seen.push(outer()) });
    syncEffect(middle, () => {});
    a.set(2);
    expect(outer()).toBe(1);
    a.destroy();
    expect(seen).toEqual([1]);
    expect([outer(), middle(), outer()]).toEqual([2, 2, 2]);
    expectReleased(a, middle, outer);
  });

  it('retains identity across several detached parents after teardown', () => {
    const a = atom(1);
    const middle = compute(() => ({ value: a() }));
    const outer = compute(compute(middle));
    syncEffect(a, () => {}, { onDestroy: () => outer() });
    syncEffect(middle, () => {});
    const old = outer();
    a.destroy();
    expect(outer()).toBe(middle());
    expect(outer()).not.toBe(old);
    expectReleased(a, middle, outer);
  });
});
