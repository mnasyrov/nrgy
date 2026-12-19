import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { runEffects } from '../utils/runEffects';
import { atom, compute, effect, getAtomNode, syncEffect } from './reactivity';

describe.each([true, false])('batch order (sync = %s)', (sync) => {
  it.each([
    'cancel',
    'nested',
    'subscribe',
    'intermediate',
  ])('places a returning reader before a deeper sibling with %s', (action) => {
    const a = atom(1);
    const b = atom(1);
    const gate = atom(true);
    const shared = compute(a);
    const selected = compute(() => (gate() ? shared() : b()));
    const x = action === 'intermediate' ? compute(selected) : selected;
    const cancel = action === 'cancel' || action === 'intermediate';
    const y = compute(compute(shared));
    const log: string[] = [];
    const first = effect(x, (v) => log.push('x' + v), { sync });
    const subscriptions = [first];
    subscriptions.push(
      effect(
        y,
        (v) => {
          log.push('y' + v);
          if (v === 2 && cancel) first.destroy();
          if (v === 2 && action === 'nested') b.set(3);
          if (v === 2 && action === 'subscribe')
            subscriptions.push(effect(x, (n) => log.push('new' + n), { sync }));
        },
        { sync },
      ),
    );
    runEffects();
    gate.set(false);
    runEffects();
    log.length = 0;
    batch(() => {
      a.set(2);
      batch(() => b.set(2));
      expect(log).toEqual([]);
    });
    if (!sync) expect(log).toEqual([]);
    runEffects();
    expect(log).toEqual(
      cancel ? ['x2', 'y2'] : ['x2', 'y2', action === 'nested' ? 'x3' : 'new2'],
    );
    for (const sub of subscriptions) sub.destroy();
    for (const input of [a, b, gate, shared, x, y])
      expect(getAtomNode<unknown>(input).observerRefs?.live ?? 0).toBe(0);
  });

  it('keeps an initial delivery ahead of a later first write after a lazy read', () => {
    const a = atom(1);
    const b = atom(1);
    const gate = atom(true);
    const inner = compute(a);
    const previous = compute(inner);
    const selected = compute(() => (gate() ? previous() : b()));
    const log: string[] = [];
    const reader = effect(selected, () => {}, { sync });
    let next: ReturnType<typeof effect>;
    const direct = effect(
      b,
      (v) => {
        log.push('direct' + v);
        if (v === 2) next.destroy();
      },
      { sync },
    );
    runEffects();
    gate.set(false);
    runEffects();
    a.set(2);
    runEffects();
    log.length = 0;
    batch(() => {
      expect(inner()).toBe(2);
      next = effect(b, (v) => log.push('initial' + v), { sync });
      b.set(2);
      expect(log).toEqual([]);
    });
    runEffects();
    expect(log).toEqual(['initial2', 'direct2']);
    reader.destroy();
    direct.destroy();
    expect(getAtomNode(b).observerRefs?.live).toBe(0);
  });

  it('expires a detached branch on the first write to any previous input', () => {
    const a = atom(1);
    const b = atom(1);
    const c = atom(0);
    const gate = atom(true);
    const old = compute(() => a() + c());
    const selected = compute(() => (gate() ? old() : b()));
    const log: string[] = [];
    const first = effect(selected, (v) => log.push('x' + v), { sync });
    const second = effect(b, (v) => log.push('b' + v), { sync });
    runEffects();
    gate.set(false);
    runEffects();
    c.set(1);
    runEffects();
    log.length = 0;
    batch(() => {
      a.set(2);
      b.set(2);
    });
    runEffects();
    expect(log).toEqual(['b2', 'x2']);
    first.destroy();
    second.destroy();
  });

  it.each([
    true,
    false,
  ])('uses the time of the detached write (inside batch = %s)', (inside) => {
    const a = atom(1);
    const b = atom(1);
    const unrelated = atom(0);
    const gate = atom(true);
    const old = compute(a);
    const selected = compute(() => (gate() ? old() : b()));
    const log: string[] = [];
    const first = effect(selected, (v) => log.push('x' + v), { sync });
    const second = effect(
      b,
      (v) => {
        log.push('b' + v);
        if (v === 2) first.destroy();
      },
      { sync },
    );
    runEffects();
    gate.set(false);
    runEffects();
    expect(getAtomNode(a).observerRefs?.live).toBe(0);
    expect(getAtomNode(old).observerRefs?.live).toBe(0);
    if (!inside) a.set(2);
    runEffects();
    log.length = 0;
    batch(() => {
      if (inside) a.set(2);
      else {
        unrelated.set(1);
        expect(old()).toBe(2);
      }
      b.set(2);
    });
    runEffects();
    expect(log).toEqual(inside ? ['x2', 'b2'] : ['b2']);
    second.destroy();
  });
});

describe('batch order across a repeated switch', () => {
  it('ignores a shared change that predates the former reader', () => {
    const gate = atom(0);
    const root = atom(0);
    const x = compute(gate);
    const y = compute(() => (root() % 2 ? x() : root()));
    const z = compute(() => (gate() % 2 ? y() : x()));
    const log: string[] = [];
    const handles = [
      syncEffect(x, (v) => log.push('x' + v)),
      syncEffect(y, (v) => log.push('y' + v)),
      syncEffect(z, (v) => log.push('z' + v)),
    ];
    root.set(1);
    root.set(2);
    gate.set(1);
    gate.set(2);
    log.length = 0;
    batch(() => {
      root.set(4);
      gate.set(4);
    });
    expect(log).toEqual(['y4', 'z4', 'x4']);
    for (const sub of handles) sub.destroy();
  });

  it('preserves the first change across a switch back to a detached input', () => {
    const gate = atom(false);
    const first = atom(1);
    const a = atom(0);
    const b = atom(0);
    const old = compute(() => (first() % 2 ? a() : first()));
    const x = compute(() => (gate() ? a() : old()));
    const y = compute(() => (gate() ? old() : b()));
    const z = compute(y);
    const log: string[] = [];
    const handles = [
      syncEffect(b, (v) => log.push('b' + v)),
      syncEffect(x, (v) => log.push('x' + v)),
      syncEffect(z, (v) => log.push('z' + v)),
    ];
    first.set(2);
    gate.set(true);
    batch(() => {
      a.set(3);
      gate.set(false);
    });
    log.length = 0;
    batch(() => {
      first.set(1);
      b.set(1);
    });
    expect(log).toEqual(['x3', 'b1', 'z1']);
    for (const sub of handles) sub.destroy();
  });

  it('ranks a former route through a live sibling before its later write', () => {
    const root = atom(1);
    const gate = atom(false);
    const toggle = atom(false);
    const old = compute(root);
    const x = compute(() => (gate() ? 0 : old()));
    const left = compute(x);
    const y = compute(() => (toggle() ? root() : 1));
    const right = compute(y);
    const sum = compute(() => (right() === 1 ? y() : right() + x()));
    const log: string[] = [];
    const one = syncEffect(left, (v) => log.push('left' + v));
    root.set(2);
    const two = syncEffect(sum, (v) => log.push('right' + v));
    batch(() => {
      toggle.set(true);
      gate.set(true);
    });
    log.length = 0;
    batch(() => {
      root.set(3);
      gate.set(false);
    });
    expect(log).toEqual(['right6', 'left3']);
    one.destroy();
    two.destroy();
  });

  it.each([
    1, 4, 32,
  ])('preserves the earlier path through %i unchanged levels', (depth) => {
    const oldInput = atom(1);
    const current = atom(1);
    const offset = atom(1);
    const other = atom(1);
    const gate = atom(true);
    const old = compute(oldInput);
    let bridge = compute(() => (gate() ? old() : current()));
    for (let i = 0; i < depth; i++) bridge = compute(bridge);
    const total = compute(() => bridge() + offset());
    const log: number[] = [];
    const first = syncEffect(total, (value) => log.push(value));
    const second = syncEffect(other, (value) => {
      log.push(value);
      if (value === 2) first.destroy();
    });
    gate.set(false);
    log.length = 0;
    batch(() => {
      oldInput.set(2);
      other.set(2);
      offset.set(2);
    });
    expect(log).toEqual([3, 2]);
    first.destroy();
    second.destroy();
    for (const input of [oldInput, current, offset, old, bridge, total])
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
  });

  it('keeps a former path when a temporary subscriber disconnects last', () => {
    const a = atom(1);
    const b = atom(1);
    const other = atom(1);
    const gate = atom(true);
    const old = compute(a);
    const selected = compute(() => (gate() ? old() : b()));
    const log: string[] = [];
    const first = syncEffect(selected, (value) => log.push('x' + value));
    const temporary = syncEffect(old, () => {});
    const second = syncEffect(other, (value) => {
      log.push('m' + value);
      if (value === 2) first.destroy();
    });
    gate.set(false);
    temporary.destroy();
    expect(getAtomNode(a).observerRefs?.live ?? 0).toBe(0);
    log.length = 0;
    batch(() => {
      a.set(2);
      other.set(2);
      b.set(2);
    });
    expect(log).toEqual(['x2', 'm2']);
    first.destroy();
    second.destroy();
    for (const input of [a, b, other, old, selected])
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
  });

  it('ranks two paths from a single write by the shorter former route', () => {
    const input = atom(1);
    const gate = atom(true);
    const old = compute(input);
    const current = compute(compute(compute(input)));
    const sibling = compute(compute(compute(input)));
    const selected = compute(() => (gate() ? old() : current()));
    const log: string[] = [];
    const first = syncEffect(selected, (v) => log.push('x' + v));
    const second = syncEffect(sibling, (v) => {
      log.push('y' + v);
      if (v === 2) first.destroy();
    });
    gate.set(false);
    log.length = 0;
    batch(() => input.set(2));
    expect(log).toEqual(['x2', 'y2']);
    first.destroy();
    second.destroy();
    expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
  });

  it.each([
    false,
    true,
  ])('does not reuse a consumed nested position (batched = %s)', (batched) => {
    const gate = atom(1);
    const current = atom(2);
    const branch = atom(4);
    const inner = compute(gate);
    const middle = compute(
      () => branch() + (branch() % 2 ? inner() : current()),
    );
    const selected = compute(
      () => gate() + (gate() % 2 ? middle() : current()),
    );
    const log: string[] = [];
    const direct = syncEffect(current, (value) => {
      log.push('direct' + value);
      if (value === 83) reader.destroy();
    });
    const reader = syncEffect(selected, (value) => log.push('reader' + value));
    branch.set(7);
    branch.set(18);
    if (batched) batch(() => gate.set(16));
    else gate.set(16);
    log.length = 0;
    batch(() => {
      branch.set(72);
      current.set(83);
    });
    expect(log).toEqual(['direct83']);
    reader.destroy();
    direct.destroy();
    for (const input of [gate, current, branch, inner, middle, selected])
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
  });
});

describe('ordering shared batch paths', () => {
  it.each([
    1, 40, 1200,
  ])('keeps sibling positions and cancellation at depth %s', (depth) => {
    const a = atom(1);
    const b = atom(1);
    const selected = atom(true);
    const old = compute(a);
    let common = compute(() => (selected() ? old() : b()));
    for (let i = 1; i < depth; i++) common = compute(common);
    const x = compute(common);
    const y = compute(common);
    const seen: string[] = [];
    const one = syncEffect(x, (v) => seen.push('x' + v));
    const two = syncEffect(y, (v) => seen.push('y' + v));
    const three = syncEffect(x, (v) => seen.push('z' + v));
    const direct = syncEffect(b, (v) => {
      seen.push('b' + v);
      if (v === 2) two.destroy();
    });
    selected.set(false);
    seen.length = 0;
    batch(() => {
      a.set(2);
      b.set(2);
    });
    expect(seen).toEqual(['x2', 'z2', 'y2', 'b2']);
    seen.length = 0;
    batch(() => {
      a.set(3);
      b.set(3);
    });
    expect(seen).toEqual(['b3', 'x3', 'z3']);
    one.destroy();
    two.destroy();
    three.destroy();
    direct.destroy();
  });
});

describe('ordering across saved paths', () => {
  it.each([128, 129])('preserves the first fork at depth %s', (depth) => {
    const original = atom(1);
    const left = atom(1);
    const right = atom(1);
    const gate = atom(true);
    const marker = atom(1);
    function path(warm: boolean) {
      let current = compute(original);
      if (warm) current();
      for (let i = 1; i < depth; i++) current = compute(current);
      return current;
    }
    // The first edge of A is older. All subsequent edges of B are older,
    // including the edge to its reader. Only the first fork decides.
    const a = path(true);
    const b = path(false);
    const first = compute(() => (gate() ? a() : left()));
    const second = compute(() => (gate() ? b() : right()));
    const log: string[] = [];
    const subs = [
      syncEffect(second, (v) => log.push('b' + v)),
      syncEffect(first, (v) => log.push('a' + v)),
      syncEffect(marker, (v) => log.push('m' + v)),
    ];
    gate.set(false);
    log.length = 0;
    batch(() => {
      original.set(2);
      marker.set(2);
      // The new inputs arrive in reverse order. The earlier write to the
      // old input ranks both readers by the fork at the start of the path.
      right.set(2);
      left.set(2);
      for (const value of [first, second]) {
        const node = getAtomNode(value);
        if ('dependencies' in node) expect(node.batchPosition).toBeUndefined();
      }
    });
    expect(log).toEqual(['a2', 'b2', 'm2']);
    for (const sub of subs) sub.destroy();
  });

  it('clears shared positions before the next write in a batch', () => {
    const gate = atom(true);
    const old = atom(1);
    const current = atom(1);
    const marker = atom(1);
    const former = compute(old);
    const selected = compute(() => (gate() ? former() : current()));
    const left = compute(selected);
    const right = compute(selected);
    const log: string[] = [];
    const subs = [
      syncEffect(left, (v) => log.push('a' + v)),
      syncEffect(right, (v) => log.push('b' + v)),
      syncEffect(marker, (v) => log.push('m' + v)),
    ];
    gate.set(false);
    log.length = 0;
    batch(() => {
      old.set(2);
      marker.set(2);
      current.set(2);
      // The queue still holds the ranked paths, but the graph no longer
      // needs any of the visit frames from this propagation.
      for (const value of [selected, left, right]) {
        const node = getAtomNode(value);
        if ('dependencies' in node) expect(node.batchPosition).toBeUndefined();
      }
      current.set(3);
    });
    expect(log).toEqual(['a3', 'b3', 'm2']);
    for (const sub of subs) sub.destroy();
  });
});

describe.each([
  true,
  false,
])('order after repeated switches (sync = %s)', (sync) => {
  it('uses the oldest changed input before a sibling can cancel delivery', () => {
    const inputs = Array.from({ length: 5 }, () => atom(1));
    const index = atom(0);
    const selected = compute(() => inputs[index()]());
    const log: string[] = [];
    const reader = effect(selected, (value) => log.push('x' + value), { sync });
    const sibling = effect(
      inputs[4],
      (value) => {
        log.push('s' + value);
        if (value > 1) reader.destroy();
      },
      { sync },
    );
    runEffects();
    for (let i = 1; i < inputs.length; i++) {
      index.set(i);
      runEffects();
    }
    log.length = 0;
    batch(() => {
      inputs[0].set(2);
      batch(() => inputs[4].set(2));
      expect(log).toEqual([]);
    });
    if (!sync) expect(log).toEqual([]);
    runEffects();
    expect(log).toEqual(['x2', 's2']);
    expect(getAtomNode(selected).observerRefs?.live).toBe(0);
    sibling.destroy();
    for (const input of inputs)
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
  });

  it.each([
    1, 2, 4,
  ])('reconnects after %s switches without keeping the old subscription', (count) => {
    const inputs = Array.from({ length: count + 1 }, () => atom(1));
    const index = atom(0);
    const chosen = compute(() => inputs[index()]());
    const log: string[] = [];
    const first = effect(chosen, (value) => log.push('old' + value), { sync });
    runEffects();
    for (let i = 1; i <= count; i++) {
      index.set(i);
      runEffects();
    }
    first.destroy();
    for (const input of inputs)
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
    const reader = effect(chosen, (value) => log.push('new' + value), { sync });
    const direct = effect(
      inputs[count],
      (value) => {
        log.push('direct' + value);
        if (value === 2) reader.destroy();
      },
      { sync },
    );
    runEffects();
    log.length = 0;
    batch(() => {
      inputs[0].set(2);
      inputs[count].set(2);
    });
    runEffects();
    expect(log).toEqual(['new2', 'direct2']);
    reader.destroy();
    direct.destroy();
  });

  it('consumes earlier positions when a nested batch throws', () => {
    const inputs = Array.from({ length: 5 }, () => atom(1));
    const index = atom(0);
    const marker = atom(1);
    const x = compute(() => inputs[index()]());
    const log: string[] = [];
    const reader = effect(x, (v) => log.push('x' + v), { sync });
    const other = effect(
      marker,
      (v) => {
        log.push('m' + v);
        if (v === 3) reader.destroy();
      },
      { sync },
    );
    runEffects();
    for (let i = 1; i < 5; i++) {
      index.set(i);
      runEffects();
    }
    log.length = 0;
    expect(() =>
      batch(() => {
        inputs[0].set(2);
        batch(() => {
          marker.set(2);
          inputs[1].set(2);
          inputs[4].set(2);
          throw new Error('stop');
        });
      }),
    ).toThrow('stop');
    runEffects();
    batch(() => {
      marker.set(3);
      inputs[4].set(3);
    });
    runEffects();
    expect(log).toEqual(['x2', 'm2', 'm3']);
    other.destroy();
    reader.destroy();
  });

  it('restores the first read on returning to an unchanged revision', () => {
    const inputs = Array.from({ length: 5 }, () => atom(1));
    const index = atom(0);
    const selected = compute(() => inputs[index()]());
    const sibling = compute(inputs[0]);
    const log: string[] = [];
    const reader = effect(selected, (v) => log.push('x' + v), { sync });
    const other = effect(
      sibling,
      (v) => {
        log.push('s' + v);
        if (v === 2) reader.destroy();
      },
      { sync },
    );
    runEffects();
    for (const i of [1, 2, 3, 4, 0]) {
      index.set(i);
      runEffects();
    }
    log.length = 0;
    inputs[0].set(2);
    runEffects();
    expect(log).toEqual(['x2', 's2']);
    reader.destroy();
    other.destroy();
  });
});

describe('positions during subscription', () => {
  it.each([
    true,
    false,
  ])('preserves the position of a cold atom (reconnecting = %s)', (reconnect) => {
    const old = atom(1),
      current = atom(1),
      gate = atom(true);
    const chosen = compute(() => (gate() ? old() : current()));
    const log: string[] = [];
    if (reconnect) syncEffect(chosen, () => {}).destroy();
    else expect(chosen()).toBe(1);
    gate.set(false);
    const reader = syncEffect(chosen, (v) => log.push('reader' + v));
    const direct = syncEffect(current, (v) => {
      log.push('direct' + v);
      if (v === 2) reader.destroy();
    });
    expect(getAtomNode(old).observerRefs?.live ?? 0).toBe(0);
    log.length = 0;
    batch(() => {
      old.set(2);
      current.set(2);
    });
    expect(log).toEqual(['reader2', 'direct2']);
    reader.destroy();
    direct.destroy();
  });

  it('ignores a stale computation first checked during an unrelated write', () => {
    const gate = atom(true),
      former = atom(1),
      current = atom(2),
      other = atom(0);
    const previous = compute(former),
      chosen = compute(() => (gate() ? previous() : current()));
    const log: string[] = [];
    expect(chosen()).toBe(1);
    gate.set(false);
    former.set(3);
    const reader = syncEffect(chosen, (v) => log.push('reader' + v));
    const direct = syncEffect(current, (v) => {
      log.push('direct' + v);
      if (v === 4) reader.destroy();
    });
    log.length = 0;
    batch(() => {
      other.set(1);
      expect(previous()).toBe(3);
      current.set(4);
    });
    expect(log).toEqual(['direct4']);
    reader.destroy();
    direct.destroy();
  });

  it('ignores atom writes that predate a shared reader', () => {
    const old = atom(1),
      current = atom(2),
      other = atom(0),
      gate = atom(true),
      toggle = atom(true);
    const inner = compute(() => (gate() ? old() : current()));
    const x = compute(() => (toggle() ? inner() : other())),
      y = compute(compute(inner));
    const log: string[] = [];
    expect(inner()).toBe(1);
    gate.set(false);
    const deep = syncEffect(y, (v) => log.push('deep' + v));
    old.set(3);
    const reader = syncEffect(x, (v) => log.push('reader' + v));
    toggle.set(false);
    log.length = 0;
    batch(() => {
      current.set(4);
      other.set(5);
    });
    expect(log).toEqual(['reader5', 'deep4']);
    reader.destroy();
    deep.destroy();
  });
});

describe.each([true, false])('single-write order (sync = %s)', (sync) => {
  it.each([
    0, 2,
  ])('preserves a former path below a fork with %s intermediate readers', (depth) => {
    const source = atom(1);
    const temp = atom(1);
    const gate = atom(0);
    const shared = compute(source);
    let selected = compute(() =>
      gate() === 0 ? source() : gate() === 1 ? temp() : shared(),
    );
    let sibling = shared;
    for (let i = 0; i < depth; i++) {
      selected = compute(selected);
      sibling = compute(sibling);
    }
    const log: string[] = [];
    const reader = effect(selected, (v) => log.push('reader' + v), { sync });
    const other = effect(
      sibling,
      (v) => {
        log.push('sibling' + v);
        if (v === 2) reader.destroy();
      },
      { sync },
    );
    runEffects();
    gate.set(1);
    runEffects();
    gate.set(2);
    runEffects();
    log.length = 0;
    source.set(2);
    runEffects();
    expect(log).toEqual(['reader2', 'sibling2']);
    reader.destroy();
    other.destroy();
  });

  it.each([
    true,
    false,
  ])('compares first read positions after several switches (reader first = %s)', (readerFirst) => {
    const source = atom(1);
    const inputs = [source, atom(1), atom(1), compute(compute(source))];
    const index = atom(0);
    const selected = compute(() => inputs[index()]());
    const sibling = compute(source);
    const log: string[] = [];
    const subscribe = () =>
      effect(selected, (v) => log.push('reader' + v), { sync });
    const observe = () =>
      effect(
        sibling,
        (v) => {
          log.push('sibling' + v);
          if (v === 2) reader.destroy();
        },
        { sync },
      );
    const first = readerFirst ? subscribe() : observe();
    const reader = readerFirst ? first : subscribe();
    const other = readerFirst ? observe() : first;
    runEffects();
    for (let i = 1; i < inputs.length; i++) {
      index.set(i);
      runEffects();
    }
    log.length = 0;
    source.set(2);
    runEffects();
    expect(log).toEqual(readerFirst ? ['reader2', 'sibling2'] : ['sibling2']);
    reader.destroy();
    other.destroy();
  });
});

describe.each([true, false])('repeated batch updates (sync = %s)', (sync) => {
  it('respects new read order, pending branches and replacement subscriptions', () => {
    const root = atom(0);
    const offset = atom(0);
    const shared = compute(root);
    const left = compute(() => shared() + offset());
    const right = compute(() => shared() * 2);
    const sum = compute(() => left() + right());
    const log: string[] = [];
    const first = effect(left, (v) => log.push('left' + v), { sync });
    const second = effect(right, (v) => log.push('right' + v), { sync });
    const total = effect(sum, (v) => log.push('sum' + v), { sync });
    runEffects();

    function repeatWrites() {
      for (let i = 1; i <= 40; i++) {
        batch(() => root.set(i));
        runEffects();
      }
      log.length = 0;
    }

    repeatWrites();
    batch(() => {
      root.set(41);
      // The reversed reads affect the next write, not this delivery.
      expect(right()).toBe(82);
      expect(left()).toBe(41);
      expect(log).toEqual([]);
    });
    runEffects();
    expect(log).toEqual(['left41', 'right82', 'sum123']);
    log.length = 0;
    batch(() => root.set(42));
    runEffects();
    expect(log).toEqual(['right84', 'left42', 'sum126']);

    repeatWrites();
    batch(() => {
      offset.set(1);
      root.set(41);
    });
    runEffects();
    expect(log).toEqual(['left42', 'sum124', 'right82']);

    repeatWrites();
    first.destroy();
    const replacement = effect(left, (v) => log.push('new' + v), { sync });
    runEffects();
    batch(() => root.set(41));
    runEffects();
    expect(log).toEqual(['new41', 'new42', 'right82', 'sum124']);
    replacement.destroy();
    second.destroy();
    total.destroy();
  });

  it('keeps stable inputs around alternating reads of a changing branch', () => {
    const before = atom(1);
    const after = atom(10);
    const index = atom(0);
    const inputs = [atom(0), atom(1)];
    const branches = [compute(inputs[0]), compute(inputs[1])];
    let runs = 0;
    const selected = compute(() => {
      runs++;
      return before() + branches[index()]() + branches[index()]() + after();
    });
    const log: number[] = [];
    const sub = effect(selected, (v) => log.push(v), { sync });
    runEffects();
    for (let i = 1; i <= 40; i++) {
      index.set(i % 2);
      runEffects();
      // Prepare the next value while its branch is detached.
      inputs[(i - 1) % 2].set(i + 1);
      runEffects();
    }
    expect(runs).toBe(41);
    expect(log).toEqual(Array.from({ length: 41 }, (_, i) => 11 + 2 * i));
    before.set(2);
    runEffects();
    after.set(20);
    runEffects();
    inputs[0].set(42);
    runEffects();
    expect(log.slice(41)).toEqual([92, 102, 106]);
    sub.destroy();
  });
});

it('allows a hot effect to unsubscribe and write again during delivery', () => {
  const root = atom(0);
  const shared = compute(root);
  const left = compute(() => shared() + 1);
  const right = compute(() => shared() * 2);
  const sum = compute(() => left() + right());
  const log: number[] = [];
  const sub = syncEffect(sum, (value) => {
    log.push(value);
    if (value === 124) {
      sub.destroy();
      root.set(42);
    }
  });
  for (let i = 1; i <= 41; i++) root.set(i);
  expect(log).toEqual(Array.from({ length: 42 }, (_, i) => 3 * i + 1));
  expect(sum()).toBe(127);
  expect(getAtomNode(root).observerRefs?.live).toBe(0);
});
