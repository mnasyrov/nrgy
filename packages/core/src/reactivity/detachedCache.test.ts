import { describe, expect, it } from 'vitest';
import { createScope } from '../scope/createScope';
import { batch } from '../utils/batch';
import { runAsUntracked } from '../utils/runAsUntracked';
import { runEffects } from '../utils/runEffects';
import {
  atom,
  type ComputedNode,
  compute,
  effect,
  getAtomNode,
  syncEffect,
} from './reactivity';
import type { Atom } from './types';

const nodeOf = <T>(b: Atom<T>) => getAtomNode(b) as ComputedNode<T>;

describe('Last unsubscribe from an object chain', () => {
  it('shares keys only for identical results and restores the middle independently', () => {
    const a = atom({ n: 1 });
    const first = compute(() => a());
    const middle = compute(() => ({ n: first().n }));
    const pass = compute(() => middle());
    const end = compute(() => ({ n: pass().n }));
    const h = syncEffect(end, () => {});
    const m = middle();
    const v = end();
    h.destroy();

    const table = getAtomNode(a).revision!.linear!;
    expect(nodeOf(first).cache!.owner).toBe(getAtomNode(a).revision!.owner);
    expect(nodeOf(middle).cache!.owner).toBe(table);
    expect(nodeOf(pass).cache).toBe(nodeOf(middle).cache);
    expect(nodeOf(end).cache!.owner).toBe(table);
    expect(nodeOf(end).cache).not.toBe(nodeOf(pass).cache);
    const mid = syncEffect(middle, () => {});
    expect(middle()).toBe(m);
    expect(pass()).toBe(m);
    expect(end()).toBe(v);
    mid.destroy();
    const again = syncEffect(end, () => {});
    expect(end()).toBe(v);
    again.destroy();
    a.destroy();
    expect(table.values).toBeUndefined();
    expect(end()).not.toBe(v);
    expect(pass()).toBe(middle());
  });

  it('keeps distinct objects lazy and revokes all keys on a write', () => {
    const a = atom({ n: 0 });
    let calls = 0;
    const nodes: Atom<{ n: number }>[] = [];
    let end: Atom<{ n: number }> = a;
    for (let i = 0; i < 12; i++) {
      const prev = end;
      end = compute(() => {
        calls++;
        return { n: prev().n + 1 };
      });
      nodes.push(end);
    }
    const h = syncEffect(end, () => {});
    const saved = nodes.map((read) => read());
    h.destroy();
    for (const [i, read] of nodes.entries()) {
      expect(read()).toBe(saved[i]);
      expect(nodeOf(read).value).toBeUndefined();
      expect(nodeOf(read).revision?.owner).toBeUndefined();
    }
    const entries = nodes.map((read) => nodeOf(read).cache!);
    expect(new Set(entries).size).toBe(12);
    a.set({ n: 4 });
    expect(entries.every((e) => !e.owner.values)).toBe(true);
    expect(calls).toBe(12);
    expect(end().n).toBe(16);
    expect(calls).toBe(24);
  });

  it('leaves a shared input live and preserves the queued update', () => {
    const a = atom({ n: 1 });
    const first = compute(() => a());
    const mid = compute(() => first());
    const end = compute(() => mid());
    const seen: number[] = [];
    const one = syncEffect(mid, (v) => seen.push(v.n));
    const two = syncEffect(end, () => {});
    two.destroy();
    expect(nodeOf(mid).observerRefs!.live).toBe(1);
    a.set({ n: 2 });
    expect(seen).toEqual([1, 2]);
    one.destroy();
    const last = syncEffect(end, (v) => seen.push(v.n));
    batch(() => {
      a.set({ n: 3 });
      last.destroy();
    });
    expect(seen).toEqual([1, 2, 2]);
    expect(end()).toBe(a());
  });

  it('honors an intermediate comparator on cancellation before a reset', () => {
    const a = atom({ n: 1 });
    const b = compute(() => a());
    const mid = compute(() => ({ n: b().n }), { equal: () => true });
    const end = compute(() => mid());
    const h = syncEffect(end, () => {});
    const initial = end();
    h.destroy();
    a.set({ n: 2 });
    expect(end()).toBe(initial);
    a.destroy();
    expect(end()).not.toBe(initial);
    expect(end().n).toBe(2);
  });

  it('allows an earlier teardown callback to read across a reactivated middle', () => {
    const a = atom({ n: 1 });
    const mid = compute(() => ({ n: a().n }));
    const pass = compute(() => mid());
    const end = compute(() => ({ n: pass().n }));
    const seen: unknown[] = [];
    syncEffect(a, () => {}, { onDestroy: () => seen.push(end()) });
    const h = syncEffect(end, () => {});
    const initial = end();
    h.destroy();
    syncEffect(pass, () => {});
    a.destroy();
    expect(seen[0]).toBe(initial);
    expect(end()).not.toBe(initial);
  });
});

describe('Detached ownership by input revision', () => {
  it('leaves no payload on the getter, including after final unsubscribe', () => {
    const s = createScope(),
      a = s.atom(1);
    let calls = 0;
    const b = compute(() => {
      calls++;
      return new Uint8Array(a() * 64);
    });
    const first = b();
    expect(nodeOf(b).value).toBeUndefined();
    expect(b()).toBe(first);
    const h = syncEffect(b, () => {});
    expect(nodeOf(b).value).toBe(first);
    h.destroy();
    const box = nodeOf(b).cache!;
    expect(box.owner.values?.get(box)).toBe(first);
    s.destroy();
    expect(box.owner.values).toBeUndefined();
    expect(calls).toBe(1);
    expect(b()).not.toBe(first);
  });
  for (const reversed of [true, false]) {
    it(`revokes equality through the other current input, reversed ${reversed}`, () => {
      const a = atom(1),
        s = createScope(),
        x = s.atom(2);
      const b = compute(() => ({ n: reversed ? x() + a() : a() + x() }), {
        equal: () => true,
      });
      const first = b();
      a.set(2);
      x.destroy();
      expect(b()).not.toBe(first);
      expect(b().n).toBe(4);
      s.destroy();
    });
    it(`uses first event of a derived input, reversed ${reversed}`, () => {
      const x = atom(1),
        a = atom(1),
        b = atom(2);
      const mid = compute(() => ({ n: reversed ? x() + b() : b() + x() }));
      const parent = compute(() => ({ n: a() + mid().n }), {
        equal: () => true,
      });
      const first = parent();
      a.set(3);
      b.set(5);
      x.destroy();
      expect(mid().n).toBe(6);
      expect(parent()).toBe(first);
    });
  }
  it('keeps queued comparisons when a pending effect is cancelled', () => {
    const a = atom(1),
      x = atom(2);
    const b = compute(() => ({ n: a() + x() }), { equal: () => true });
    const first = b();
    const h = syncEffect(b, () => {});
    batch(() => {
      a.set(4);
      h.destroy();
      a.destroy();
    });
    expect(b()).toBe(first);
  });
  it('tracks a new dependency on a failed retry and releases the old path', () => {
    const a = atom(1),
      b = atom(2),
      flip = atom(false),
      k = atom(1);
    const d = compute(() => {
      throw runAsUntracked(flip) ? a() : b();
    });
    const p = compute(
      () => {
        const n = k();
        try {
          d();
        } catch {
          return { n };
        }
        return { n: 0 };
      },
      { equal: () => true },
    );
    const first = p();
    flip.set(true);
    k.set(2);
    expect(() => d()).toThrow();
    b.destroy();
    expect(p()).toBe(first);
    a.destroy();
    expect(p()).not.toBe(first);
  });
  for (const checked of [true, false])
    it(`respects last checked epoch on an untracked retry (checked ${checked})`, () => {
      const fault = atom(true),
        source = atom(1);
      const d = compute(() => {
        const n = source();
        if (runAsUntracked(fault)) throw Error('retry');
        return { n };
      });
      const p = compute(() => {
        try {
          return d();
        } catch {
          return { n: -1 };
        }
      });
      const first = p();
      fault.set(false);
      if (checked) expect(p()).toBe(first);
      expect(d().n).toBe(1);
      if (checked) expect(p()).toBe(first);
      else expect(p().n).toBe(1);
    });
  it('respects a teardown write before resetting a sibling', () => {
    const y = atom(2);
    const out: number[] = [];
    const x = atom(1, {
      onDestroy() {
        out.push(p().n);
        x.set(7);
        y.destroy();
        out.push(p().n);
      },
    });
    const d = compute(() => ({ n: x() + y() }));
    const p = compute(() => ({ n: d().n }), { equal: () => true });
    x.destroy();
    expect(out).toEqual([3, 3]);
  });
  it('accounts for one last live write from the retired branch', () => {
    const x = atom(1),
      a = atom(1),
      which = atom(true);
    const c = compute(() => ({ n: which() ? x() : a() }));
    const h = syncEffect(c, () => {});
    which.set(false);
    which.set(true);
    const p = compute(() => ({ n: c().n }), { equal: () => true });
    const first = p();
    a.set(2);
    x.destroy();
    expect(p()).toBe(first);
    h.destroy();
  });

  it('shares one default cache group for identical ordered inputs', () => {
    const a = atom(1),
      x = atom(2),
      y = atom(3);
    const make = () => compute(() => ({ n: a() + x() + y() }));
    const b = make(),
      c = make();
    const first = b(),
      second = c();
    const owner = nodeOf(b).cache!.owner;
    expect(nodeOf(c).cache!.owner).toBe(owner);
    expect(nodeOf(b).cache!.last).toBe(true);
    expect(c()).toBe(second);
    x.destroy();
    expect(owner.values).toBeUndefined();
    expect(b()).not.toBe(first);
  });
  it('preserves the direct effect before and after final detach', () => {
    const a = atom(1),
      x = atom(2),
      b = compute(() => ({ n: a() + x() }));
    const h = syncEffect(b, () => {});
    expect(nodeOf(b).cache).toBeUndefined();
    const first = b();
    h.destroy();
    expect(b()).toBe(first);
    x.destroy();
    expect(b()).not.toBe(first);
  });

  it('keeps a detached payload when an active scalar checkpoint suppresses propagation', () => {
    const a = atom(0),
      gate = compute(() => a() & 1),
      d = compute(() => gate() + 1);
    const h = syncEffect(d, () => {});
    const b = compute(() => ({ n: d() }));
    for (let i = 1; i <= 64; i++) {
      b();
      a.set(i * 2);
      expect(b().n).toBe(1);
    }
    const box = nodeOf(b).cache!;
    h.destroy();
    expect(b().n).toBe(1);
    a.destroy();
    expect(box.owner.values).toBeUndefined();
  });

  it('leaves a live middle readable in an earlier teardown callback', () => {
    const a = atom(1),
      d = compute(() => a() + 1),
      b = compute(() => ({ n: d() }));
    const first = b();
    const seen: unknown[] = [];
    syncEffect(a, () => {}, {
      onDestroy() {
        seen.push(b());
      },
    });
    syncEffect(d, () => {});
    a.destroy();
    expect(seen[0]).toBe(first);
    expect(b()).not.toBe(first);
  });

  it('reattaches after a checkpoint without discarding a same-epoch cache', () => {
    const a = atom(0),
      gate = compute(() => a() & 1),
      d = compute(() => gate() + 1);
    const h = syncEffect(d, () => {});
    const b = compute(() => ({ n: d() }));
    for (let i = 1; i <= 64; i++) {
      b();
      a.set(i * 2);
      b();
    }
    h.destroy();
    const v = b();
    const again = syncEffect(d, () => {});
    expect(b()).toBe(v);
    again.destroy();
  });

  for (const custom of [false, true])
    it(`retains the published write when cancellation follows a nested write, custom ${custom}`, () => {
      const a = atom(1),
        x = atom(2);
      const d = compute(
        () => ({ n: a() + x() }),
        custom ? { equal: () => true } : undefined,
      );
      const parent = compute(() => ({ n: d().n }), { equal: () => true });
      syncEffect(a, () => {}, {
        onDestroy() {
          x.set(5);
          handle.destroy();
        },
      });
      const handle = syncEffect(d, () => {});
      const first = parent();
      batch(() => a.destroy());
      expect(parent()).toBe(first);
      expect(d().n).toBe(6);
    });
});

describe('Reverse links for detached groups', () => {
  it('shares the same handle across distinct parents and removes it at the first write', () => {
    const a = atom(1),
      b = atom(2);
    const c = compute(() => ({ n: a() + b() }));
    c();
    const group = nodeOf(c).cache!.owner;
    const [first, second] = group.parents!;
    const link = group.link!;
    expect(link.deref()).toBe(group);
    expect(first.recent).toBe(link);
    expect(first.children).toBe(link);
    expect(second.children).toBe(link);
    a.set(4);
    expect(second.children).toBeUndefined();
    expect(first.recent).toBeUndefined();
    expect(group.values).toBeUndefined();
    expect(c().n).toBe(6);
  });
  for (const custom of [false, true])
    it(`promotes the second distinct reverse link and unlinks only its owner, custom ${custom}`, () => {
      const a = atom(1),
        x = atom(2),
        y = atom(3);
      const options = custom ? { equal: () => true } : undefined;
      const left = compute(() => ({ n: a() + x() }), options);
      const right = compute(() => ({ n: a() + y() }), options);
      left();
      const owner = getAtomNode(a).revision!.owner!;
      const key = custom ? 'resetChildren' : 'children';
      const first = nodeOf(left).cache!.owner;
      expect(owner[key]).toBe(first.link);
      const saved = right();
      const second = nodeOf(right).cache!.owner;
      const index = owner[key];
      expect(index).toBeInstanceOf(Set);
      if (!(index instanceof Set)) throw new Error('Expected two links');
      expect([...index]).toEqual([first.link, second.link]);
      x.destroy();
      expect(index.size).toBe(1);
      expect(index.has(second.link!)).toBe(true);
      expect(right()).toBe(saved);
      a.destroy();
      expect(owner[key]).toBeUndefined();
      expect(right()).not.toBe(saved);
    });

  it('skips an expired inline link during teardown of a mixed index', () => {
    const a = atom(1),
      x = atom(2);
    const b = compute(() => ({ n: a() + x() }), { equal: () => true });
    const before = b();
    const owner = getAtomNode(a).revision!.owner!;
    owner.children = { deref: () => undefined };
    a.destroy();
    expect(owner.children).toBeUndefined();
    expect(owner.resetChildren).toBeUndefined();
    expect(b()).not.toBe(before);
  });

  it('compacts expired handles without losing surviving cached values', () => {
    const a = atom(1),
      x = atom(2),
      b = compute(() => ({ n: a() + x() }));
    const previous = b();
    const group = nodeOf(b).cache!.owner;
    const first = group.parents![0];
    // Mock expired handles to avoid a test dependency on the GC scheduler.
    if (!('WeakRef' in globalThis)) return;
    first.children = new Set([group.link!]);
    for (let i = 0; i < 40; i++) first.children.add({ deref: () => undefined });
    const y = atom(3);
    const other = compute(() => ({ n: a() + y() }));
    other();
    expect(first.children?.size).toBe(2);
    expect(b()).toBe(previous);
    a.destroy();
    expect(group.values).toBeUndefined();
    expect(nodeOf(other).cache!.owner.values).toBeUndefined();
  });
  it('reuses a relay handle for a branch after a live interval and releases its detached parent', () => {
    const a = atom(1),
      x = atom(1),
      mid = compute(() => a() + x()),
      p = compute(() => ({ n: mid() }));
    const first = p();
    const guard = nodeOf(p).cache!.owner;
    const parent = guard.parents![0],
      handle = guard.link!;
    const h = syncEffect(mid, () => {});
    expect(parent.children).toBeUndefined();
    h.destroy();
    expect(guard.link).toBe(handle);
    expect(parent.children).toBe(handle);
    expect(p()).toBe(first);
    a.destroy();
    expect(guard.values).toBeUndefined();
  });

  it('shares an atomic table along a detached scalar chain and preserves late attachment', () => {
    const a = atom(1);
    const m = compute(() => a() + 1);
    const d = compute(() => m() + 1);
    const b = compute(() => ({ n: d() }));
    const first = b();
    expect(nodeOf(b).cache?.owner).toBe(getAtomNode(a).revision?.linear);
    const h = syncEffect(d, () => {});
    expect(b()).toBe(first);
    h.destroy();
    a.destroy();
    expect(b()).not.toBe(first);
  });

  for (const direct of [true, false])
    it(`resets a parent before a nested sibling write, direct ${direct}`, () => {
      const a = atom(1),
        x = atom(2),
        d = compute(() => a() + 1);
      const mid = compute(() => (direct ? a() : d()) + x());
      const p = compute(() => ({ n: mid() }), { equal: () => true });
      const first = p();
      const guard = nodeOf(p).cache!.owner;
      syncEffect(a, () => {}, {
        onDestroy() {
          x.set(5);
        },
      });
      a.destroy();
      expect(guard.comparisons).toBeUndefined();
      expect(p()).not.toBe(first);
      expect(p().n).toBe(direct ? 6 : 7);
    });

  for (const write of [true, false])
    it(`settles a PREDESTROY read across a sibling reset, write ${write}`, () => {
      const a = atom(1),
        x = atom(2);
      const m = compute(() => a() + x());
      const p = compute(() => ({ n: m() }), { equal: () => true });
      p();
      let prev: unknown, guard: ReturnType<typeof nodeOf>['cache'];
      syncEffect(a, () => {}, {
        onDestroy() {
          prev = p();
          guard = nodeOf(p).cache;
          x.destroy();
          if (write) a.set(7);
        },
      });
      a.destroy();
      if (write) expect(p()).toBe(prev);
      else {
        expect(guard!.owner.comparisons).toBeUndefined();
        expect(p()).not.toBe(prev);
      }
      expect(p().n).toBe(3);
    });

  describe('Sibling order in a nested destruction', () => {
    it('keeps the pending reset after a sibling releases the final subscription', () => {
      const a = atom(1),
        y = atom(3),
        x = atom(2, {
          onDestroy() {
            y.set(4);
          },
        });
      const m = compute(() => a() + x()),
        p = compute(() => m() + y());
      const q = compute(() => ({ n: p() }), { equal: () => true });
      syncEffect(a, () => {}, {
        onDestroy() {
          h.destroy();
          x.destroy();
        },
      });
      const h = syncEffect(m, () => {});
      const first = q();
      a.destroy();
      expect(q()).toBe(first);
      expect(p()).toBe(7);
    });
    it('keeps teardown notification on a restored failed marker', () => {
      const a = atom(1),
        x = atom(2, {
          onDestroy() {
            a.set(2);
          },
        });
      const m = compute(() => {
        const n = a() + x();
        if (n % 2) throw Error('odd');
        return { n };
      });
      const p = compute(() => {
        try {
          return m().n;
        } catch {
          return -1;
        }
      });
      const q = compute(() => ({ n: p() }), { equal: () => true });
      syncEffect(a, () => {}, {
        onDestroy() {
          expect(() => m()).toThrow('odd');
          h.destroy();
          x.destroy();
        },
      });
      const h = syncEffect(m, () => {}, { onError() {} });
      const first = q();
      a.destroy();
      expect(q()).toBe(first);
      expect(p()).toBe(4);
    });
    it('validates the previous epoch when a stale object is gone', () => {
      const a = atom(1),
        x = atom(2);
      const c = compute(() => a() + 1),
        m = compute(() => ({ n: c() + x() }));
      const p = compute(() => m().n);
      const q = compute(() => ({ n: p() }), { equal: () => true });
      syncEffect(a, () => {}, {
        onDestroy() {
          x.set(3);
          h.destroy();
          expect(m().n).toBe(5);
        },
      });
      const h = syncEffect(m, () => {});
      const first = q();
      batch(() => a.destroy());
      expect(q()).not.toBe(first);
      expect(q().n).toBe(5);
    });
  });

  it('carries the PREDESTROY marker when a fresh subscription immediately leaves', () => {
    const a = atom(1),
      x = atom(2),
      m = compute(() => a() + x()),
      p = compute(() => ({ n: m() }), { equal: () => true });
    let previous: unknown;
    p();
    syncEffect(a, () => {}, {
      onDestroy() {
        const h = syncEffect(m, () => {});
        previous = p();
        h.destroy();
        x.destroy();
        a.set(2);
      },
    });
    a.destroy();
    expect(p()).toBe(previous);
    expect(p().n).toBe(3);
  });
  it('preserves reset checks after discarding a stale comparison', () => {
    const a = atom(1),
      x = atom(2, {
        onDestroy() {
          h.destroy();
          m();
        },
      });
    const m = compute(() => ({ n: a() + x() }), { equal: () => true }),
      p = compute(() => ({ n: m().n }), { equal: () => true });
    syncEffect(a, () => {}, {
      onDestroy() {
        x.set(3);
        x.destroy();
      },
    });
    const h = syncEffect(m, () => {}),
      first = p();
    batch(() => a.destroy());
    expect(p().n).toBe(4);
    expect(p()).not.toBe(first);
  });

  it('allows a fresh sibling revision to publish a write inside an older reset', () => {
    const a = atom(1),
      y = atom(3),
      gate = atom(false),
      values: unknown[] = [];
    const x = atom(2, {
      onDestroy() {
        gate.set(true);
        y.destroy();
        values.push(q());
      },
    });
    const m = compute(() => a() + (gate() ? y() : x()));
    const p = compute(() => m() + y());
    const q = compute(() => ({ n: p() }), { equal: () => true });
    syncEffect(a, () => {}, {
      onDestroy() {
        x.destroy();
      },
    });
    syncEffect(m, () => {}, {
      onDestroy() {
        values.push(q());
      },
    });
    q();
    a.destroy();
    expect(values).toHaveLength(2);
    expect(values[1]).toBe(values[0]);
    expect(q().n).toBe(7);
  });

  it('completes a pending last unsubscribe when an earlier callback cancels a queued effect', () => {
    const a = atom(1),
      x = atom(1);
    const b = compute(() => ({ n: a() + x() }), { equal: () => true });
    syncEffect(a, () => {}, {
      onDestroy() {
        h.destroy();
      },
    });
    const h = effect(b, () => {});
    runEffects();
    const previous = b();
    a.set(2);
    a.destroy();
    expect(nodeOf(b).value).toBeUndefined();
    const entry = nodeOf(b).cache!;
    expect(entry.owner.comparisons?.get(entry)).toBe(previous);
    x.destroy();
    expect(entry.owner.comparisons).toBeUndefined();
    runEffects();
    expect(b().n).toBe(3);
  });

  it('reuses a private comparison table across writes and reordered input slots', () => {
    const x = atom(1),
      y = atom(2),
      z = atom(3),
      mode = atom(0);
    const b = compute(
      () => {
        const k = mode();
        return { n: k === 0 ? x() + y() : k === 1 ? y() + x() : y() + z() };
      },
      { equal: () => true },
    );
    const c = compute(() => ({ n: mode() + x() + y() }), { equal: () => true });
    const first = b(),
      other = c();
    const owner = nodeOf(b).cache!.owner;
    expect(owner.resetOnly).toBe(true);
    expect(nodeOf(c).cache!.owner).not.toBe(owner);
    mode.set(1);
    expect(b()).toBe(first);
    expect(nodeOf(b).cache!.owner).toBe(owner);
    mode.set(2);
    expect(b()).toBe(first);
    x.destroy();
    expect(c()).not.toBe(other);
    expect(b()).toBe(first);
    y.destroy();
    expect(owner.comparisons).toBeUndefined();
    expect(b()).not.toBe(first);
  });

  it('unlinks the private comparison table on every reactivation', () => {
    const a = atom(1),
      x = atom(1);
    const b = compute(() => ({ n: a() + x() }), { equal: () => true });
    const first = b();
    for (let i = 0; i < 1000; i++) syncEffect(b, () => {}).destroy();
    expect(b()).toBe(first);
    const link = nodeOf(b).cache!.owner.link!;
    expect(link.deref()).toBe(nodeOf(b).cache!.owner);
    expect(getAtomNode(a).revision!.owner!.resetChildren).toBe(link);
    expect(getAtomNode(x).revision!.owner!.resetChildren).toBe(link);
  });

  for (const first of [0, 7, 15])
    it(`revokes a wide comparison after rotating input ${first}`, () => {
      const inputs = Array.from({ length: 16 }, (_, i) => atom(i));
      const b = compute(
        () => ({ n: inputs.reduce((n, get) => n + get(), 0) }),
        { equal: () => true },
      );
      const previous = b();
      const link = nodeOf(b).cache!;
      for (let i = 0; i < 16; i++) {
        inputs[(i + first) % 16].set(i + 100);
        expect(b()).toBe(previous);
        expect(nodeOf(b).cache).toBe(link);
      }
      inputs[first].destroy();
      expect(link.owner.comparisons).toBeUndefined();
      expect(b()).not.toBe(previous);
    });

  it('skips a comparison-only index on a write but preserves resets through other inputs', () => {
    const a = atom(1),
      x = atom(2);
    const readers = Array.from({ length: 128 }, () =>
      compute(() => ({ n: a() + x() }), { equal: () => true }),
    );
    const first = readers.map((b) => b());
    const owner = getAtomNode(a).revision!.owner!;
    expect(owner.resetChildren).toHaveProperty('size', 128);
    let visits = 0;
    const link = readers.map((b) => nodeOf(b).cache!.owner.link!);
    for (const item of link) {
      const read = item.deref.bind(item);
      item.deref = () => {
        visits++;
        return read();
      };
    }
    a.set(3);
    expect(visits).toBe(0);
    expect(owner.resetChildren).toBeUndefined();
    x.destroy();
    for (const [i, b] of readers.entries()) expect(b()).not.toBe(first[i]);
  });

  it('still forwards writes through a mixed index', () => {
    const a = atom(1),
      x = atom(2);
    const b = compute(() => ({ n: a() + x() }), { equal: () => true });
    const c = compute(() => ({ n: a() + x() }));
    const before = b(),
      other = c();
    a.set(3);
    expect(c()).not.toBe(other);
    expect(c().n).toBe(5);
    expect(b()).toBe(before);
    x.destroy();
    expect(b()).not.toBe(before);
  });

  it('skips comparison-only links even with a normal reader on the same inputs', () => {
    const a = atom(1),
      x = atom(2);
    const values = Array.from({ length: 128 }, () =>
      compute(() => ({ n: a() + x() }), { equal: () => true }),
    );
    const first = values.map((b) => b());
    const normal = compute(() => ({ n: a() + x() }));
    const old = normal();
    let visits = 0;
    for (const b of values) {
      const link = nodeOf(b).cache!.owner.link!;
      const read = link.deref.bind(link);
      link.deref = () => {
        visits++;
        return read();
      };
    }
    a.set(3);
    expect(visits).toBe(0);
    expect(normal()).not.toBe(old);
    expect(normal().n).toBe(5);
    x.destroy();
    expect(visits).toBe(128);
    for (const [i, b] of values.entries()) expect(b()).not.toBe(first[i]);
  });
});
