import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { atom, compute, isAtom, syncEffect, withUpdates } from '../index';
import { getAtomNode } from './reactivity';

describe('withUpdates(source, updates)', () => {
  it('preserves the callable 2.x reader shape on sources and views', () => {
    const source = atom(1);
    const view = withUpdates(source, { get: (value) => value + 1 });
    const derived = compute(() => view() * 2);
    for (const read of [source, view, derived]) {
      expect('get' in read).toBe(false);
    }
    expectTypeOf(source).not.toHaveProperty('get');
    expectTypeOf(derived).not.toHaveProperty('get');
    view.updates.get();
    expect(derived()).toBe(4);
    source.destroy();
  });

  it('shares state and lifetime, while keeping action sets independent', () => {
    const done = vi.fn();
    const source = atom(1, { onDestroy: done });
    const log: number[] = [];
    const read = syncEffect(source, (value) => log.push(value));
    const add = vi.fn((value: number, by: number) => value + by);
    const a = withUpdates(source, { add });
    const b = withUpdates(a, { double: (n) => n * 2 });
    expect(isAtom(a)).toBe(true);
    expect(a).not.toBe(source);
    expect(getAtomNode(b)).toBe(getAtomNode(source));
    expect('updates' in source).toBe(false);
    expect(Object.keys(a.updates)).toEqual(['add']);
    expect(Object.keys(b.updates)).toEqual(['double']);
    const { double } = b.updates;
    a.updates.add(2);
    double();
    source.set(10);
    expect(a()).toBe(10);
    expect(b()).toBe(10);
    expect(log).toEqual([1, 3, 6, 10]);
    read.destroy();
    a.destroy();
    source.destroy();
    a.updates.add(4);
    double();
    expect(add).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(source()).toBe(10);
  });

  it('preserves action arguments and infers the state from the source', () => {
    const source = atom({ count: 1 });
    const view = withUpdates(source, {
      add: (value, by: number, factor: number = 1) => ({
        count: value.count + by * factor,
      }),
    });
    expectTypeOf(view.updates.add).toEqualTypeOf<
      (by: number, factor?: number) => void
    >();
    expectTypeOf(view()).toEqualTypeOf<{ count: number }>();
    view.updates.add(2, 3);
    expect(source()).toEqual({ count: 7 });
    if (false) {
      const derived = compute(() => 1);
      // @ts-expect-error A computed source is read-only.
      withUpdates(derived, { reset: () => 0 });
      // @ts-expect-error A reducer must return the value type.
      withUpdates(source, { bad: () => false });
      // @ts-expect-error The action requires a numeric argument.
      view.updates.add('two');
    }
    view.destroy();
  });

  it('keeps the existing method detachable and usable alongside the utility', () => {
    const source = atom(1);
    const detached = source.withUpdates;
    const a = detached({ add: (n, by: number) => n + by });
    const b = withUpdates(source, { reset: () => 0 });
    a.updates.add(2);
    expect(b()).toBe(3);
    b.updates.reset();
    expect(a()).toBe(0);
    b.destroy();
    a.updates.add(10);
    expect(source()).toBe(0);
  });
});
