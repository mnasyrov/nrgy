import { describe, expect, it } from 'vitest';
import { createScope } from '../scope/createScope';
import { batch } from '../utils/batch';
import { runAsUntracked } from '../utils/runAsUntracked';
import {
  atom,
  type ComputedNode,
  compute,
  getAtomNode,
  syncEffect,
} from './reactivity';
import type { Atom } from './types';

const nodeOf = <T>(b: Atom<T>) => getAtomNode(b) as ComputedNode<T>;

function failingComparison() {
  const input = atom(1);
  const d = compute(() => input(), {
    equal(a, b) {
      if (a === 1 && b === 4) throw Error('comparison');
      return a === b;
    },
  });
  expect(d()).toBe(1);
  input.set(4);
  return d;
}

describe('First change after a caught failure', () => {
  for (const retryFirst of [false, true]) {
    for (const readFirst of ['failure', 'atom']) {
      it(`reads ${readFirst} first, retries ${retryFirst ? 'before' : 'after'} reset`, () => {
        const s = createScope();
        const x = s.atom(2);
        const d = failingComparison();
        const fallback = () => {
          try {
            return d();
          } catch {
            return 2;
          }
        };
        const m = compute(() =>
          readFirst === 'atom' ? x() + fallback() : fallback() + x(),
        );
        const boxed = compute(() => ({ n: m() }), {
          equal: (a, b) => a.n % 2 === b.n % 2,
        });
        const scalar = compute(() => m(), { equal: (a, b) => a % 2 === b % 2 });
        const first = boxed();
        expect([first.n, scalar()]).toEqual([4, 4]);
        if (retryFirst) expect(d()).toBe(4);
        s.destroy();
        if (!retryFirst) expect(d()).toBe(4);
        const expected = retryFirst ? 4 : 6;
        expect([boxed().n, scalar()]).toEqual([expected, expected]);
        expect(boxed() === first).toBe(retryFirst);
      });
    }
  }
});

describe('Fallback lifetime after a successful retry', () => {
  for (const live of [false, true]) {
    it(`releases a fallback when the recovered input loses its own source, live ${live}`, () => {
      const x = atom(1);
      const fault = atom(true);
      const d = compute(() => {
        const n = x();
        if (runAsUntracked(fault)) throw Error('retry');
        return n;
      });
      const h = live ? syncEffect(d, () => {}, { onError() {} }) : undefined;
      const b = compute(() => {
        try {
          return d();
        } catch {
          return new Uint8Array(1);
        }
      });
      const first = b();
      const entry = nodeOf(b).cache!;
      expect(entry.owner.values?.get(entry)).toBe(first);
      fault.set(false);
      expect(d()).toBe(1);
      x.destroy();
      expect(entry.owner.values?.get(entry)).toBeUndefined();
      expect(b()).toBe(1);
      h?.destroy();
    });
  }

  for (const checked of [false, true]) {
    it(`releases the fallback on a different input's reset, checked ${checked}`, () => {
      const fault = atom(true);
      const x = atom(1);
      const d = compute(() => {
        if (runAsUntracked(fault)) throw Error('retry');
        return 1;
      });
      let calls = 0;
      const b = compute(() => {
        calls++;
        const n = x();
        try {
          return d();
        } catch {
          return new Uint8Array(n);
        }
      });
      const first = b();
      const entry = nodeOf(b).cache!;
      expect(entry.owner.values?.get(entry)).toBe(first);
      fault.set(false);
      if (checked) expect(b()).toBe(first);
      expect(d()).toBe(1);
      if (checked) expect(b()).toBe(first);
      x.destroy();
      expect(calls).toBe(1);
      expect(entry.owner.values?.get(entry)).toBeUndefined();
      expect(b()).toBe(1);
    });
  }

  it('keeps the downstream fallback revocable across an intermediate read', () => {
    const fault = atom(true);
    const x = atom(1);
    const d = compute(() => {
      if (runAsUntracked(fault)) throw Error('retry');
      return 2;
    });
    const b = compute(() => {
      const n = x();
      try {
        return d();
      } catch {
        return n;
      }
    });
    const q = compute(() => new Uint8Array(b()));
    const first = q();
    const entry = nodeOf(q).cache!;
    expect(entry.owner.values?.get(entry)).toBe(first);
    fault.set(false);
    expect(d()).toBe(2);
    expect(b()).toBe(2);
    x.destroy();
    expect(entry.owner.values?.get(entry)).toBeUndefined();
    expect(q().length).toBe(2);
  });

  it('keeps the cached object across reactivation of a stable checkpoint', () => {
    const source = atom(0);
    const unrelated = atom(0);
    const gate = compute(() => source() & 1);
    const middle = compute(() => gate() + 1);
    const end = compute(() => middle() * 3);
    const b = compute(() => ({ n: end() }));
    const h = syncEffect(end, () => {});
    b();
    for (let i = 1; i <= 48; i++) {
      source.set(i * 2);
      b();
    }
    h.destroy();
    const first = b();
    const again = syncEffect(end, () => {});
    expect(b()).toBe(first);
    unrelated.set(3);
    expect(b()).toBe(first);
    again.destroy();
  });

  it('keeps a checked result when the intermediate reader becomes live', () => {
    const fault = atom(true);
    const other = atom(0);
    const x = atom(2);
    const d = compute(() => {
      if (runAsUntracked(fault)) throw Error('retry');
      return 1;
    });
    const p = compute(() => {
      try {
        return d();
      } catch {
        return -1;
      }
    });
    const r = compute(() => ({ n: p() + x() }));
    const first = r();
    fault.set(false);
    expect(r()).toBe(first);
    expect(d()).toBe(1);
    expect(r()).toBe(first);
    const h = syncEffect(p, () => {});
    other.set(2);
    expect(r()).toBe(first);
    other.destroy();
    expect(r()).toBe(first);
    h.destroy();
    x.destroy();
    expect(r().n).toBe(3);
  });
});

describe('Last write from onDestroy', () => {
  for (const mode of ['alone', 'sibling', 'cancel', 'error']) {
    it(`discards the detached result before rereading it, ${mode}`, () => {
      const s = createScope();
      const other = atom(1);
      const independent = compute(() => ({ n: other() }));
      const saved = independent();
      let stale: unknown;
      const x = s.atom(1, {
        onDestroy() {
          try {
            stale = b();
          } catch (e) {
            stale = e;
          }
          const h = mode === 'cancel' ? syncEffect(b, () => {}) : undefined;
          batch(() => {
            x.set(2);
            h?.destroy();
          });
        },
      });
      const b = compute(() => {
        const n = x();
        const value = new Uint8Array(n * (mode === 'sibling' ? other() : 1));
        if (mode === 'error' && n === 1) throw value;
        return value;
      });
      if (mode !== 'error') b();
      s.destroy();
      expect(stale).toBeInstanceOf(Uint8Array);
      expect(nodeOf(b).value).not.toBe(stale);
      expect(nodeOf(b).cache).toBeUndefined();
      expect(independent()).toBe(saved);
      expect(b().length).toBe(2);
    });
  }

  it('keeps a valid read and the old baseline of a custom comparator', () => {
    let valid: unknown, baseline: unknown;
    const a = atom(1, {
      onDestroy() {
        valid = b();
      },
    });
    const x = atom(1, {
      onDestroy() {
        baseline = c();
        x.set(2);
      },
    });
    const b = compute(() => ({ n: a() }));
    const c = compute(() => ({ n: x() }), { equal: () => true });
    a.destroy();
    x.destroy();
    expect(b()).toBe(valid);
    expect(c()).toBe(baseline);
  });

  it('delivers the final write to an active reader', () => {
    const seen: number[] = [];
    const x = atom(1, {
      onDestroy() {
        const h = syncEffect(b, (v) => {
          seen.push(v.n);
        });
        x.set(2);
        h.destroy();
      },
    });
    const b = compute(() => ({ n: x() }));
    x.destroy();
    expect(seen).toEqual([1, 2]);
  });
});
