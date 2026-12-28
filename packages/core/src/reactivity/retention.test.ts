import { describe, expect, it } from 'vitest';
import { createScope } from '../scope/createScope';
import { createAtomSubject } from '../utils/atomSubject';
import { batch } from '../utils/batch';
import { runAsUntracked } from '../utils/runAsUntracked';
import { runEffects } from '../utils/runEffects';
import {
  ATOM_SYMBOL,
  AtomUpdateError,
  atom,
  compute,
  effect,
  getAtomNode,
  NODE_TYPE_EFFECT,
  RUNTIME,
  syncEffect,
} from './reactivity';
import type { Atom, SourceAtom } from './types';

function expectObservers(source: Atom<unknown>, live = 0, maxSlots = live) {
  const list = getAtomNode(source).observerRefs;
  const items = list?.items ?? [];
  expect(items.filter((ref) => ref?.node)).toHaveLength(live);
  expect(list?.live ?? 0).toBe(live);
  expect(
    items.filter((ref) => ref?.node.type === NODE_TYPE_EFFECT),
  ).toHaveLength(list?.effects ?? 0);
  expect(items.length).toBeLessThanOrEqual(maxSlots);
  for (let i = 0; i < items.length; i++) {
    if (items[i]) expect(items[i]?.index).toBe(i);
  }
}

describe.each([true, false])('observer retention (sync = %s)', (sync) => {
  it.each([1, 100, 10_000])('releases %i private computations', (count) => {
    for (const period of [Infinity, 50, 1]) {
      const source = atom(0);
      let calls = 0;
      for (let i = 1; i <= count; i++) {
        const value = compute(() => source() % 2);
        const sub = effect(value, () => calls++, { sync });
        if (!sync) runEffects();
        sub.destroy();
        if (i % period === 0) source.set(i);
      }
      expectObservers(source);
      source.set(-1);
      source.set(-2);
      runEffects();
      expectObservers(source);
      expect(calls).toBe(count);
    }
  });

  it('disconnects a live single input before a throwing cleanup reconnects it', () => {
    const source = atom(0);
    const unrelated = atom(0);
    const view = compute(source);
    const log: number[] = [];
    const failure = new Error('cleanup');
    let cleanups = 0;
    let stop: (() => void) | undefined;
    const { destroy } = effect(view, (v) => log.push(v), {
      sync,
      onDestroy() {
        cleanups++;
        destroy();
        expectObservers(view);
        expectObservers(source);
        source.set(1);
        expect(view()).toBe(1);
        stop = effect(view, (v) => log.push(v), { sync }).destroy;
        throw failure;
      },
    });
    runEffects();
    // An untracked read in a later epoch promotes the active cache.
    unrelated.set(1);
    expect(view()).toBe(0);
    expect(destroy).toThrow(failure);
    destroy();
    runEffects();
    source.set(2);
    runEffects();
    expect(cleanups).toBe(1);
    expect(log).toEqual([0, 1, 2]);
    stop?.();
    expectObservers(view);
    expectObservers(source);
  });

  it.each([
    'prefix',
    'alternate',
  ])('compacts %s removals when the tail leaves', (pattern) => {
    const source = atom(0);
    const view = compute(source);
    const log: number[] = [];
    const indices = Array.from({ length: 65 }, (_, i) => i);
    const remove = indices
      .slice(0, 32)
      .map((i) => (pattern === 'prefix' ? i : 2 * i));
    const keep = indices.filter((i) => i < 64 && !remove.includes(i));
    const off: (() => void)[] = indices.map(
      (i) =>
        effect(
          view,
          (v) => {
            if (v === 0) return;
            log.push(i);
            if (i === keep[0]) off[keep[1]]();
          },
          { sync },
        ).destroy,
    );
    runEffects();
    for (const index of remove) off[index]();
    expectObservers(view, 33, 65);
    // Popping the final slot also crosses the compaction threshold.
    off[64]();
    expectObservers(view, 32);
    const extra = effect(
      view,
      (v) => {
        if (v) log.push(65);
      },
      { sync },
    );
    runEffects();
    source.set(1);
    runEffects();
    expect(log).toEqual([keep[0], ...keep.slice(2), 65]);
    expectObservers(view, 32, 33);
    for (const destroy of off) destroy();
    expectObservers(view, 1);
    extra.destroy();
    expectObservers(view);
    expectObservers(source);
  });

  it.each([
    { kind: 'inline', gap: false },
    { kind: 'inline', gap: true },
    { kind: 'shared', gap: false },
    { kind: 'shared', gap: true },
  ])('keeps $kind readers in order after compaction (gap = $gap)', ({
    kind,
    gap,
  }) => {
    const source = atom(0);
    const view = compute(source);
    // Reach the quarter and half thresholds with the same number of readers.
    const remaining = 36;
    const width = remaining * (kind === 'inline' ? 4 : 2);
    const ids = Array.from({ length: width }, (_, i) => i);
    const readers = ids.map(() => (kind === 'inline' ? compute(source) : view));
    const log: number[] = [];
    let returning = -1;
    let stop: (() => void) | undefined;
    const off = ids.map(
      (i) =>
        effect(readers[i], () => log.push(i), {
          sync,
          onDestroy() {
            if (i !== returning) return;
            stop = effect(readers[i], () => log.push(i), { sync }).destroy;
          },
        }).destroy,
    );
    runEffects();
    log.length = 0;

    // Both ends of the candidate suffix are occupied. A single gap near
    // its end means the reader immediately before the suffix is still live.
    const start = width - remaining;
    for (let i = 0; i < start - 1; i++) off[i]();
    const lastRemoval = gap ? width - 2 : start - 1;
    off[lastRemoval]();
    const live = ids.slice(start - 1).filter((i) => i !== lastRemoval);
    expectObservers(kind === 'inline' ? source : view, remaining);
    source.set(1);
    runEffects();
    expect(log.splice(0)).toEqual(live);

    // Reattach a moved reader from its own cleanup, then remove its former
    // last sibling through the original handle.
    returning = live.splice(17, 1)[0];
    off[returning]();
    runEffects();
    expect(log.splice(0)).toEqual([returning]);
    off[returning]();
    off[width - 1]();
    source.set(2);
    runEffects();
    expect(log.splice(0)).toEqual([...live.slice(0, -1), returning]);

    for (const destroy of off) destroy();
    stop?.();
    expectObservers(source);
    for (const reader of new Set(readers)) expectObservers(reader);
    source.set(3);
    runEffects();
    source.set(4);
    runEffects();
    expect(log).toEqual([]);
  });

  it('releases a former input before a direct effect cancels its reader', () => {
    const gate = atom(true);
    const previous = atom(0);
    const current = atom(0);
    const former = compute(previous);
    const selected = compute(() => (gate() ? former() : current()));
    const log: string[] = [];
    const sub = effect(selected, (v) => log.push('value' + v), { sync });
    const temporary = effect(former, () => {}, { sync });
    const direct = effect(
      current,
      (v) => {
        log.push('direct' + v);
        if (v) sub.destroy();
      },
      { sync },
    );
    runEffects();
    gate.set(false);
    runEffects();
    temporary.destroy();
    expectObservers(previous);
    expectObservers(former);
    log.length = 0;
    batch(() => {
      previous.set(1);
      current.set(1);
    });
    runEffects();
    expect(log).toEqual(['direct1']);
    expect(selected()).toBe(1);
    direct.destroy();
    for (const input of [gate, previous, current, former, selected])
      expectObservers(input);
  });

  it.each([
    true,
    false,
  ])('keeps a shared branch in place until its last reader leaves (keep sibling = %s)', (keep) => {
    const input = atom(0);
    const x = compute(input);
    const y = compute(input);
    const log: string[] = [];
    const options = { sync, waitChanges: true };
    let first = effect(x, () => {}, options);
    const sibling = keep
      ? effect(x, () => log.push('sibling'), options)
      : undefined;
    const second = effect(
      y,
      () => {
        log.push('y');
        first.destroy();
      },
      options,
    );
    runEffects();

    first.destroy();
    expectObservers(input, keep ? 2 : 1);
    expect(x()).toBe(0);
    first = effect(x, () => log.push('returning'), options);
    runEffects();
    input.set(1);
    runEffects();
    expect(log).toEqual(keep ? ['sibling', 'returning', 'y'] : ['y']);

    sibling?.destroy();
    second.destroy();
    for (const source of [input, x, y]) expectObservers(source);
  });

  it('keeps attachment order when a batch reads warmed branches out of order', () => {
    const source = atom(0);
    const head = compute(source);
    const readers = Array.from({ length: 5 }, () => compute(head));
    const log: number[] = [];
    const subs = readers.map((reader, i) =>
      effect(reader, () => log.push(i), { sync }),
    );
    runEffects();
    for (let i = 1; i <= 40; i++) {
      batch(() => source.set(i));
      runEffects();
    }
    const order = [3, 1, 4, 2, 0];
    batch(() => {
      source.set(41);
      for (const i of order) expect(readers[i]()).toBe(41);
    });
    runEffects();
    log.length = 0;
    source.set(42);
    runEffects();
    expect(log).toEqual([0, 1, 2, 3, 4]);
    for (const sub of subs) sub.destroy();
    for (const input of [source, head, ...readers]) expectObservers(input);
  });

  it('follows the new connections after releasing a shared chain', () => {
    const gate = atom(true);
    const root = atom(0);
    const other = atom(0);
    const former = compute(compute(root));
    const x = compute(() => (gate() ? former() : other()));
    const y = compute(() => (gate() ? former() : other()));
    const log: string[] = [];
    const first = effect(x, (v) => log.push('x' + v), { sync });
    const second = effect(y, (v) => log.push('y' + v), { sync });
    runEffects();
    // The current path reaches y first. The former path reached x first.
    batch(() => {
      gate.set(false);
      y();
    });
    runEffects();
    expectObservers(former);
    log.length = 0;
    batch(() => {
      root.set(1);
      other.set(2);
      // Reading x first cannot move its existing link ahead of y.
      expect(x()).toBe(2);
    });
    runEffects();
    expect(log).toEqual(['y2', 'x2']);
    batch(() => other.set(3));
    runEffects();
    expect(log).toEqual(['y2', 'x2', 'y3', 'x3']);
    first.destroy();
    second.destroy();
    for (const input of [gate, root, other, former, x, y])
      expectObservers(input);
  });

  it.each([
    false,
    true,
  ])('ignores writes to a detached fork before cancellation (write B = %s)', (writeB) => {
    const gate = atom(true);
    const a = atom(1);
    const b = atom(1);
    const other = atom(2);
    const left = compute(a);
    const right = compute(compute(b));
    const former = compute(() => left() + right());
    const current = compute(() => (gate() ? former() : other()));
    const log: string[] = [];
    const reader = effect(current, (v) => log.push('current' + v), { sync });
    const direct = effect(
      other,
      (v) => {
        log.push('direct' + v);
        if (v === 3) reader.destroy();
      },
      { sync },
    );
    runEffects();
    gate.set(false);
    runEffects();
    expectObservers(former);
    log.length = 0;
    if (writeB) b.set(2);
    batch(() => {
      a.set(2);
      other.set(3);
    });
    runEffects();
    expect(log).toEqual(['direct3']);
    expect(current()).toBe(3);
    direct.destroy();
    for (const input of [gate, a, b, left, right, former, current, other])
      expectObservers(input);
  });

  it('refreshes both warmed routes when a shared branch gains a reader', () => {
    const a = atom(0);
    const b = atom(0);
    const other = atom(0);
    const shared = compute(() => a() + b());
    const leaf = compute(() => shared() * 2);
    const log: string[] = [];
    const sub = effect(leaf, (v) => log.push('leaf' + v), { sync });
    runEffects();
    for (let i = 1; i <= 40; i++) {
      batch(() => a.set(i));
      runEffects();
      batch(() => b.set(i));
      runEffects();
    }

    // Changing an unrelated graph must not hide a later edit to either route.
    const temporary = effect(compute(other), () => {}, { sync });
    runEffects();
    temporary.destroy();
    const direct = effect(shared, (v) => log.push('shared' + v), { sync });
    runEffects();
    log.length = 0;
    batch(() => b.set(41));
    runEffects();
    batch(() => a.set(42));
    runEffects();
    expect(log).toEqual(['shared81', 'leaf162', 'shared83', 'leaf166']);
    direct.destroy();
    sub.destroy();
    for (const input of [a, b, shared, leaf, other]) expectObservers(input);
  });

  it('accepts new siblings after warming a former fork with one reader', () => {
    const root = atom(0);
    const shared = compute(root);
    const left = compute(() => shared() + 1);
    const log: string[] = [];
    const sub = effect(left, (v) => log.push('left' + v), { sync });
    const direct = effect(shared, () => {}, { sync });
    runEffects();
    root.set(1);
    runEffects();
    direct.destroy();

    for (let i = 2; i <= 41; i++) {
      batch(() => root.set(i));
      runEffects();
    }
    expect(log[log.length - 1]).toBe('left42');
    const right = compute(() => shared() * 2);
    const other = effect(right, (v) => log.push('right' + v), { sync });
    runEffects();
    log.length = 0;
    batch(() => root.set(42));
    runEffects();
    expect(log).toEqual(['left43', 'right84']);
    other.destroy();
    sub.destroy();
    for (const input of [root, shared, left, right]) expectObservers(input);
  });

  it('invalidates smaller routes after warming a wide graph', () => {
    const source = atom(0);
    const leaf = compute(source);
    const wide = atom(0);
    let calls = 0;
    const first = effect(leaf, () => {}, { sync });
    const many = Array.from({ length: 513 }, () =>
      effect(compute(wide), () => calls++, { sync }),
    );
    runEffects();
    for (const input of [source, wide]) {
      for (let i = 1; i <= 40; i++) {
        batch(() => input.set(i));
        runEffects();
      }
    }
    expect(calls).toBe(513 * 41);
    const values: number[] = [];
    const second = effect(leaf, (v) => values.push(v), { sync });
    runEffects();
    batch(() => source.set(41));
    runEffects();
    expect(values).toEqual([40, 41]);
    first.destroy();
    second.destroy();
    for (const sub of many) sub.destroy();
    for (const input of [source, leaf, wide]) expectObservers(input);
  });

  it.each([
    8, 24,
  ])('preserves attachment order and indices across %i branches', (count) => {
    const root = atom(0);
    const head = compute(root);
    const branches = Array.from({ length: count }, () => compute(head));
    for (const branch of branches) branch();
    const log: number[] = [];
    const order = branches.map((_, i) => count - i - 1);
    const subscriptions = order.map((index) =>
      effect(branches[index], () => log.push(index), { sync }),
    );
    runEffects();
    subscriptions[2].destroy();
    log.length = 0;
    root.set(1);
    runEffects();
    const expected = order.filter((i) => i !== count - 3);
    expect(log).toEqual(expected);
    expectObservers(head, count - 1, count > 16 ? count : count - 1);
    subscriptions[0].destroy();
    log.length = 0;
    root.set(2);
    runEffects();
    expect(log).toEqual(expected.slice(1));
    for (const sub of subscriptions) sub.destroy();
    expectObservers(head);
    expectObservers(root);
  });

  it('keeps both descendant queues when a mixed batch prunes sparse siblings', () => {
    const source = atom(0);
    const branches = Array.from({ length: 20 }, () => compute(source));
    const ids = branches.map((_, i) => i);
    const left = compute(branches[0]);
    const right = compute(branches[19]);
    const leaves = [compute(left), compute(right)];
    const log: string[] = [];
    const expected = (indices: number[], value: number) => [
      ...indices.map((i) => i + '=' + value),
      'leaf0=' + value,
      'leaf1=' + value,
    ];
    const readers = branches.map((branch, i) =>
      effect(branch, (v) => log.push(i + '=' + v), { sync }),
    );
    const nested = leaves.map((leaf, i) =>
      effect(leaf, (v) => log.push('leaf' + i + '=' + v), { sync }),
    );
    runEffects();
    log.length = 0;

    // Both ends of the packed list extend the traversal by another level.
    expectObservers(source, 20);
    source.set(1);
    runEffects();
    expect(log.splice(0)).toEqual(expected(ids, 1));

    readers[1].destroy();
    expectObservers(branches[1]);
    expectObservers(source, 19, 20);
    expect(getAtomNode(source).observerRefs?.items[1]).toBeUndefined();
    source.set(2);
    runEffects();
    expect(log.splice(0)).toEqual(expected([0, ...ids.slice(2)], 2));

    // The last attached direct reader runs before the queued descendants.
    const direct = effect(
      source,
      (v) => {
        log.push('direct=' + v);
        for (const reader of readers.slice(2, 11)) reader.destroy();
      },
      { sync, waitChanges: true },
    );
    runEffects();
    batch(() => {
      source.set(3);
      source.set(4);
      expect(log).toEqual([]);
    });
    runEffects();
    const kept = [0, ...ids.slice(11)];
    expect(log.splice(0)).toEqual(['direct=4', ...expected(kept, 4)]);
    for (const branch of branches.slice(1, 11)) expectObservers(branch);

    // Removing the direct reader compacts the list back to computed nodes.
    direct.destroy();
    expectObservers(source, kept.length);
    source.set(5);
    runEffects();
    expect(log).toEqual(expected(kept, 5));
    for (const reader of nested) reader.destroy();
    for (const i of kept) readers[i].destroy();
    for (const node of [source, ...branches, left, right, ...leaves]) {
      expectObservers(node);
    }
  });

  it('bounds storage while one reader stays subscribed', () => {
    const source = atom(0);
    const shared = compute(() => source() + 1);
    const values: number[] = [];
    const reader = effect(shared, (v) => values.push(v), { sync });
    runEffects();
    for (let i = 0; i < 10_000; i++) {
      const sub = effect(shared, () => {}, { sync });
      if (!sync) runEffects();
      sub.destroy();
    }
    expectObservers(source, 1);
    expectObservers(shared, 1, 64);
    source.set(1);
    runEffects();
    expect(values).toEqual([1, 2]);
    reader.destroy();
    reader.destroy();
    expectObservers(shared);
    expectObservers(source);
  });
});

describe('computed lifetimes', () => {
  it('tracks a repeated selector pair before reading a third input', () => {
    const gate = atom(false);
    const a = atom(1);
    const b = atom(2);
    const extra = atom(10);
    const left = compute(a);
    const right = compute(b);
    const selected = compute(() => {
      const pick = () => (gate() ? right() : left());
      return pick() + pick() + extra();
    });
    const seen: number[] = [];
    const sub = syncEffect(selected, (v) => seen.push(v));
    gate.set(true);
    expectObservers(gate, 1);
    expectObservers(left);
    expectObservers(right, 1);
    expectObservers(extra, 1);
    a.set(5);
    extra.set(20);
    b.set(3);
    expect(seen).toEqual([12, 14, 24, 26]);
    sub.destroy();
    for (const input of [gate, a, b, extra, left, right])
      expectObservers(input);
  });

  it('reconnects a single-input chain after its source changed while detached', () => {
    const gate = atom(true);
    const source = atom(1);
    const middle = compute(source);
    const branch = compute(middle);
    const selected = compute(() => (gate() ? branch() : 0));
    const seen: number[] = [];
    const sub = syncEffect(selected, (v) => seen.push(v));
    gate.set(false);
    gate.set(true);
    gate.set(false);
    for (const input of [source, middle, branch]) expectObservers(input);
    source.set(2);
    batch(() => {
      gate.set(true);
      expect(selected()).toBe(2);
      source.set(3);
    });
    expect(seen).toEqual([1, 0, 1, 0, 3]);
    sub.destroy();
    for (const input of [gate, source, middle, branch]) expectObservers(input);
  });

  it('preserves distinct inputs when a switching graph grows and shrinks', () => {
    const width = atom(14);
    const sources = Array.from({ length: 18 }, (_, i) => atom(i + 1));
    const inputs = sources.map((read) => compute(read));
    const total = compute(() => {
      const size = width();
      let sum = 0;
      for (let i = size - 1; i >= 0; --i) sum += inputs[i]();
      return sum + inputs[size - 1]();
    });
    const seen: number[] = [];
    const sub = syncEffect(total, (v) => seen.push(v));
    const sizes = [15, 16, 17, 3, 18];
    for (const size of sizes) {
      width.set(size);
      inputs.forEach((input, i) => expectObservers(input, i < size ? 1 : 0));
    }
    expect(seen).toEqual([14, ...sizes].map((n) => (n * (n + 1)) / 2 + n));
    sub.destroy();
    for (const input of [width, ...sources, ...inputs]) expectObservers(input);
  });

  it('keeps the order of a displaced input read later in the same pass', () => {
    const insert = atom(false);
    const a = atom(1);
    const b = atom(10);
    const left = compute(a);
    const right = compute(b);
    const selected = compute(() => (insert() ? right() + left() : left()));
    const sibling = compute(left);
    const log: string[] = [];
    const sub = syncEffect(selected, (v) => log.push('selected' + v));
    const other = syncEffect(sibling, (v) => {
      log.push('sibling' + v);
      if (v === 2) sub.destroy();
    });
    insert.set(true);
    expectObservers(left, 2);
    log.length = 0;
    a.set(2);
    expect(log).toEqual(['selected12', 'sibling2']);
    other.destroy();
    for (const input of [insert, a, b, left, right, selected, sibling])
      expectObservers(input);
  });

  it('keeps a shared input active across a switch between its readers', () => {
    const first = atom(true);
    const old = atom(1);
    const current = atom(2);
    const shared = compute(() => ({ value: first() ? old() : current() }));
    const left = compute(shared);
    const right = compute(shared);
    const branch = atom(true);
    const selected = compute(() => (branch() ? left() : right()));
    const seen: number[] = [];
    const sub = syncEffect(selected, (v) => seen.push(v.value));
    first.set(false);
    branch.set(false);
    expectObservers(left);
    expectObservers(right, 1);
    expectObservers(shared, 1);
    // The shared node never lost its last reader. Its previous atom can
    // still invalidate it once, even though the route to the effect changed.
    expectObservers(old, 1);
    old.set(3);
    expect(seen).toEqual([1, 2, 2]);
    expectObservers(old);
    sub.destroy();
    for (const input of [first, current, shared, left, right, branch, selected])
      expectObservers(input);
  });

  it('drops the previous input when its replacement fails', () => {
    const mode = atom(0);
    const a = atom(1);
    const b = atom(0);
    const left = compute(a);
    const right = compute(() => {
      const value = b();
      if (!value) throw new Error('offline');
      return value;
    });
    const selected = compute(() => (mode() ? right() : left()));
    const seen: Array<number | string> = [];
    const sub = syncEffect(selected, (value) => seen.push(value), {
      onError: () => seen.push('error'),
      onDestroy: () => seen.push('destroy'),
    });
    mode.set(1);
    expectObservers(left);
    expectObservers(a);
    a.destroy();
    b.set(2);
    b.destroy();
    expect(seen).toEqual([1, 'error', 2, 'destroy']);
    sub.destroy();
    for (const input of [mode, a, b, left, right, selected])
      expectObservers(input);
  });

  it('tracks a new computed branch even when its first value is equal', () => {
    const first = atom(true);
    const a = atom(1);
    const b = atom(1);
    const left = compute(() => a());
    const right = compute(() => b());
    const keepAlive = syncEffect(right, () => {});
    const selected = compute(() => (first() ? left() : right()));
    const value = compute(() => selected() + selected());
    const seen: number[] = [];
    const sub = syncEffect(value, (v) => seen.push(v));
    b.set(2);
    a.set(2);
    expect(right()).toBe(2);
    first.set(false);
    expect(seen).toEqual([2, 4]);
    keepAlive.destroy();
    b.set(3);
    expect(seen).toEqual([2, 4, 6]);
    sub.destroy();
    b.set(4);
    expect(value()).toBe(8);
    for (const input of [first, a, b, left, right, selected, value])
      expectObservers(input);
  });

  it('rechecks cached reads after losing the last reader inside a batch', () => {
    const source = atom(1);
    const unrelated = atom(0);
    const child = compute(() => source() + 1);
    const parent = compute(() => child() * 2);
    const seen: number[] = [];
    const sub = syncEffect(parent, (v) => seen.push(v));
    batch(() => {
      source.set(2);
      expect(child()).toBe(3);
      expect(parent()).toBe(6);
      // Prime both caches in a later epoch, without touching their inputs.
      unrelated.set(1);
      expect(child()).toBe(3);
      expect(parent()).toBe(6);
      sub.destroy();
      source.set(3);
      expect(parent()).toBe(8);
    });
    expect(seen).toEqual([4]);
    const next = syncEffect(parent, (v) => seen.push(v));
    source.set(4);
    expect(seen).toEqual([4, 8, 10]);
    next.destroy();
    for (const input of [source, child, parent]) expectObservers(input);
  });

  it('revalidates both sides of a live fork after the last reader leaves', () => {
    const source = atom(1);
    const extra = atom(false);
    let reads = 0;
    const shared = compute(() => {
      reads++;
      return source() * 2;
    });
    const left = compute(() => shared() + 1);
    const right = compute(() => shared() - 1);
    const sum = compute(() => left() + (extra() ? right() : 0));
    const seen: number[] = [];
    const sub = syncEffect(sum, (value) => seen.push(value));

    source.set(2);
    // A cached read must still append the new second input and its reverse link.
    extra.set(true);
    expectObservers(shared, 2);
    source.set(3);
    expect(seen).toEqual([3, 5, 8, 12]);
    sub.destroy();

    source.set(4);
    expect(sum()).toBe(16);
    expect(sum()).toBe(16);
    expect(reads).toBe(4);
    for (const input of [source, extra, shared, left, right, sum])
      expectObservers(input);
    const next = syncEffect(sum, (value) => seen.push(value));
    extra.set(false);
    expectObservers(right);
    source.set(5);
    expect(seen).toEqual([3, 5, 8, 12, 16, 9, 11]);
    next.destroy();
    expectObservers(shared);
    expectObservers(source);
  });

  it('keeps lazy validation when equal removes the last reader', () => {
    const source = atom(1);
    const value = compute(() => source(), {
      equal: (a, b) => {
        sub.destroy();
        return a === b;
      },
    });
    const seen: number[] = [];
    const sub = syncEffect(value, (v) => seen.push(v));

    source.set(2);
    expectObservers(value);
    expectObservers(source);
    source.set(3);
    expect(value()).toBe(3);
    expect(seen).toEqual([1]);
  });

  it('retries an observed comparator failure and releases the recovered cache', () => {
    const source = atom(1);
    const error = new Error('compare');
    let fail = true;
    const value = compute(() => source(), {
      equal: (a, b) => {
        if (fail) throw error;
        return a === b;
      },
    });
    const seen: number[] = [];
    const errors: unknown[] = [];
    const sub = syncEffect(value, (v) => seen.push(v), {
      onError: (cause) => errors.push(cause),
    });
    source.set(2);
    expect(errors).toEqual([error]);
    fail = false;
    expect(value()).toBe(2);
    expect(value()).toBe(2);
    source.set(3);
    expect(seen).toEqual([1, 3]);
    sub.destroy();
    source.set(4);
    expect(value()).toBe(4);
    expectObservers(source);
  });

  it('tracks a live read immediately after an untracked cache hit', () => {
    const a = atom(1);
    const b = atom(10);
    const first = compute(a);
    const second = compute(b);
    const keepFirst = syncEffect(first, () => {});
    const keepSecond = syncEffect(second, () => {});
    batch(() => {
      a.set(2);
      b.set(20);
    });

    // Only second is read again after restoring the current reader.
    const sum = compute(
      () => runAsUntracked(() => first() + second()) + second(),
    );
    const seen: number[] = [];
    const reader = syncEffect(sum, (value) => seen.push(value));
    expectObservers(first, 1);
    expectObservers(second, 2);
    keepFirst.destroy();
    keepSecond.destroy();
    expectObservers(first);
    expectObservers(a);
    expectObservers(second, 1);
    a.set(3);
    expect(seen).toEqual([42]);
    b.set(30);
    expect(seen).toEqual([42, 63]);
    reader.destroy();
    for (const node of [a, b, first, second, sum]) expectObservers(node);
  });

  it('retries a failed live computation before the next write', () => {
    const source = atom(1);
    let failed = true;
    const error = new Error('offline');
    const child = compute(() => {
      const value = source();
      if (failed) throw error;
      return value;
    });
    const parent = compute(() => {
      try {
        return child();
      } catch {
        return -1;
      }
    });
    const seen: number[] = [];
    const sub = syncEffect(parent, (v) => seen.push(v));
    expect(seen).toEqual([-1]);
    const unrelated = atom(0);
    unrelated.set(1);
    expect(() => child()).toThrow(error);
    failed = false;
    expect(child()).toBe(1);
    source.set(2);
    expect(seen).toEqual([-1, 2]);
    sub.destroy();
    for (const input of [source, child, parent]) expectObservers(input);
  });

  it('reactivates a previous input in the same slot before teardown', () => {
    const enabled = atom(true);
    const source = atom(1);
    const selected = compute(() => (enabled() ? source() : 0));
    const seen: Array<number | string> = [];
    const sub = syncEffect(selected, (v) => seen.push(v), {
      onDestroy: () => seen.push('destroy'),
    });
    enabled.set(false);
    enabled.set(true);
    source.destroy();
    expect(seen).toEqual([1, 0, 1, 'destroy']);
    expectObservers(source);
    expectObservers(enabled);
    expectObservers(selected);
    sub.destroy();
  });

  it('keeps unchanged inputs in the mask when a reader detaches', () => {
    const a = atom(1);
    const b = atom(2);
    const sum = compute(() => a() + b());
    const sub = syncEffect(sum, () => {});
    a.set(3);
    sub.destroy();
    b.set(4);
    expect(sum()).toBe(7);
    expectObservers(a);
    expectObservers(b);
  });

  it('tracks an unchanged computed input through detachment and reactivation', () => {
    const a = atom(1);
    const b = atom(2);
    const child = compute(() => b() * 2);
    const parent = compute(() => a() + child());
    const seen: number[] = [];
    const first = syncEffect(parent, (v) => seen.push(v));
    a.set(3);
    first.destroy();
    expectObservers(child);
    expectObservers(b);

    // The second read of child used the same slot and the same revision.
    // Its input mask must still invalidate the now detached parent.
    b.set(4);
    expect(parent()).toBe(11);
    const second = syncEffect(parent, (v) => seen.push(v));
    expectObservers(child, 1);
    b.set(5);
    expect(seen).toEqual([5, 7, 11, 13]);
    second.destroy();
    for (const input of [a, b, child, parent]) expectObservers(input);
  });

  it('keeps one edge per sibling on an unchanged dependency', () => {
    const a = atom(0);
    const b = atom(1);
    const left = compute(() => a() + b());
    const right = compute(() => a() * b());
    const total = compute(() => left() + right());
    const values: number[] = [];
    const sub = syncEffect(total, (v) => values.push(v));
    for (let i = 1; i <= 100; i++) a.set(i);
    expectObservers(b, 2);
    b.set(2);
    expect(values).toHaveLength(102);
    expect(values[101]).toBe(302);
    sub.destroy();
    for (const node of [a, b, left, right, total]) expectObservers(node);
  });

  it('validates the detached cache and reconnects nested computations', () => {
    const source = atom(1);
    const inner = compute(() => source() * 2);
    const outer = compute(() => ({ value: inner() }));
    const values: { value: number }[] = [];
    const subscribe = () => syncEffect(outer, (v) => values.push(v));
    subscribe().destroy();
    expect(outer()).toBe(values[0]);
    source.set(2);
    const snapshot = outer();
    expect(snapshot).toEqual({ value: 4 });
    expect(outer()).toBe(snapshot);
    expectObservers(source);
    expectObservers(inner);
    const sub = subscribe();
    expect(values[1]).toBe(snapshot);
    source.set(3);
    expect(values.map((v) => v.value)).toEqual([2, 4, 6]);
    sub.destroy();
    expectObservers(source);
    expectObservers(inner);
  });

  it('releases both queues when a scope ends inside a batch', () => {
    const scope = createScope();
    const source = atom(0);
    const shared = compute(() => source());
    const values: number[] = [];
    scope.syncEffect(shared, (v) => values.push(v));
    scope.effect(shared, (v) => values.push(v));
    runEffects();
    batch(() => {
      source.set(1);
      source.set(2);
      scope.destroy();
    });
    runEffects();
    expect(values).toEqual([0, 0]);
    expectObservers(source);
    expectObservers(shared);
  });

  it.each([
    true,
    false,
  ])('handles a fork appearing and disappearing on a single path (sync = %s)', (sync) => {
    const input = atom(0);
    const middle = compute(() => input() + 1);
    const output = compute(() => middle() * 2);
    const first: number[] = [];
    const second: number[] = [];
    const sub = effect(output, (value) => first.push(value), { sync });
    runEffects();
    expect(getAtomNode(output).revision).toBeUndefined();
    input.set(1);
    runEffects();
    const sibling = syncEffect(middle, (value) => {
      expect(output()).toBe(value * 2);
      second.push(value);
    });
    batch(() => {
      input.set(2);
      input.set(3);
    });
    runEffects();
    sibling.destroy();
    input.set(4);
    runEffects();
    sub.destroy();
    expect(first).toEqual([2, 4, 8, 10]);
    expect(second).toEqual([2, 4]);
    for (const node of [input, middle, output]) expectObservers(node);
  });

  it('preserves order when a callback removes the next observer', () => {
    const source = atom(0);
    const shared = compute(() => source());
    const order: string[] = [];
    const first = syncEffect(shared, (value) => {
      if (value === 1) second.destroy();
      order.push('first');
    });
    const second = syncEffect(shared, () => order.push('second'));
    const third = syncEffect(shared, () => order.push('third'));
    order.length = 0;
    source.set(1);
    source.set(2);
    expect(order).toEqual(['first', 'third', 'first', 'third']);
    first.destroy();
    third.destroy();
    expectObservers(source);
    expectObservers(shared);
  });

  it('revalidates through equal intermediate values after mutation', () => {
    const source = atom({ value: 1 });
    const object = compute(() => source());
    const value = compute(() => object().value);
    const reader = syncEffect(object, () => {});
    const history: number[] = [];
    syncEffect(value, (v) => history.push(v)).destroy();
    source.mutate((obj) => obj.value++);
    syncEffect(value, (v) => history.push(v)).destroy();
    expect(history).toEqual([1, 2]);
    reader.destroy();
    expectObservers(source);
  });

  it('keeps a handled error cached until the source changes', () => {
    const source = createAtomSubject(0);
    source.error(new Error('offline'));
    const view = compute(() => {
      try {
        return { result: source() };
      } catch {
        return { result: null };
      }
    });
    const snapshot = view();
    atom(1).set(2);
    expect(view()).toBe(snapshot);
    source.next(42);
    expect(view()).toEqual({ result: 42 });
  });

  it('detaches old branches without losing the current reader', () => {
    const left = atom(1);
    const right = atom(2);
    const flag = atom(true);
    const selected = compute(() => (flag() ? left() : right()));
    const log: number[] = [];
    const sub = syncEffect(selected, (v) => log.push(v));
    flag.set(false);
    left.destroy();
    right.set(3);
    sub.destroy();
    expect(log).toEqual([1, 2, 3]);
    for (const input of [left, right, flag]) expectObservers(input);
  });

  it('removes inactive branches when the reader leaves', () => {
    const left = atom(1);
    const right = atom(2);
    const flag = atom(true);
    const selected = compute(() => (flag() ? left() : right()));
    syncEffect(selected, () => {}).destroy();
    flag.set(false);
    const sub = syncEffect(selected, () => {});
    expectObservers(left);
    flag.set(true);
    sub.destroy();
    for (const input of [left, right, flag]) expectObservers(input);
    expect(selected()).toBe(1);
  });

  it('ignores cold read order across reattachment', () => {
    const source = atom(0);
    const x = compute(() => source() + 1);
    const y = compute(() => source() + 2);
    x();
    y();
    const log: number[] = [];
    const second = syncEffect(y, (v) => log.push(v));
    const first = syncEffect(x, (v) => log.push(v));
    log.length = 0;
    source.set(1);
    first.destroy();
    const again = syncEffect(x, (v) => {
      if (v === 3) log.push(v);
    });
    source.set(2);
    expect(log).toEqual([3, 2, 4, 3]);
    again.destroy();
    second.destroy();
  });

  it('keeps reentrant writes in the original notification order', () => {
    const source = atom(0);
    const value = compute(() => source());
    const log: string[] = [];
    const first = syncEffect(value, (v) => {
      log.push('a' + v);
      if (v && v < 4) source.set(v + 1);
    });
    const second = syncEffect(value, (v) => log.push('b' + v));
    source.set(1);
    expect(log).toEqual(['a0', 'b0', 'a1', 'a2', 'a3', 'a4', 'b4']);
    first.destroy();
    second.destroy();
  });

  it('resets detached caches after destruction, even through a refreshed child', () => {
    for (const mode of ['outer', 'inner', 'active', 'pending']) {
      const source: SourceAtom<number> = atom(1, {
        onDestroy: () => source.set(3),
      });
      const equal = () => true;
      const child = compute(() => source(), { equal });
      const parent = compute(() => child(), { equal });
      expect(parent()).toBe(1);
      const sub = mode === 'active' ? syncEffect(child, () => {}) : undefined;
      if (mode === 'pending') source.set(2);
      source.destroy();
      if (mode === 'inner') expect(child()).toBe(3);
      expect(parent()).toBe(mode === 'pending' ? 1 : 3);
      sub?.destroy();
    }
  });

  it('delivers a queued final value once, respecting equality', () => {
    for (const final of [2, 3]) {
      const source = atom(1);
      const log: number[] = [];
      const sub = syncEffect(
        compute(() => source() % 2),
        (v) => log.push(v),
      );
      batch(() => {
        source.set(final);
        source.destroy();
      });
      expect(log).toEqual(final === 3 ? [1] : [1, 0]);
      sub.destroy();
    }
  });

  it('allows the first observer to destroy a source during notification', () => {
    const source = atom(0);
    const log: number[] = [];
    syncEffect(source, (v) => {
      if (v) source.destroy();
    });
    const sub = syncEffect(source, (v) => log.push(v));
    source.set(1);
    expect(log).toEqual([0, 1]);
    sub.destroy();
  });

  it.each([
    'effect',
    'atom',
    'both',
  ])('completes source teardown when onDestroy throws in %s', (failure) => {
    const log: Array<string | number> = [];
    const a: SourceAtom<number> = atom(1, {
      onDestroy: () => {
        log.push('atom');
        a.set(3);
        if (failure !== 'effect') throw new Error('atom error');
      },
    });
    const b = atom(1);
    const first = compute(a);
    const sum = compute(() => a() + b());
    syncEffect(first, () => {}, {
      onDestroy: () => {
        log.push('first');
        if (failure !== 'atom') throw new Error('effect error');
      },
    });
    syncEffect(sum, (value) => log.push(value), {
      onDestroy: () => log.push('sibling'),
    });

    expect(() => a.destroy()).toThrow(
      failure === 'atom' ? 'atom error' : 'effect error',
    );
    a.destroy();
    a.set(4);
    b.set(5);
    expect(a()).toBe(3);
    expect(log).toEqual([2, 'first', 'sibling', 'atom']);
    for (const input of [a, b, first, sum]) expectObservers(input);
  });

  it('can resubscribe during cascading teardown', () => {
    const a = atom(1);
    const b = atom(2);
    const c = compute(() => a() + b());
    const log: number[] = [];
    const scope = createScope();
    syncEffect(c, () => {}, {
      onDestroy: () => {
        scope.syncEffect(c, (v) => log.push(v));
        scope.syncEffect(c, (v) => log.push(v));
        second.destroy();
      },
    });
    const second = syncEffect(c, () => {});
    a.destroy();
    b.set(3);
    expect(log).toEqual([3, 3, 4, 4]);
    scope.destroy();
    expectObservers(b);
  });

  it('reports an error from a callback that unsubscribes itself', () => {
    const source = atom(0);
    const errors: unknown[] = [];
    const failure = new Error('expected');
    const sub = syncEffect(
      source,
      (v) => {
        if (v) {
          sub.destroy();
          throw failure;
        }
      },
      { onError: (error) => errors.push(error) },
    );
    source.set(1);
    expect(errors).toEqual([failure]);
    expectObservers(source);
  });

  it('attaches and releases a deep, already cached chain', () => {
    const source = atom(0);
    let current: Atom<number> = source;
    for (let i = 0; i < 10_000; i++) {
      const previous = current;
      current = compute(() => previous() + 1);
      current();
    }
    atom(0).set(1);
    expect(current()).toBe(10_000);
    const sub = syncEffect(current, () => {});
    expectObservers(source, 1);
    sub.destroy();
    expectObservers(source);
  });

  it('keeps at most the previous branch during repeated replacements', () => {
    const items = Array.from({ length: 1000 }, (_, i) => atom(i));
    const active = atom(items[0]);
    const selected = compute(() => active()());
    const sub = syncEffect(selected, () => {});
    for (const item of items) active.set(item);
    const linked = () =>
      items.filter((item) => getAtomNode(item).observerRefs?.live);
    expect(linked()).toEqual(items.slice(-2));
    const node = getAtomNode(selected);
    if (!('dependencies' in node)) throw new Error('Expected a computation');
    expect(node.dependencies).toHaveLength(3);
    expect(node.dependencies[2].source).toBe(getAtomNode(items[998]));
    expect(selected()).toBe(999);
    sub.destroy();
    expect(linked()).toHaveLength(0);
    expectObservers(active);
    expectObservers(selected);
    expect(node.dependencies).toHaveLength(2);
    expect(node.dependencies[0].source).toBe(getAtomNode(active));
    expect(node.dependencies[1].source).toBe(getAtomNode(items[999]));
  });

  it('keeps branch positions after an early read in a batch', () => {
    const a = atom(0);
    const x = compute(() => a() + 1);
    const y = compute(() => a() + 2);
    const log: number[] = [];
    const first = syncEffect(x, (v) => log.push(v));
    const second = syncEffect(y, (v) => log.push(v));
    batch(() => {
      a.set(1);
      y();
    });
    log.length = 0;
    a.set(2);
    expect(log).toEqual([3, 4]);
    first.destroy();
    second.destroy();
  });

  it('keeps attachment order when a deferred sibling skips a write', () => {
    const source = atom(0);
    const first = compute(source);
    const deferred = compute(source);
    const cold = compute(source);
    const log: string[] = [];
    const scope = createScope();
    scope.syncEffect(first, (value) => log.push('first' + value));
    scope.effect(deferred, () => {});
    runEffects();

    // Only the synchronous sibling runs before the second write.
    batch(() => {
      source.set(1);
      cold();
    });
    source.set(2);
    runEffects();

    // Reading cold before subscribing cannot move the existing siblings.
    scope.syncEffect(deferred, (value) => log.push('deferred' + value));
    cold();
    scope.syncEffect(source, () => {});
    scope.syncEffect(cold, () => {});
    log.length = 0;
    source.set(3);
    runEffects();
    expect(log).toEqual(['first3', 'deferred3']);
    scope.destroy();
    expectObservers(source);
  });

  it.each([
    false,
    true,
  ])('queues a returning branch behind an active sibling (changed = %s)', (changed) => {
    const source = atom(1);
    const gate = atom(true);
    const shared = compute(source);
    const selected = compute(() => (gate() ? shared() : 0));
    const sibling = compute(shared);
    const log: string[] = [];
    const scope = createScope();
    scope.syncEffect(selected, (v) => log.push('selected' + v));
    scope.syncEffect(sibling, (v) => log.push('sibling' + v));

    gate.set(false);
    expectObservers(shared, 1);
    log.length = 0;
    if (changed) source.set(2);
    gate.set(true);
    expect(log).toEqual(changed ? ['sibling2', 'selected2'] : ['selected1']);
    log.length = 0;
    source.set(3);
    expect(log).toEqual(['sibling3', 'selected3']);
    scope.destroy();
    for (const input of [gate, source, shared]) expectObservers(input);
  });

  it.each([
    { sync: true, earlier: 0 },
    { sync: false, earlier: 0 },
    { sync: true, earlier: 1 },
    { sync: false, earlier: 1 },
  ])('only attached inputs queue a reader in a nested batch (input = $earlier, sync = $sync)', ({
    sync,
    earlier,
  }) => {
    const index = atom(0);
    const inputs = [atom(1), atom(1), atom(1)];
    const selected = compute(() => inputs[index()]());
    const log: string[] = [];
    const reader = effect(selected, (v) => log.push('selected' + v), { sync });
    const direct = effect(
      inputs[2],
      (v) => {
        log.push('direct' + v);
        if (v === 2) reader.destroy();
      },
      { sync },
    );
    runEffects();
    index.set(1);
    runEffects();
    index.set(2);
    runEffects();
    // The immediately preceding atom can still invalidate selected once.
    expectObservers(inputs[0]);
    expectObservers(inputs[1], 1);
    log.length = 0;

    batch(() => {
      inputs[earlier].set(2);
      batch(() => inputs[2].set(2));
      expect(log).toEqual([]);
    });
    runEffects();
    expect(log).toEqual(earlier === 1 ? ['selected2', 'direct2'] : ['direct2']);
    direct.destroy();
    expect(selected()).toBe(2);
    for (const input of [index, selected, ...inputs]) expectObservers(input);
  });

  it('delivers a pending initial call before later writes when a batch throws', () => {
    const index = atom(0);
    const inputs = [atom(1), atom(1), atom(1)];
    const selected = compute(() => inputs[index()]());
    const log: string[] = [];
    const scope = createScope();
    scope.syncEffect(selected, (v) => log.push('selected' + v));
    scope.syncEffect(inputs[2], (v) => log.push('direct' + v));
    index.set(1);
    index.set(2);
    log.length = 0;

    expect(() =>
      batch(() => {
        inputs[0].set(2);
        scope.syncEffect(inputs[0], (v) => log.push('new' + v));
        inputs[2].set(2);
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(log).toEqual(['new2', 'direct2', 'selected2']);
    scope.destroy();
    for (const input of [selected, index, ...inputs]) expectObservers(input);
  });

  it('ignores released branches outside the batch and after a live write', () => {
    const index = atom(0);
    const inputs = [atom(1), atom(1), atom(1)];
    const selected = compute(() => inputs[index()]());
    const log: string[] = [];
    const scope = createScope();
    scope.syncEffect(selected, (v) => log.push('selected' + v));
    scope.syncEffect(inputs[2], (v) => log.push('direct' + v));
    index.set(1);
    index.set(2);
    log.length = 0;

    batch(() => inputs[0].set(2));
    expect(log).toEqual([]);
    batch(() => inputs[2].set(2));
    expect(log).toEqual(['direct2', 'selected2']);

    index.set(0);
    index.set(1);
    index.set(2);
    log.length = 0;
    batch(() => {
      inputs[2].set(3);
      inputs[0].set(3);
    });
    expect(log).toEqual(['direct3', 'selected3']);
    scope.destroy();
  });

  it.each([
    false,
    true,
  ])('lets an active sibling cancel a switched reader (reader first = %s)', (first) => {
    const a = atom(1);
    const b = atom(1);
    const flag = atom(true);
    const shared = compute(a);
    const x = compute(() => (flag() ? shared() : b()));
    const y = compute(shared);
    const log: string[] = [];
    const subscribeX = () => syncEffect(x, (v) => log.push('x' + v));
    const subscribeY = () =>
      syncEffect(y, (v) => {
        log.push('y' + v);
        if (v === 2) reader.destroy();
      });
    const sibling = first ? undefined : subscribeY();
    const reader = subscribeX();
    const other = sibling ?? subscribeY();
    flag.set(false);
    expectObservers(shared, 1);
    log.length = 0;
    batch(() => {
      a.set(2);
      b.set(2);
    });
    expect(log).toEqual(['y2']);
    expect(x()).toBe(2);
    other.destroy();
    for (const input of [a, b, shared, flag, x, y]) expectObservers(input);
  });

  it('keeps direct siblings in subscription order after a branch detaches', () => {
    const source = atom(1);
    const flag = atom(true);
    const shared = compute(source);
    const selected = compute(() => (flag() ? shared() : 0));
    const scope = createScope();
    const log: string[] = [];
    scope.syncEffect(source, () => log.push('first'));
    scope.syncEffect(selected, () => {});
    scope.syncEffect(shared, () => {});
    scope.syncEffect(source, () => log.push('second'));
    flag.set(false);
    log.length = 0;
    batch(() => source.set(2));
    expect(log).toEqual(['first', 'second']);
    scope.destroy();
    for (const input of [source, shared, selected, flag])
      expectObservers(input);
  });

  it('reattaches several inputs after their existing readers', () => {
    const a = atom(1);
    const b = atom(1);
    const left = compute(a);
    const right = compute(b);
    const flag = atom(true);
    const alternate = atom(0);
    const value = compute(() => (flag() ? left() + right() : alternate()));
    const sibling = compute(left);
    const log: string[] = [];
    const scope = createScope();
    scope.syncEffect(right, () => {});
    scope.syncEffect(value, (v) => log.push('value' + v));
    scope.syncEffect(sibling, (v) => log.push('sibling' + v));
    scope.syncEffect(alternate, (v) => log.push('direct' + v));
    flag.set(false);
    expectObservers(left, 1);
    expectObservers(right, 1);
    log.length = 0;
    batch(() => {
      b.set(2);
      alternate.set(3);
    });
    expect(log).toEqual(['direct3', 'value3']);

    flag.set(true);
    expectObservers(left, 2);
    expectObservers(right, 2);
    log.length = 0;
    a.set(2);
    expect(log).toEqual(['sibling2', 'value4']);
    scope.destroy();
    for (const input of [a, b, left, right, flag, alternate, value, sibling]) {
      expectObservers(input);
    }
  });

  it('releases a reversed dependency after a branch switch', () => {
    const reverse = atom(false);
    const source = atom(1);
    const left: Atom<number> = compute(() => (reverse() ? right() : source()));
    const right: Atom<number> = compute(() => (reverse() ? source() : left()));
    const scope = createScope();
    scope.syncEffect(right, () => {});
    scope.syncEffect(left, () => {});
    reverse.set(true);
    expectObservers(left, 1);
    source.set(2);
    expect(left()).toBe(2);
    scope.destroy();
    for (const input of [reverse, source, left, right]) expectObservers(input);
  });

  it('marks a derived effect before a direct reader writes and subscribes again', () => {
    const source = atom(0);
    const doubled = compute(() => 2 * source());
    const log: string[] = [];
    const scope = createScope();
    scope.syncEffect(doubled, (v) => log.push('derived' + v));
    scope.syncEffect(source, (v) => {
      log.push('direct' + v);
      if (v === 1) {
        source.set(2);
        scope.syncEffect(source, (n) => log.push('new' + n));
      }
    });
    log.length = 0;

    source.set(1);
    expect(log).toEqual(['direct1', 'direct2', 'new2', 'derived4']);
    scope.destroy();
    expectObservers(source);
    expectObservers(doubled);
  });

  it.each([
    true,
    false,
  ])('allows a direct reader to cancel a pending derived effect (sync = %s)', (sync) => {
    const source = atom(0);
    const derived = compute(source);
    const log: number[] = [];
    const direct = syncEffect(source, (v) => {
      if (v === 2) reader.destroy();
    });
    const reader = effect(derived, (v) => log.push(v), { sync });
    runEffects();
    batch(() => {
      source.set(1);
      source.set(2);
      expect(log).toEqual([0]);
    });
    runEffects();
    expect(log).toEqual([0]);
    expectObservers(derived);
    expectObservers(source, 1);
    direct.destroy();
    expectObservers(source);
  });

  it('reuses the previous input when a selector switches back during a batch', () => {
    const flag = atom(true);
    const left = atom(1);
    const right = atom(2);
    const selected = compute(() => (flag() ? left() : right()));
    const log: number[] = [];
    const sub = syncEffect(selected, (v) => log.push(v));
    flag.set(false);
    right.set(3);
    batch(() => {
      flag.set(true);
      expect(selected()).toBe(1);
      left.set(4);
      right.set(5);
    });
    expect(log).toEqual([1, 2, 3, 4]);
    expectObservers(left, 1);
    expectObservers(right);
    sub.destroy();
    for (const input of [flag, left, right, selected]) expectObservers(input);
  });

  it('delivers diamond branches in attachment order before their join', () => {
    const a = atom(0);
    const x = compute(() => a() + 1);
    const y = compute(() => a() + 2);
    const z = compute(() => x() + y());
    const log: number[] = [];
    const scope = createScope();
    for (const input of [z, x, y]) scope.syncEffect(input, (v) => log.push(v));
    log.length = 0;
    a.set(1);
    // Activating z connects y before x as the runtime walks its inputs.
    expect(log).toEqual([3, 2, 5]);
    scope.destroy();
  });

  it('appends a new branch behind siblings awaiting delivery', () => {
    const a = atom(0);
    const x = compute(() => a() + 1);
    const y = compute(() => a() + 2);
    const log: string[] = [];
    const scope = createScope();
    scope.syncEffect(a, (v) => {
      if (v === 1) scope.syncEffect(y, (value) => log.push('y' + value));
    });
    scope.syncEffect(x, (value) => log.push('x' + value));
    a.set(1);
    a.set(2);
    expect(log).toEqual(['x1', 'y3', 'x2', 'x3', 'y4']);
    scope.destroy();
    expectObservers(a);
  });

  it('preserves membership at the start of a cascading teardown', () => {
    const a = atom(0);
    const b = atom(1);
    const sum = compute(() => a() + b());
    const log: Array<number | string> = [];
    syncEffect(a, () => {}, { onDestroy: () => b.set(5) });
    syncEffect(sum, (v) => log.push(v), {
      onDestroy: () => log.push('destroy'),
    });
    a.destroy();
    b.set(6);
    expect(log).toEqual([1, 5, 'destroy']);
    expectObservers(b);
  });

  it('stops chain activation at a shared branch and resumes both inputs', () => {
    const left = atom(1);
    const right = atom(2);
    const fork = compute(() => left() + right());
    let tip = fork;
    for (let i = 0; i < 32; ++i) {
      const prev = tip;
      tip = compute(() => prev() + 1);
    }
    expect(tip()).toBe(35);
    const seen: number[] = [];
    const first = syncEffect(tip, (value) => seen.push(value));
    const peer = syncEffect(fork, () => {});
    first.destroy();
    expectObservers(fork, 1);
    left.set(5);
    const again = syncEffect(tip, (value) => seen.push(value));
    expectObservers(fork, 2);
    expectObservers(left, 1);
    expectObservers(right, 1);
    right.set(4);
    peer.destroy();
    left.set(0);
    expect(seen).toEqual([35, 39, 41, 36]);
    again.destroy();
    for (const source of [left, right, fork, tip]) expectObservers(source);
  });

  it('clears the empty observer list before a throwing atom cleanup', () => {
    const failure = new Error('failed cleanup');
    let calls = 0;
    const source = atom(1, {
      onDestroy() {
        ++calls;
        expect(getAtomNode(source).observerRefs).toBeUndefined();
        throw failure;
      },
    });
    syncEffect(source, () => {}).destroy();
    expect(getAtomNode(source).observerRefs?.live).toBe(0);
    expect(() => source.destroy()).toThrow(failure);
    source.destroy();
    expect(calls).toBe(1);
    expectObservers(source);
  });

  it.each([
    true,
    false,
  ])('skips only the first value per waiting effect (sync = %s)', (sync) => {
    const source = atom(1);
    const log: number[] = [];
    const receive = (value: number) => log.push(value);
    const next = () => effect(source, receive, { sync, waitChanges: true });
    const first = next();
    runEffects();
    source.set(2);
    runEffects();
    const second = next();
    const eager = effect(source, receive, { sync });
    runEffects();
    expect(log).toEqual([2, 2]);
    first.destroy();
    batch(() => {
      source.set(3);
      source.set(4);
    });
    runEffects();
    expect(log).toEqual([2, 2, 4, 4]);
    eager.destroy();
    second.destroy();
    expectObservers(source);
  });

  it.each([
    true,
    false,
  ])('keeps indexed computed reads in branch order (sync = %s)', (sync) => {
    const values = Array.from({ length: 35 }, (_, i) => atom(i + 1));
    const inputs = values.map((source) => compute(() => source()));
    const order = atom(inputs.slice(0, 33));
    const total = compute(() => {
      const row = order();
      let sum = 0;
      for (let i = 0; i < row.length; ++i) {
        sum += (i + 1) * row[i]();
        if (i >= 7) sum += row[4]();
      }
      return sum;
    });
    const seen: number[] = [];
    const before = syncEffect(inputs[4], () => {});
    const watch = () => effect(total, (value) => seen.push(value), { sync });
    const first = watch();
    runEffects();
    const after = syncEffect(inputs[4], () => {});
    const expected = () => {
      const row = order();
      return (
        row.reduce((sum, input, i) => sum + (i + 1) * input(), 0) +
        Math.max(0, row.length - 7) * row[4]()
      );
    };
    const results = [expected()];
    const reversed = order().slice().reverse();
    reversed.splice(7, 1, inputs[34]);
    order.set(reversed);
    runEffects();
    results.push(expected());
    const node = getAtomNode(total);
    if (!('dependencies' in node)) throw new Error('Expected a computation');
    expect(node.reads).toBe(34);
    for (const [i, input] of reversed.entries()) {
      const edge = node.dependencies[i + 1];
      expect(edge.source).toBe(getAtomNode(input));
      expect(edge.slot).toBe(i + 1);
      expect(node.bySource?.get(edge.source)).toBe(edge);
    }
    expectObservers(inputs[25]);
    expectObservers(inputs[4], 3);
    values[25].set(-1);
    runEffects();
    values[28].set(100);
    runEffects();
    results.push(expected());
    first.destroy();
    before.destroy();
    order.set(inputs.slice(0, 9));
    const next = watch();
    runEffects();
    results.push(expected());
    expect(seen).toEqual(results);
    after.destroy();
    next.destroy();
    for (const input of [...inputs, ...values]) expectObservers(input);
  });

  it('retries a failing computed input beyond the indexed prefix without a write', () => {
    const inputs = Array.from({ length: 20 }, (_, i) => compute(() => i));
    const failure = new Error('first read');
    let attempts = 0;
    const last = compute(() => {
      if (!attempts++) throw failure;
      return 5;
    });
    const value = compute(() => {
      const sum = inputs.reduce((total, input) => total + input(), 0);
      return sum + last() + inputs[4]();
    });
    expect(value).toThrow(failure);
    expect(value()).toBe(199);
    expect(attempts).toBe(2);
    const handle = syncEffect(value, () => {});
    expectObservers(last, 1);
    handle.destroy();
    expectObservers(last);
  });

  it('reuses indexed inputs only after reading them in the current branch', () => {
    const rows = Array.from({ length: 33 }, (_, i) => atom(i + 1));
    const order = atom(rows);
    const total = compute(() => {
      const inputs = order();
      let result = 0;
      for (const source of inputs) {
        result += source() + inputs[0]() + inputs[1]();
      }
      return result;
    });
    const values: number[] = [];
    const watch = () => syncEffect(total, (value) => values.push(value));
    const sub = watch();

    // A previous prefix can be displaced into the unread suffix.
    const reversed = rows.slice().reverse();
    order.set(reversed);
    const node = getAtomNode(total);
    if (!('dependencies' in node)) throw new Error('Expected a computation');
    expect(node.bySource?.size).toBe(34);
    for (const [i, input] of [order, ...reversed].entries()) {
      const ref = node.dependencies[i];
      expect(ref.slot).toBe(i);
      expect(ref.source).toBe(getAtomNode<unknown>(input));
      expect(node.bySource?.get(ref.source)).toBe(ref);
      expectObservers(input, 1);
    }

    rows[0].set(2);
    order.set(rows.slice(0, 2));
    // A retired atom may keep its slot until the branch changes again.
    // Its write must leave the short result unchanged.
    rows[32].set(34);
    expect(values).toEqual([660, 2706, 2707, 12]);
    sub.destroy();
    order.set(reversed);
    expect(total()).toBe(2741);
    for (const input of [order, ...rows]) expectObservers(input);
    const again = watch();
    rows[31].set(31);
    expect(values.slice(-2)).toEqual([2741, 2707]);
    again.destroy();
    for (const input of [order, ...rows]) expectObservers(input);
  });

  it('tracks repeated reads as one input through narrow and wide branches', () => {
    const values = Array.from({ length: 10 }, (_, i) => atom(i + 1));
    const wide = atom(false);
    const parts = values.map((input) => compute(input));
    const total = compute(() => {
      const count = wide() ? parts.length : 1;
      let result = 0;
      for (let i = 0; i < count; i++) result += parts[i]() + parts[i]();
      return result;
    });
    const log: number[] = [];
    const sub = syncEffect(total, (n) => log.push(n));
    wide.set(true);
    wide.set(false);
    expectObservers(parts[0], 1);
    expectObservers(parts[9]);
    values[9].set(11);
    wide.set(true);
    values[9].set(12);
    expect(log).toEqual([2, 110, 2, 112, 114]);
    sub.destroy();
    for (const input of [...values, ...parts, wide]) expectObservers(input);
  });

  it('sees a later destroyed input even when the first input changed', () => {
    const first = atom(0);
    const last: SourceAtom<number> = atom(1, { onDestroy: () => last.set(2) });
    const view = compute(() => first() + last(), { equal: () => true });
    expect(view()).toBe(1);
    last.destroy();
    first.set(1);
    expect(view()).toBe(3);
  });

  it('invalidates a detached parent across multiple child resets', () => {
    const left: SourceAtom<number> = atom(1, { onDestroy: () => left.set(2) });
    const right: SourceAtom<number> = atom(1, {
      onDestroy: () => right.set(2),
    });
    const sum = compute(() => left() + right());
    const view = compute(() => sum(), { equal: () => true });
    expect(view()).toBe(2);
    left.destroy();
    expect(sum()).toBe(3);
    right.destroy();
    expect(sum()).toBe(4);
    expect(view()).toBe(4);
  });

  it('validates colliding inputs, branch changes and multiple writes', () => {
    const inputs = Array.from({ length: 65 }, (_, i) => atom(i));
    const selected = atom(0);
    let reads = 0;
    const child = compute(() => {
      reads++;
      return inputs[selected()]();
    });
    const view = compute(() => child() * 2);
    expect(view()).toBe(0);
    inputs[32].set(33);
    expect(view()).toBe(0);
    expect(reads).toBe(1);
    inputs[0].set(2);
    inputs[1].set(3);
    expect(view()).toBe(4);
    selected.set(32);
    expect(view()).toBe(66);
    inputs[32].set(34);
    expect(view()).toBe(68);
    selected.set(63);
    expect(view()).toBe(126);
    inputs[63].set(100);
    expect(view()).toBe(200);
    for (const input of inputs) expectObservers(input);
  });

  it.each([
    false,
    true,
  ])('ignores an unread previous input during equality (live = %s)', (live) => {
    const source = atom(1);
    let calls = 0;
    let comparisons = 0;
    let seen: number | undefined;
    const value: Atom<number> = compute(
      () => {
        calls++;
        return runAsUntracked(source) === 1 ? source() : 2;
      },
      {
        equal(previous, next) {
          if (++comparisons === 1) seen = runAsUntracked(value);
          return Object.is(previous, next);
        },
      },
    );
    const subscription = live ? syncEffect(value, () => {}) : undefined;
    try {
      expect(value()).toBe(1);
      source.set(2);
      expect(value()).toBe(2);
      expect(seen).toBe(1);
      expect(calls).toBe(2);
      expect(comparisons).toBe(1);
    } finally {
      subscription?.destroy();
    }
    expectObservers(source);
  });

  it('checks the revision read by a detached atom consumer after a sibling refresh', () => {
    const source = atom(1);
    const unrelated = atom(0);
    const sibling = compute(() => source());
    let calls = 0;
    const lazy = compute(() => {
      calls++;
      return source();
    });
    expect(lazy()).toBe(1);
    const active = syncEffect(sibling, () => {});
    source.set(2);
    expect(sibling()).toBe(2);
    expect(lazy()).toBe(2);
    active.destroy();
    for (let i = 1; i <= 33; i++) unrelated.set(i);
    expect(lazy()).toBe(2);
    expect(calls).toBe(2);
    source.set(3);
    expect(lazy()).toBe(3);
    expectObservers(source);
  });

  it('preserves the validation interval after rejecting an untracked write', () => {
    const source = atom(1);
    const unrelated = atom(0);
    const epoch = RUNTIME.epoch;
    const version = getAtomNode(source).version;
    let calls = 0;
    const lazy = compute(() => {
      calls++;
      const value = source();
      if (value === 1) {
        expect(() => runAsUntracked(() => source.set(2))).toThrow(
          AtomUpdateError,
        );
      }
      return value;
    });
    expect(lazy()).toBe(1);
    expect(source()).toBe(1);
    expect(getAtomNode(source).version).toBe(version);
    expect(RUNTIME.epoch).toBe(epoch);
    unrelated.set(1);
    expect(lazy()).toBe(1);
    expect(calls).toBe(1);
    source.set(3);
    expect(lazy()).toBe(3);
    expect(calls).toBe(2);
  });

  it('checks later inputs when the first atom is unchanged or another input resets', () => {
    const first = atom(1);
    const last: SourceAtom<number> = atom(2, { onDestroy: () => last.set(5) });
    const sum = compute(() => first() + last());
    const sticky = compute(() => first() + last(), { equal: () => true });
    expect(sum()).toBe(3);
    expect(sticky()).toBe(3);
    last.set(3);
    expect(sum()).toBe(4);
    expect(sticky()).toBe(3);
    first.set(2);
    last.destroy();
    expect(sum()).toBe(7);
    expect(sticky()).toBe(7);
    expectObservers(first);
    expectObservers(last);
  });

  it('clears the cached result of a single atom consumer on reset', () => {
    const source: SourceAtom<number> = atom(1, {
      onDestroy: () => source.set(3),
    });
    const lazy = compute(() => source(), { equal: () => true });
    expect(lazy()).toBe(1);
    source.set(2);
    expect(lazy()).toBe(1);
    source.destroy();
    expect(lazy()).toBe(3);
    expectObservers(source);
  });

  it.each([
    1, 2, 31, 32, 33, 64,
  ])('validates detached inputs across %i writes', (gap) => {
    // The low eight ID bits coincide. The collision must not run the reader.
    const source = atom(1);
    const noise = atom(0);
    for (let i = 2; i < 256; i++) atom(i);
    const collision = atom(0);
    expect(getAtomNode(collision).inputMask).toBe(
      getAtomNode(source).inputMask,
    );
    let calls = 0;
    const inner = compute(() => {
      calls++;
      return source();
    });
    const outer = compute(() => inner() * 2);
    expect(outer()).toBe(2);
    collision.set(1);
    expect(outer()).toBe(2);
    expect(calls).toBe(1);
    source.set(3);
    for (let i = 1; i < gap; i++) noise.set(i);
    expect(outer()).toBe(6);
    expect(calls).toBe(2);
    expectObservers(source);
    expectObservers(inner);
  });

  it('allows calling an extracted destroy function with any receiver', () => {
    const input = atom(1);
    const output = compute(() => input() * 2);
    const log: number[] = [];
    const { destroy } = syncEffect(output, (v) => log.push(v), {
      onDestroy: () => log.push(-1),
    });
    destroy.call({});
    destroy();
    input.set(2);
    expect(log).toEqual([2, -1]);
    expectObservers(input);
    expectObservers(output);
  });

  it('does not skip a dependency that recovered from an error', () => {
    let failed = true;
    const child = compute(() => {
      if (failed) throw new Error('offline');
      return 42;
    });
    const view = compute(() => {
      try {
        return child();
      } catch {
        return 0;
      }
    });
    expect(view()).toBe(0);
    failed = false;
    expect(child()).toBe(42);
    atom(0).set(1);
    expect(view()).toBe(42);
  });

  it.each([
    5, 16, 17, 32, 33,
  ])('maintains indexed links after reverse attachment in lists of %i', (size) => {
    const input = atom(0);
    const outputs = Array.from({ length: size }, (_, i) =>
      compute(() => input() + i),
    );
    for (const output of outputs) output();
    const seen: number[] = [];
    const handles = outputs
      .slice()
      .reverse()
      .map((output) => syncEffect(output, (v) => seen.push(v)));
    handles[1].destroy();
    seen.length = 0;
    input.set(1);
    expect(seen).toEqual(
      outputs.map((_, i) => size - i).filter((v) => v !== size - 1),
    );
    expectObservers(input, size - 1, size > 16 ? size : size - 1);
    for (const handle of handles) handle.destroy();
    expectObservers(input);
  });

  it.each([
    true,
    false,
  ])('invalidates both sides of successive joins before delivery (sync = %s)', (sync) => {
    const root = atom(1);
    const a = compute(() => root() * 2);
    const b = compute(() => root() + 1);
    const sum = compute(() => b() + a());
    const left = compute(() => sum() * 2);
    const right = compute(() => sum() - 1);
    const result = compute(() => left() + right());
    const values: number[] = [];
    const sub = effect(result, (v) => values.push(v), { sync });
    runEffects();
    root.set(2);
    runEffects();
    batch(() => {
      root.set(3);
      expect(a()).toBe(6);
      root.set(4);
    });
    runEffects();
    expect(values).toEqual([11, 20, 38]);
    sub.destroy();
    for (const node of [root, a, b, sum, left, right, result]) {
      expectObservers(node);
    }
    root.set(5);
    expect(result()).toBe(47);
    expectObservers(root);
  });

  it.each([
    true,
    false,
  ])('skips a cancelled sibling in a sparse queue (sync = %s)', (sync) => {
    const input = atom(0);
    const shared = compute(input);
    const child = compute(shared);
    const seen: number[] = [];
    const ids = Array.from({ length: 24 }, (_, i) => i);
    const last = effect(child, () => seen.push(-1), { sync });
    const readers = ids.map((id) =>
      effect(
        shared,
        (v) => {
          if (id === 0 && v === 1) readers[18].destroy();
          seen.push(id);
        },
        { sync },
      ),
    );
    runEffects();
    readers[5].destroy();
    const expected = [...ids.filter((id) => id !== 5 && id !== 18), -1];
    for (const value of [1, 2]) {
      seen.length = 0;
      input.set(value);
      runEffects();
      expect(seen).toEqual(expected);
    }
    last.destroy();
    for (const reader of readers) reader.destroy();
    for (const node of [input, shared, child]) expectObservers(node);
  });

  it('keeps a separate branch reader in breadth-first order across nested writes', () => {
    const source = atom(0);
    const left = compute(() => source() * 2);
    const right = compute(() => source() + 1);
    const sum = compute(() => left() + right());
    const seen: string[] = [];
    const sub = syncEffect(sum, (value) => seen.push('sum=' + value));
    source.set(1);
    const side = syncEffect(right, (value) => {
      seen.push('right=' + value);
      if (value === 3) source.set(3);
    });
    source.set(2);
    side.destroy();
    source.set(4);
    sub.destroy();
    expect(seen).toEqual([
      'sum=1',
      'sum=4',
      'right=2',
      'right=3',
      'right=4',
      'sum=10',
      'sum=13',
    ]);
    for (const node of [source, left, right, sum]) expectObservers(node);
  });

  it('switches between a joined and a single input without keeping obsolete edges', () => {
    const source = atom(1);
    const active = atom(true);
    const a = compute(() => source() + 1);
    const b = compute(() => source() * 10);
    const sum = compute(() => (active() ? a() + b() : b()));
    const seen: number[] = [];
    const sub = syncEffect(sum, (value) => seen.push(value));
    source.set(2);
    active.set(false);
    expectObservers(a);
    source.set(3);
    active.set(true);
    source.set(4);
    sub.destroy();
    expect(seen).toEqual([12, 23, 20, 30, 34, 45]);
    for (const node of [source, active, a, b, sum]) expectObservers(node);
  });

  it('invalidates a detached parent through the previous active branch', () => {
    const flag = atom(true);
    const a = atom(1);
    const b = atom(2);
    const child = compute(() => ({ value: flag() ? a() : b() }));
    const parent = compute(() => child());
    const reader = syncEffect(child, () => {});
    flag.set(false);
    const old = parent();
    a.set(3);
    expect(child()).not.toBe(old);
    expect(parent()).toBe(child());
    const observed: unknown[] = [];
    const sub = syncEffect(parent, (value) => observed.push(value));
    expect(observed[0]).toBe(child());
    sub.destroy();
    reader.destroy();
    for (const input of [flag, a, b, child]) expectObservers(input);
  });

  it.each([
    false,
    true,
  ])('resets a different destroyed input while a delivery is pending (nested = %s)', (nested) => {
    const a = atom(1);
    const b = atom(2);
    const input = nested ? compute(() => b()) : b;
    const c = compute(() => a() + input(), { equal: () => true });
    const log: number[] = [];
    const sub = syncEffect(c, (value) => log.push(value));
    batch(() => {
      a.set(2);
      b.destroy();
    });
    expect(log).toEqual([3, 4]);
    expect(c()).toBe(4);
    sub.destroy();
    expectObservers(a);
  });

  it.each([
    false,
    true,
  ])('does not reset an earlier child revision (early read = %s)', (early) => {
    const a = atom(1);
    const b = atom(2);
    const child = compute(() => a() + b());
    const parent = compute(() => child(), { equal: () => true });
    expect(parent()).toBe(3);
    a.set(2);
    expect(child()).toBe(4);
    b.destroy();
    if (early) expect(child()).toBe(4);
    expect(parent()).toBe(3);
  });

  it('keeps the reset marker across an intervening normal recomputation', () => {
    const a = atom(1);
    const b = atom(2);
    const c = atom(3);
    const child = compute(() => a() + b() + c());
    const parent = compute(() => child(), { equal: () => true });
    expect(parent()).toBe(6);
    a.destroy();
    expect(child()).toBe(6);
    b.set(5);
    expect(child()).toBe(9);
    c.destroy();
    expect(child()).toBe(9);
    expect(parent()).toBe(9);
  });

  it.each([
    false,
    true,
  ])('preserves a handled error across an unrelated write (read first = %s)', (readFirst) => {
    const child = createAtomSubject(1);
    child.error(new Error('offline'));
    const parent = compute(() => {
      try {
        return { value: child() };
      } catch {
        return { value: null };
      }
    });
    const cached = parent();
    if (readFirst) expect(child).toThrow('offline');
    atom(0).set(1);
    if (!readFirst) expect(child).toThrow('offline');
    expect(parent()).toBe(cached);
    child.next(2);
    expect(parent()).toEqual({ value: 2 });
  });

  it('keeps write storage out of the observer graph when an input is replaced', () => {
    const initial = atom({ id: 1 });
    const selected = atom(initial);
    const value = compute(() => selected()().id);
    const sub = syncEffect(value, () => {});
    selected.set(atom({ id: 2 }));
    expect(value()).toBe(2);
    expect(getAtomNode(initial)).not.toHaveProperty('value');
    expect(getAtomNode(initial)).not.toHaveProperty('onDestroy');
    expect(getAtomNode(initial)).not.toHaveProperty('equal');
    sub.destroy();
    expectObservers(initial);
  });

  it.each([
    false,
    true,
  ])('deduplicates reordered and replaced inputs across map thresholds (active = %s)', (active) => {
    const sources = Array.from({ length: 20 }, (_, i) => atom(i));
    const indices = atom([0]);
    const total = compute(() =>
      indices().reduce((sum, i) => sum + sources[i](), 0),
    );
    let latest: number | undefined;
    const handle = active
      ? syncEffect(total, (v) => {
          latest = v;
        })
      : undefined;
    for (const order of [
      [1, 5, 3, 7, 9, 0, 1, 2, 4, 6, 8, 10],
      [10, 2, 8, 3, 5, 2, 7, 6, 1, 0, 4],
      [8, 9, 8, 9],
      [12, 12],
      [1, 9, 12, 17, 3, 11, 4, 6, 8, 19, 2, 5],
    ]) {
      indices.set(order);
      sources[order[0]].update((v) => v + 1);
      const expected = order.reduce((sum, i) => sum + sources[i](), 0);
      if (active) expect(latest).toBe(expected);
      expect(total()).toBe(expected);
      const refs = total[ATOM_SYMBOL].dependencies;
      expect(
        new Set(refs.map((ref: { source: unknown }) => ref.source)).size,
      ).toBe(refs.length);
      for (let i = 0; i < refs.length; i++) expect(refs[i].slot).toBe(i);
    }
    handle?.destroy();
    for (const source of [...sources, indices]) expectObservers(source);
  });

  it.each([
    false,
    true,
  ])('distinguishes a cache reset from the preceding write (observed = %s)', (observed) => {
    for (const readFirst of [false, true]) {
      for (const resetFirst of [false, true]) {
        const a = atom(1);
        const b = atom(2);
        const child = compute(() => b() + a());
        const parent = compute(() => child(), { equal: () => true });
        expect(parent()).toBe(3);
        const sub = observed ? syncEffect(child, () => {}) : undefined;
        batch(() => {
          if (resetFirst) b.destroy();
          a.set(2);
          sub?.destroy();
          if (!resetFirst) b.destroy();
          a.set(3);
        });
        if (readFirst) expect(child()).toBe(5);
        expect(parent()).toBe(resetFirst ? 5 : 3);
        expectObservers(a);
      }
    }
  });

  it('detects a second teardown after detaching during a batch', () => {
    const a = atom(1);
    const b = atom(2);
    const child = compute(() => a() + b(), { equal: () => true });
    const sub = syncEffect(child, () => {});
    batch(() => {
      a.set(2);
      sub.destroy();
      b.destroy();
    });
    expect(child()).toBe(4);
    expectObservers(a);
  });
});
