import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { runAsUntracked } from '../utils/runAsUntracked';
import { runEffects } from '../utils/runEffects';
import {
  atom,
  COMPUTED_STATUS_STALE,
  type ComputedNode,
  compute,
  effect,
  getAtomNode,
  syncEffect,
} from './reactivity';

describe('stopping a warmed path at a stable result', () => {
  it.each([
    true,
    false,
  ])('delivers changes after a run of hits and a nested write (sync %s)', (sync) => {
    const x = atom(0);
    const gate = compute(() => x() & 1);
    let calls = 0;
    const leaves = Array.from({ length: 4 }, (_, i) =>
      compute(() => {
        calls++;
        return gate() + 10 * i;
      }),
    );
    const seen: number[][] = [[], [], [], []];
    const subs = leaves.map((leaf, i) =>
      (sync ? syncEffect : effect)(leaf, (value) => {
        seen[i].push(value);
        if (i === 0 && value === 1 && x() === 131) x.set(132);
      }),
    );
    runEffects();
    for (let i = 1; i <= 64; i++) {
      x.set(2 * i);
      runEffects();
    }
    calls = 0;
    x.set(130);
    runEffects();
    expect(calls).toBe(0);
    x.set(131);
    runEffects();
    expect(seen).toEqual([[0, 1, 0], [10], [20], [30]]);
    x.set(133);
    runEffects();
    expect(seen).toEqual([
      [0, 1, 0, 1],
      [10, 11],
      [20, 21],
      [30, 31],
    ]);
    for (const s of subs) s.destroy();
    x.destroy();
  });

  it.each([
    true,
    false,
  ])('evaluates the first mixed reader once, including gate-first (sync %s)', (sync) => {
    const x = atom(0),
      y = atom(0);
    const gate = compute(() => x() & 1);
    let ordinary = 0,
      mixed = 0;
    const first = compute(() => {
      mixed++;
      return gate() + y();
    });
    const second = compute(() => {
      ordinary++;
      return gate() + 100;
    });
    const listen = sync ? syncEffect : effect;
    const seen: number[] = [];
    const a = listen(first, (v) => seen.push(v));
    const b = listen(second, (v) => seen.push(v));
    runEffects();
    for (let i = 1; i <= 64; i++) {
      x.set(2 * i);
      runEffects();
    }
    ordinary = mixed = 0;
    batch(() => {
      x.set(130);
      y.set(10);
      expect([ordinary, mixed]).toEqual([0, 0]);
    });
    runEffects();
    expect([ordinary, mixed]).toEqual([0, 1]);
    expect(seen).toEqual([0, 100, 10]);
    batch(() => {
      x.set(131);
      y.set(20);
    });
    runEffects();
    expect(seen).toEqual([0, 100, 10, 21, 101]);
    a.destroy();
    b.destroy();
    x.destroy();
    y.destroy();
  });

  it.each([
    1, 8,
  ])('leaves %i downstream caches alone until a different result', (width) => {
    const x = atom(0);
    let inputs = 0,
      calls = 0;
    const prefix = compute(() => x() + 2);
    const parity = compute(() => {
      inputs++;
      return prefix() & 1;
    });
    const leaves = Array.from({ length: width }, (_, i) =>
      compute(() => {
        calls++;
        return parity() + i;
      }),
    );
    const seen: number[] = [];
    const subs = leaves.map((f) => syncEffect(f, (v) => seen.push(v)));
    for (let i = 1; i <= 64; i++) x.set(2 * i);
    inputs = calls = 0;
    seen.length = 0;
    const before = (getAtomNode(leaves[0]) as ComputedNode<number>).status;
    const leafNode = getAtomNode(leaves[0]) as ComputedNode<number>;
    const revision = leafNode.revision;
    const version = leafNode.version;
    batch(() => {
      x.set(129);
      batch(() => x.set(131));
      x.set(132);
      expect(inputs).toBe(0);
      expect(calls).toBe(0);
      // A transient status reserves the route without invalidating this cache.
      expect(leafNode.revision).toBe(revision);
      expect(leafNode.version).toBe(version);
      expect(leafNode.revision?.changedAt ?? 0).toBe(0);
    });
    expect(leafNode.status).toBe(before);
    expect(leafNode.version).toBe(version);
    expect(inputs).toBe(1);
    expect(calls).toBe(0);
    expect(seen).toEqual([]);
    x.set(133);
    expect(calls).toBe(width);
    expect(seen).toEqual(leaves.map((_, i) => i + 1));
    x.set(135);
    expect(calls).toBe(width);
    subs.forEach((h) => h.destroy());
    inputs = 0;
    x.set(136);
    expect(inputs).toBe(0);
    expect(leaves[0]()).toBe(0);
    expect(inputs).toBe(1);
    x.destroy();
  });
  it('honours explicit reads, repeated writes and competing effects in a batch', () => {
    const x = atom(0),
      y = atom(0);
    const parity = compute(() => x() & 1);
    const leaf = compute(() => parity() + 10);
    const seen: number[] = [];
    const sub = syncEffect(leaf, (n) => seen.push(n)),
      other = syncEffect(y, (n) => seen.push(n));
    for (let i = 1; i <= 64; i++) x.set(2 * i);
    seen.length = 0;
    batch(() => {
      x.set(129);
      expect(leaf()).toBe(11);
      x.set(130);
      expect(parity()).toBe(0);
      x.set(131);
      y.set(99);
      expect(seen).toEqual([]);
    });
    expect(seen).toEqual([11, 99]);
    sub.destroy();
    other.destroy();
    x.destroy();
    y.destroy();
  });
  it('does no work before delayed demand and releases a cancelled path', () => {
    const x = atom(0);
    let inputs = 0,
      calls = 0;
    const parity = compute(() => {
      inputs++;
      return x() & 1;
    });
    const leaf = compute(() => {
      calls++;
      return parity();
    });
    x.set(2);
    expect(inputs).toBe(0);
    const sub = effect(leaf, () => {});
    runEffects();
    for (let i = 2; i <= 64; i++) {
      x.set(2 * i);
      runEffects();
    }
    inputs = calls = 0;
    x.set(129);
    x.set(130);
    expect(inputs).toBe(0);
    runEffects();
    expect([inputs, calls]).toEqual([1, 0]);
    x.set(131);
    sub.destroy();
    runEffects();
    expect(inputs).toBe(1);
    expect(leaf()).toBe(1);
    x.destroy();
  });
  it('delivers a failure once, including when caught downstream', () => {
    const x = atom(0);
    let failures = 0;
    const parity = compute(() => {
      const n = x();
      if (n === 129) {
        failures++;
        throw Error('failed');
      }
      return n & 1;
    });
    const leaf = compute(() => {
      try {
        return parity();
      } catch {
        return -1;
      }
    });
    const seen: number[] = [];
    const sub = syncEffect(leaf, (n) => seen.push(n));
    for (let i = 1; i <= 64; i++) x.set(2 * i);
    x.set(129);
    expect(failures).toBe(1);
    x.set(131);
    expect(seen).toEqual([0, -1, 1]);
    sub.destroy();
    x.destroy();
  });
  it('does not bypass an untracked read or mutable object', () => {
    const x = atom(0),
      hidden = atom(0);
    const parity = compute(() => x() & 1);
    const a = compute(() => parity() + runAsUntracked(hidden));
    const b = compute(() => ({ n: parity() }));
    let calls = 0;
    const s = syncEffect(a, () => {}),
      t = syncEffect(b, () => {
        calls++;
      });
    for (let i = 1; i <= 64; i++) {
      hidden.set(i);
      x.set(i * 2);
      expect(a()).toBe(i);
    }
    expect(calls).toBe(65);
    s.destroy();
    t.destroy();
    x.destroy();
    hidden.destroy();
  });

  it('keeps subscriber order after a dynamic cycle through the first reader', () => {
    const x = atom(0);
    const gate = compute((): number => (x() === 129 ? views[0]() : x() & 1));
    const views = Array.from({ length: 8 }, (_, i) =>
      compute((): number => gate() + i),
    );
    const seen: number[] = [];
    const subs = views.map((view, i) =>
      syncEffect(view, () => seen.push(i), { onError: () => seen.push(-1) }),
    );
    for (let i = 1; i <= 64; i++) x.set(2 * i);
    seen.length = 0;
    x.set(129);
    expect(seen).toEqual(Array(8).fill(-1));
    views.forEach((view) => expect(() => view()).toThrow('Detected cycle'));
    seen.length = 0;
    x.set(131);
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    subs.forEach((h) => h.destroy());
    x.destroy();
  });

  it('rechecks object output after a scalar checkpoint changes', () => {
    const x = atom(0);
    const parity = compute(() => x() & 1);
    const leaf = compute(() => (parity() ? { n: 1 } : 0));
    let actions = 0;
    const sub = syncEffect(leaf, () => {
      actions++;
    });
    for (let i = 1; i <= 64; i++) x.set(i * 2);
    expect('stopHint' in getAtomNode(parity)).toBe(false);
    x.set(129);
    x.set(131);
    expect(actions).toBe(3);
    sub.destroy();
    x.destroy();
  });
  it.each([
    true,
    false,
  ])('preserves both inputs when a mixed reader is first = %s', (first) => {
    const x = atom(0),
      y = atom(0);
    const parity = compute(() => x() & 1);
    let calls = 0;
    const plain = compute(() => {
      calls++;
      return parity() + 5;
    });
    const mixed = compute(() => y() + parity());
    const seen: number[] = [];
    const watch = () => syncEffect(mixed, (n) => seen.push(n));
    const read = () => syncEffect(plain, () => {});
    const subs = first ? [watch(), read()] : [read(), watch()];
    for (let i = 1; i <= 64; i++) x.set(i * 2);
    calls = 0;
    for (let i = 1; i <= 16; i++)
      batch(() => {
        x.set(128 + 2 * i);
        y.set(i);
      });
    expect(calls).toBe(0);
    expect(seen).toEqual(Array.from({ length: 17 }, (_, i) => i));
    x.set(161);
    expect(plain()).toBe(6);
    expect(mixed()).toBe(17);
    subs.forEach((sub) => sub.destroy());
    x.destroy();
    y.destroy();
  });
  it('preserves the first mixed reader after a cycle in the checkpoint', () => {
    const x = atom(0),
      y = atom(10);
    const p = compute((): number => (x() === 129 ? mixed() : x() & 1));
    const mixed = compute((): number => y() + p());
    const leaf = compute(() => p() + 20);
    const log: number[] = [];
    const opts = { onError: () => log.push(-1) };
    const subs = [mixed, leaf].map((f) =>
      syncEffect(f, (n) => log.push(n), opts),
    );
    for (let i = 1; i <= 64; i++) x.set(i * 2);
    log.length = 0;
    x.set(129);
    expect(log).toEqual([-1, -1]);
    x.set(131);
    expect(log).toEqual([-1, -1, 11, 21]);
    subs.forEach((sub) => sub.destroy());
    x.destroy();
    y.destroy();
  });

  it.each([
    false,
    true,
  ])('exposes a pending leaf to a detached ancestor (sync %s)', (sync) => {
    const x = atom(0);
    const p = compute(() => x() & 1);
    const leaf = compute(() => p() + 5);
    const external = compute(() => leaf() + 1);
    const sub = (sync ? syncEffect : effect)(leaf, () => {});
    runEffects();
    for (let i = 1; i <= 64; i++) {
      x.set(2 * i);
      runEffects();
    }
    expect(external()).toBe(6);
    batch(() => {
      x.set(129);
      expect(external()).toBe(7);
      x.set(130);
      expect(external()).toBe(6);
    });
    runEffects();
    expect(external()).toBe(6);
    sub.destroy();
    x.destroy();
  });
  it('resumes a held prefix when a batch ends in an error', () => {
    const x = atom(0);
    const p = compute(() => x() & 1);
    const leaf = compute(() => p() + 2);
    const seen: number[] = [];
    const sub = syncEffect(leaf, (n) => seen.push(n));
    for (let i = 1; i <= 64; i++) x.set(2 * i);
    expect(() =>
      batch(() => {
        x.set(129);
        throw Error('batch failed');
      }),
    ).toThrow('batch failed');
    expect(seen).toEqual([2, 3]);
    x.set(130);
    expect(seen).toEqual([2, 3, 2]);
    sub.destroy();
    x.destroy();
  });

  it.each([
    false,
    true,
  ])('keeps the first reader on the stack after resumption (sync %s)', (sync) => {
    for (const extra of [false, true]) {
      const x = atom(0);
      const y = atom(1);
      const p = compute((): number => {
        const n = x();
        if (n !== 129) return n & 1;
        if (extra) return y() + leaf();
        try {
          return leaf();
        } catch {
          return leaf();
        }
      });
      const leaf = compute((): number => {
        try {
          return p() + 2;
        } catch {
          return -1;
        }
      });
      const seen: number[] = [];
      const sub = (sync ? syncEffect : effect)(leaf, (v) => seen.push(v));
      runEffects();
      for (let i = 1; i <= 64; i++) {
        x.set(2 * i);
        runEffects();
      }
      for (const n of [129, 131, 132]) {
        x.set(n);
        runEffects();
      }
      expect(seen).toEqual([2, -1, 3, 2]);
      sub.destroy();
      x.destroy();
      y.destroy();
    }
  });
  it.each([
    false,
    true,
  ])('retires a changing checkpoint and finds a deeper stable result (sync %s)', (sync) => {
    const x = atom(0);
    let inputs = 0;
    let calls = 0;
    const first = compute(() => {
      inputs++;
      return x() & 3;
    });
    const parity = compute(() => first() & 1);
    const leaf = compute(() => {
      calls++;
      return parity() + 10;
    });
    const seen: number[] = [];
    const sub = (sync ? syncEffect : effect)(leaf, (n) => seen.push(n));
    runEffects();
    function write(value: number) {
      x.set(value);
      runEffects();
    }
    for (let i = 1; i <= 64; i++) write(4 * i);
    calls = 0;
    // A single hit breaks the run of misses.
    for (let i = 257; i <= 263; i++) write(i);
    write(267);
    for (let i = 268; i <= 274; i++) write(i);
    write(278);
    expect(calls).toBe(14);

    for (let i = 279; i <= 286; i++) write(i);
    inputs = calls = 0;
    seen.length = 0;
    batch(() => {
      x.set(287);
      x.set(289);
      // Ordinary invalidation has reached the leaf before demand.
      const node = getAtomNode(leaf) as ComputedNode<number>;
      expect(node.status).toBe(COMPUTED_STATUS_STALE);
      expect([inputs, calls]).toEqual([0, 0]);
    });
    if (!sync) expect(inputs).toBe(0);
    runEffects();
    expect([inputs, calls]).toEqual([1, 1]);
    expect(seen).toEqual([11]);

    // The old checkpoint keeps changing. Its child now stays equal.
    calls = 0;
    for (let i = 1; i <= 96; i++) write(289 + 2 * i);
    expect(calls).toBeLessThanOrEqual(34);
    expect(seen).toEqual([11]);
    write(482);
    expect(seen).toEqual([11, 10]);
    sub.destroy();
    x.destroy();
  });

  it.each([
    false,
    true,
  ])('counts actual changes under a mixed first reader (sync %s)', (sync) => {
    const x = atom(0);
    const y = atom(0);
    const gate = compute(() => x() & 1);
    const mixed = compute(() => y() + gate());
    let calls = 0;
    const plain = compute(() => {
      calls++;
      return gate() + 100;
    });
    const subscribe = sync ? syncEffect : effect;
    let a = 0,
      b = 0;
    const left = subscribe(mixed, (v) => {
      a = v;
    });
    const right = subscribe(plain, (v) => {
      b = v;
    });
    runEffects();
    function write(value: number) {
      x.set(value);
      runEffects();
    }
    for (let i = 1; i <= 64; i++) write(2 * i);
    calls = 0;
    for (let i = 129; i <= 135; i++) write(i);
    write(137);
    for (let i = 138; i <= 144; i++) write(i);
    write(146);
    expect(calls).toBe(14);
    for (let i = 147; i <= 154; i++) write(i);
    calls = 0;
    batch(() => {
      x.set(156);
      const node = getAtomNode(plain) as ComputedNode<number>;
      expect(node.status).toBe(COMPUTED_STATUS_STALE);
      y.set(4);
      expect(calls).toBe(0);
    });
    runEffects();
    expect(calls).toBe(1);
    expect([a, b]).toEqual([4, 100]);
    for (let i = 1; i <= 64; i++) write(156 + 2 * i);
    calls = 0;
    for (let i = 65; i <= 80; i++) write(156 + 2 * i);
    expect(calls).toBe(0);
    write(317);
    expect([a, b]).toEqual([5, 101]);
    left.destroy();
    right.destroy();
    x.destroy();
    y.destroy();
  });

  it.each([false, true])('rediscovers late equal results (sync %s)', (sync) => {
    const x = atom(0);
    const p = compute(() => x() & 1);
    let calls = 0;
    const leaf = compute(() => {
      calls++;
      return p() + 2;
    });
    const seen: number[] = [];
    const sub = (sync ? syncEffect : effect)(leaf, (n) => seen.push(n));
    runEffects();
    for (let i = 1; i <= 128; i++) {
      x.set(i);
      runEffects();
    }
    expect(seen.length).toBe(129);
    calls = 0;
    for (let i = 1; i <= 96; i++) {
      x.set(128 + i * 2);
      runEffects();
    }
    expect(calls).toBeLessThanOrEqual(37);
    expect(seen.length).toBe(129);
    x.set(321);
    runEffects();
    expect(seen[seen.length - 1]).toBe(3);
    sub.destroy();
    x.destroy();
  });

  it.each([
    true,
    false,
  ])('keeps every logical caller during a new edge (sync %s)', (sync) => {
    const x = atom(0),
      y = atom(1);
    const g = compute((): number => (x() === 129 ? y() + mid() : x() & 1));
    const mid = compute((): number => {
      try {
        return g() + 2;
      } catch {
        return -1;
      }
    });
    const end = compute(() => mid() + 100);
    const seen: number[] = [];
    const h = (sync ? syncEffect : effect)(end, (v) => seen.push(v));
    runEffects();
    for (let i = 1; i <= 64; i++) {
      x.set(i * 2);
      runEffects();
    }
    for (const n of [129, 131, 132]) {
      x.set(n);
      runEffects();
    }
    expect(seen).toEqual([102, 99, 103, 102]);
    h.destroy();
    x.destroy();
    y.destroy();
  });
  it('keeps a nested mixed reader computing after a branch change', () => {
    const x = atom(0),
      y = atom(0),
      z = atom(0);
    const g = compute((): number => (x() === 129 ? b() : x() & 1));
    const a = compute(() => g() + 100);
    const b = compute((): number => {
      if (!y()) return g();
      z();
      try {
        return b() + 1;
      } catch {
        return -10;
      }
    });
    const seen: number[] = [];
    const sa = syncEffect(a, (v) => seen.push(v));
    const sb = syncEffect(b, () => {});
    for (let i = 1; i <= 64; i++) x.set(i * 2);
    batch(() => {
      x.set(129);
      y.set(1);
    });
    expect(seen).toEqual([100, 90]);
    x.set(131);
    expect(seen).toEqual([100, 90, 101]);
    sa.destroy();
    sb.destroy();
    x.destroy();
    y.destroy();
    z.destroy();
  });

  it.each([
    true,
    false,
  ])('lets a mixed reader drop the gate before testing a cycle (sync %s)', (sync) => {
    const x = atom(0);
    const y = atom(0);
    const gate = compute((): number => {
      const n = x();
      if (n !== 129) return n & 1;
      try {
        return mixed();
      } catch {
        return -1;
      }
    });
    const mixed = compute((): number => (y() ? 1 : gate()));
    const plain = compute(() => gate() + 100);
    const seen: number[] = [];
    const watch = sync ? syncEffect : effect;
    const a = watch(mixed, () => {});
    const b = watch(plain, (value) => {
      seen.push(value);
    });
    runEffects();
    for (let i = 1; i <= 64; i++) {
      x.set(i * 2);
      runEffects();
    }
    batch(() => {
      x.set(129);
      y.set(1);
    });
    runEffects();
    expect(seen).toEqual([100, 101]);
    expect(mixed()).toBe(1);
    expect(plain()).toBe(101);
    a.destroy();
    b.destroy();
    x.destroy();
    y.destroy();
  });
});
