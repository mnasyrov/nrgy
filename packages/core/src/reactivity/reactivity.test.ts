import { describe, expect, test } from 'vitest';
import { batch } from '../utils/batch';
import { atom, compute, getAtomNode, RUNTIME, syncEffect } from './reactivity';

describe('Reactivity tests', () => {
  test('A returned input with the same revision becomes active again', () => {
    const gate = atom(true);
    const input = atom(2);
    const total = compute(() => (gate() ? input() + input() : 0));
    const seen: number[] = [];
    let destroyed = 0;
    const sub = syncEffect(total, (value) => seen.push(value), {
      onDestroy: () => destroyed++,
    });

    gate.set(false);
    gate.set(true);
    expect(seen).toEqual([4, 0, 4]);
    expect(destroyed).toBe(0);
    input.destroy();
    expect(destroyed).toBe(1);
    sub.destroy();
    gate.destroy();
    expect(destroyed).toBe(1);
  });

  test('Unchanged positions still contribute to the next input mask', () => {
    for (const size of [2, 32]) {
      const inputs = Array.from({ length: size }, () => atom(0));
      const sum = compute(() =>
        inputs.reduce((value, input) => value + input(), 0),
      );
      expect(sum()).toBe(0);
      for (const [index, input] of inputs.entries()) {
        input.set(1);
        expect(sum()).toBe(index + 1);
        expect(sum()).toBe(index + 1);
      }
      for (const input of inputs) input.destroy();
    }
  });

  test('Retired inputs can move, reconnect and leave the index', () => {
    for (const first of [0, 11]) {
      const values = Array.from({ length: 24 }, (_, i) => atom(i + 1));
      const mode = atom(0);
      const view = compute(() => {
        const step = mode();
        if (step === 2) return values[23]();
        return step === 1 ? 0 : values.reduce((sum, input) => sum + input(), 0);
      });
      const log: number[] = [];
      const sub = syncEffect(view, (value) => log.push(value));
      const node = getAtomNode(view);
      if (!('dependencies' in node)) throw new Error('missing dependencies');
      mode.set(1);
      const last = node.dependencies[24];
      values[first].destroy();
      expect(node.bySource?.has(getAtomNode(values[first]))).toBe(false);
      expect(node.dependencies[last.slot!]).toBe(last);
      expect(node.bySource?.get(last.source)).toBe(last);
      mode.set(2);
      values[23].set(77);
      expect(log).toEqual([300, 0, 24, 77]);
      mode.set(1);
      for (const input of values) input.destroy();
      expect(node.dependencies).toHaveLength(1);
      expect(node.bySource).toBeUndefined();
      expect(log).toEqual([300, 0, 24, 77, 0]);
      sub.destroy();
      mode.destroy();
    }
  });

  test('Destroying retired sources drops the index at four remaining inputs', () => {
    const inputs = Array.from({ length: 32 }, (_, i) => atom(i));
    const wide = atom(true);
    const view = compute(() =>
      wide() ? inputs.reduce((n, a) => n + a(), 0) : 0,
    );
    const sub = syncEffect(view, () => {});
    const node = getAtomNode(view);
    if (!('dependencies' in node)) throw new Error('missing dependencies');
    wide.set(false);
    for (const [i, input] of inputs.entries()) {
      input.destroy();
      const size = inputs.length - i;
      expect(node.dependencies).toHaveLength(size);
      if (size <= 4) expect(node.bySource).toBeUndefined();
      else expect(node.bySource?.size).toBe(size);
      for (const [slot, edge] of node.dependencies.entries()) {
        expect(edge.slot).toBe(slot);
        expect(edge.source).not.toBe(getAtomNode(input));
      }
    }
    sub.destroy();
    wide.destroy();
  });

  test.each([
    8, 15, 16, 24,
  ])('A comparator can destroy an input before the new suffix settles (%i inputs)', (size) => {
    const half = Math.ceil(size / 2);
    const total = (n: number) => (n * (n + 1)) / 2;
    for (const nested of [false, true]) {
      const inputs = Array.from({ length: size }, (_, i) => atom(i + 1));
      const mode = atom(0);
      let width = size;
      let during: number[] = [];
      const drop = () => {
        inputs[size - 2].destroy();
        during = inputs.map((a) => getAtomNode(a).observerRefs?.live ?? 0);
      };
      const view = compute(
        () => {
          width = [size, half, 2][mode()];
          let sum = 0;
          for (let i = 0; i < width; ++i) sum += inputs[i]();
          return sum;
        },
        {
          equal(a, b) {
            if (width === 2) {
              if (nested)
                RUNTIME.runAsUntracked(() => RUNTIME.runAsUntracked(drop));
              else drop();
            }
            return a === b;
          },
        },
      );
      const log: number[] = [];
      const sub = syncEffect(view, (value) => log.push(value));
      mode.set(1);
      mode.set(2);
      expect(during).toEqual(inputs.map((_, i) => (i < half ? 1 : 0)));
      mode.set(0);
      expect(log).toEqual([total(size), total(half), 3, total(size)]);
      sub.destroy();
      for (const input of inputs) {
        expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
        input.destroy();
      }
      mode.destroy();
    }
  });

  test('Moving an unindexed retired edge preserves the next branch', () => {
    const inputs = Array.from({ length: 8 }, (_, i) => atom(i + 1));
    const mode = atom(0);
    const view = compute(() => {
      switch (mode()) {
        case 0:
          return inputs.reduce((n, item) => n + item(), 0);
        case 1:
          return -1;
        default:
          return inputs[7]() + inputs[6]() + inputs[7]();
      }
    });
    const log: number[] = [];
    const sub = syncEffect(view, (value) => log.push(value));
    mode.set(1);
    inputs[2].destroy();
    inputs[0].destroy();
    mode.set(2);
    inputs[7].set(9);
    inputs[6].set(10);
    expect(log).toEqual([36, -1, 23, 25, 28]);
    sub.destroy();
    for (const input of inputs) {
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
      input.destroy();
    }
    mode.destroy();
  });

  test('A failed second read can recover on the same short list', () => {
    const step = atom(1);
    const right = atom(2);
    let fail = true;
    const broken = compute(() => {
      const n = right();
      if (fail) throw new Error('second');
      return n;
    });
    const reader = compute(() => step() + broken());
    expect(() => reader()).toThrow('second');
    fail = false;
    expect(reader()).toBe(3);
    const log: number[] = [];
    const sub = syncEffect(reader, (value) => {
      log.push(value);
    });
    right.set(7);
    sub.destroy();
    step.set(4);
    right.set(0);
    expect(log).toEqual([3, 8]);
    expect(reader()).toBe(4);
    for (const node of [step, right, broken, reader])
      expect(getAtomNode(node).observerRefs?.live ?? 0).toBe(0);
  });

  test('Short input lists grow without extra reads or stale subscriptions', () => {
    const count = atom(0);
    const cells = Array.from({ length: 24 }, (_, i) => atom(i + 1));
    const reader = compute(() => {
      const len = count();
      let value = 0;
      for (let i = 0; i < len; i++) value += cells[i]();
      if (len) value += cells[0]();
      return value;
    });
    const node = getAtomNode(reader);
    if (!('dependencies' in node)) throw new Error('missing dependencies');
    expect(reader()).toBe(0);
    expect(node.dependencies).toHaveLength(1);
    for (const width of [1, 2, 3, 4, 19, 24, 1, 0, 3]) {
      count.set(width);
      let value = -1;
      const handle = syncEffect(reader, (result) => {
        value = result;
      });
      expect(value).toBe((width * (width + 1)) / 2 + (width ? 1 : 0));
      expect(node.reads).toBe(width + 1);
      expect(node.dependencies).toHaveLength(width + 1);
      for (const [i, edge] of node.dependencies.entries()) {
        expect(edge.slot).toBe(i);
        expect(edge.source.observerRefs?.items[edge.index]).toBe(edge);
      }
      handle.destroy();
      for (const c of cells)
        expect(getAtomNode(c).observerRefs?.live ?? 0).toBe(0);
    }
  });

  test('Reordered wide inputs keep their edge, slot and subscription', () => {
    const inputs = Array.from({ length: 25 }, (_, i) => atom(i + 1));
    const order = atom(Array.from({ length: 20 }, (_, i) => i));
    const read = (indices: number[]) =>
      indices.reduce((n, i) => (n * 31 + inputs[i]()) % 1000003, 0);
    const view = compute(() => read(order()));
    let observed = 0;
    const sub = syncEffect(view, (value) => {
      observed = value;
    });
    const node = getAtomNode(view);
    if (!('dependencies' in node)) throw new Error('missing dependencies');
    const initial = new Map(node.bySource);
    expect(initial.size).toBe(21);
    for (const offset of [1, 2, 5, 4, 19, 0]) {
      const indices = Array.from({ length: 20 }, (_, i) => (i + offset) % 20);
      indices.push(indices[1], indices[7]);
      order.set(indices);
      inputs[offset].set(40 + offset);
      expect(observed).toBe(read(indices));
      expect(node.reads).toBe(21);
      for (let pos = 1; pos <= 20; pos++) {
        const input = getAtomNode(inputs[indices[pos - 1]]);
        const ref = initial.get(input);
        expect(node.dependencies[pos]).toBe(ref);
        expect(ref?.slot).toBe(pos);
        expect(input.observerRefs?.live).toBe(1);
      }
    }
    const changed = [0, 21, 2, 23, 4, 5, 6, 21];
    order.set(changed);
    inputs[21].set(500);
    expect(observed).toBe(read(changed));
    sub.destroy();
    for (const input of inputs)
      expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
  });

  test('Destroying a sparse group snapshots siblings before cleanup', () => {
    const source = atom(1);
    const peer = atom(2);
    const log: string[] = [];
    const other = syncEffect(peer, () => {}, {
      onDestroy: () => log.push('peer'),
    });
    const observers = Array.from({ length: 32 }, (_, i) =>
      syncEffect(source, () => {}, {
        onDestroy() {
          log.push(String(i));
          if (i === 0) {
            observers[2].destroy();
            peer.destroy();
            throw new Error('first');
          }
          if (i === 3) throw new Error('later');
        },
      }),
    );
    observers[1].destroy();
    log.length = 0;
    expect(() => source.destroy()).toThrow('first');
    for (const observer of observers) observer.destroy();
    other.destroy();
    expect(log).toEqual([
      '0',
      '2',
      'peer',
      ...Array.from({ length: 29 }, (_, i) => String(i + 3)),
    ]);
    expect(getAtomNode(source).observerRefs).toBeUndefined();
  });

  test('Pending final values survive destruction until delivery', () => {
    const source = atom(0);
    const log: string[] = [];
    const observers = ['a', 'b', 'c'].map((name) =>
      syncEffect(source, (v) => log.push(name + v), { waitChanges: true }),
    );
    batch(() => {
      source.set(1);
      source.set(2);
      source.destroy();
      observers[1].destroy();
      expect(log).toEqual([]);
    });
    for (const observer of observers) observer.destroy();
    expect(log).toEqual(['a2', 'c2']);
  });

  test('A stale input does not hide later branches or direct readers', () => {
    const source = atom(0);
    const second = atom(1);
    const left = compute(() => source() + second());
    const right = compute(() => source() * 3);
    const joined = compute(() => left() + right());
    const values: number[] = [];
    const direct: string[] = [];
    const observe = (name: string) =>
      syncEffect(source, (v) => direct.push(name + v), { waitChanges: true });
    const branch = syncEffect(left, () => {});
    const a = observe('a');
    const hole = observe('x');
    const both = syncEffect(joined, (v) => values.push(v));
    const b = observe('b');
    hole.destroy();
    try {
      batch(() => {
        second.set(2);
        source.set(3);
        expect(joined()).toBe(14);
        source.set(4);
      });
      a.destroy();
      source.set(5);
      expect(values).toEqual([1, 18, 22]);
      expect(direct).toEqual(['a4', 'b4', 'b5']);
    } finally {
      branch.destroy();
      both.destroy();
      a.destroy();
      b.destroy();
    }
  });

  test('One direct reader can move from the head to the tail', () => {
    const source = atom(0);
    const log: string[] = [];
    const watch = (name: string) =>
      syncEffect(source, (v) => log.push(name + v), { waitChanges: true });
    const first = watch('a');
    const computed = [1, 2, 3].map((n) =>
      syncEffect(
        compute(() => n + source()),
        (value) => log.push('c' + value),
        { waitChanges: true },
      ),
    );
    try {
      source.set(1);
      const last = watch('b');
      source.set(2);
      first.destroy();
      source.set(3);
      last.destroy();
      expect(log).toEqual([
        'a1',
        'c2',
        'c3',
        'c4',
        'a2',
        'b2',
        'c3',
        'c4',
        'c5',
        'b3',
        'c4',
        'c5',
        'c6',
      ]);
    } finally {
      first.destroy();
      for (const h of computed) h.destroy();
    }
  });

  test('A middle reread after a rotation keeps one dependency', () => {
    for (const n of [8, 13, 16, 17]) {
      const values = Array.from({ length: n }, (_, i) => atom(i));
      const cells = values.map((value) => compute(value));
      const list = cells.slice();
      const sum = compute(() => {
        let value = 0;
        for (const cell of list) value += cell();
        return value + list[n >>> 1]();
      });
      const log: number[] = [];
      const h = syncEffect(sum, (v) => log.push(v));
      try {
        list.push(list.shift()!);
        values[0].set(1);
        const mid = (n >>> 1) + 1;
        expect(getAtomNode(cells[mid]).observerRefs?.live).toBe(1);
        values[mid].set(mid + 1);
        const base = (n * (n - 1)) / 2 + (n >>> 1);
        expect(log).toEqual([base, base + 2, base + 4]);
      } finally {
        h.destroy();
      }
    }
  });

  test('An alternating batch forgets old groups and includes new readers', () => {
    const sources = Array.from({ length: 5 }, () => atom(0));
    const seen: string[] = [];
    const groupsCleared = () =>
      RUNTIME.scheduledGroup === undefined &&
      RUNTIME.secondGroup === undefined &&
      RUNTIME.latestGroup === undefined;
    let clearAtDelivery = false;
    const watch = (i: number, name: string) =>
      syncEffect(
        sources[i],
        (value) => {
          if (seen.length === 0) clearAtDelivery = groupsCleared();
          seen.push(name + value);
        },
        {
          waitChanges: name !== 'c1',
        },
      );
    const subs = sources.flatMap((_, i) => [
      watch(i, 'a' + i),
      watch(i, 'b' + i),
    ]);
    try {
      expect(() =>
        batch(() => {
          for (const source of sources) source.set(1);
          batch(() => {
            subs[2].destroy();
            subs.push(watch(1, 'c1'));
            for (const source of sources) source.set(2);
          });
          throw new Error('end');
        }),
      ).toThrow('end');
      expect(clearAtDelivery).toBe(true);
      expect(groupsCleared()).toBe(true);
      expect(seen).toEqual([
        'a02',
        'b02',
        'b12',
        'a22',
        'b22',
        'a32',
        'b32',
        'a42',
        'b42',
        'c12',
      ]);
      seen.length = 0;
      batch(() => {
        sources[1].set(3);
        sources[4].set(3);
      });
      expect(seen).toEqual(['b13', 'c13', 'a43', 'b43']);
    } finally {
      for (const h of subs) h.destroy();
    }
  });

  test('A detached reader drops unused inputs and reconnects after growth', () => {
    const width = atom(64);
    const inputs = Array.from({ length: 63 }, (_, i) => atom(i + 1));
    const sum = compute(() => {
      const size = width();
      let total = 0;
      for (let i = 0; i < size - 1; i++) total += inputs[i]();
      return total;
    });

    expect(sum()).toBe(2016);
    width.set(4);
    expect(sum()).toBe(6);
    inputs[62].set(100);
    expect(sum()).toBe(6);
    const seen: number[] = [];
    const sub = syncEffect(sum, (value) => seen.push(value));
    width.set(64);
    inputs[62].set(101);
    sub.destroy();
    width.set(2);
    expect(sum()).toBe(1);
    expect(seen).toEqual([6, 2053, 2054]);
  });

  test('Two direct effects survive errors and nested writes', () => {
    const source = atom(0);
    const seen: string[] = [];
    const options = {
      waitChanges: true,
      onError: (error: unknown) => {
        throw error;
      },
    };
    const first = syncEffect(
      source,
      (v) => {
        seen.push('a' + v);
        if (v === 1) throw new Error('first');
        if (v === 2) source.set(3);
        if (v === 4) second.destroy();
      },
      options,
    );
    const second = syncEffect(
      source,
      (v) => {
        seen.push('b' + v);
        if (v === 1) throw new Error('second');
      },
      options,
    );
    try {
      expect(() => source.set(1)).toThrow('first');
      expect(seen).toEqual(['a1', 'b1']);
      seen.length = 0;
      source.set(2);
      source.set(4);
      expect(seen).toEqual(['a2', 'a3', 'b3', 'a4']);
    } finally {
      first.destroy();
      second.destroy();
    }
  });

  test('A reader reorders and appends computed inputs after shrinking', () => {
    const sources = Array.from({ length: 18 }, (_, i) => atom(i));
    const cells = sources.map((source) => compute(source));
    const order = atom(cells.map((_, i) => i));
    const row = compute(() => order().map((i) => cells[i]()));

    expect(row()).toEqual(order());
    order.set([2, 0, 1]);
    expect(row()).toEqual([2, 0, 1]);
    const seen: number[][] = [];
    const sub = syncEffect(row, (values) => seen.push(values));
    try {
      // Input 3 repeats outside the first four and last two slots.
      order.set([1, 0, 2, 3, 4, 5, 3]);
      expect(getAtomNode(cells[3]).observerRefs?.live).toBe(1);
      sources[3].set(30);
      expect(seen).toEqual([
        [2, 0, 1],
        [1, 0, 2, 3, 4, 5, 3],
        [1, 0, 2, 30, 4, 5, 30],
      ]);
    } finally {
      sub.destroy();
    }
  });

  test('Batched writes refresh detached and newly connected readers', () => {
    const source = atom(0);
    const enabled = atom(false);
    const doubled = compute(() => source() * 2);
    const selected = compute(() => (enabled() ? doubled() : -1));
    const seen: string[] = [];
    const first = syncEffect(source, (v) => seen.push(`a${v}`));
    let second = syncEffect(source, (v) => seen.push(`b${v}`));
    const branch = syncEffect(selected, (v) => seen.push(`s${v}`));
    seen.length = 0;
    try {
      batch(() => {
        source.set(1);
        expect(doubled()).toBe(2);
        source.set(2);
        expect(doubled()).toBe(4);
        second.destroy();
        second = syncEffect(source, (v) => seen.push(`c${v}`));
        enabled.set(true);
        expect(selected()).toBe(4);
        source.set(3);
        expect(selected()).toBe(6);
        expect(seen).toEqual([]);
      });
      expect(seen).toEqual(['a3', 'c3', 's6']);
    } finally {
      first.destroy();
      second.destroy();
      branch.destroy();
    }
  });

  test('Computed expression: y = x+1', () => {
    const x = atom(0);
    const y = compute(() => x() + 1);

    const results: number[] = [];
    syncEffect(y, (value) => results.push(value));

    x.set(1);
    x.set(2);

    expect(results).toEqual([1, 2, 3]);
  });

  test('Computed expression: y = (x+1) + (x*10)', () => {
    const x = atom(0);
    const a = compute(() => x() + 1);
    const b = compute(() => x() * 10);
    const y = compute(() => a() + b());

    const results: number[] = [];
    syncEffect(y, (value) => results.push(value));

    x.set(1);
    x.set(2);

    expect(results).toEqual([1, 12, 23]);
  });

  test('Computed expression: y = ((x+1) * 10) + (x+2)', () => {
    const x = atom(0);
    const a = compute(() => x() + 1); // a = x+1
    const b = compute(() => a() * 10); // b = a*10
    const c = compute(() => x() + 2); // c = x+2
    const y = compute(() => b() + c());

    const results: number[] = [];
    syncEffect(y, (value) => results.push(value));

    x.set(1);
    x.set(2);

    expect(results).toEqual([12, 23, 34]);
  });

  test('Computed expression: y = (x+2) + ((x+1) * 10)', () => {
    const x = atom(0);
    const a = compute(() => x() + 2); // a = x+2
    const b = compute(() => x() + 1); // b = x+1
    const c = compute(() => b() * 10); // c = b*10
    const y = compute(() => a() + c());

    const results: number[] = [];
    syncEffect(y, (value) => results.push(value));

    x.set(1);
    x.set(2);

    expect(results).toEqual([12, 23, 34]);
  });

  test('Computed expression: y = x + (x*10)', () => {
    const x = atom(0);
    const a = compute(() => x() * 10); // a = x*10
    const y = compute(() => x() + a());

    const results: number[] = [];
    syncEffect(y, (value) => results.push(value));

    x.set(1);
    x.set(2);

    expect(results).toEqual([0, 11, 22]);
  });

  test('Triangle test, width=3, y=x+(x+1)+(x+2)', () => {
    const x = atom(0, { label: 'x' });
    const a = compute(() => x() + 1, { label: 'a' });
    const b = compute(() => a() + 1, { label: 'b' });
    const y = compute(() => x() + a() + b(), { label: 'y' });

    // const results: number[] = [];
    // syncEffect(y, (value) => results.push(value));

    expect(y()).toBe(3);

    x.set(1);
    expect(y()).toBe(6);

    x.set(0);
    expect(y()).toBe(3);

    x.set(1);
    expect(y()).toBe(6);

    x.set(2);
    expect(y()).toBe(9);

    // expect(results).toEqual([3, 6, 3, 6, 9]);
  });
});
