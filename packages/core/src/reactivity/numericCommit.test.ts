import { describe, expect, it } from 'vitest';
import { atom, compute, syncEffect } from './reactivity';

describe('Numeric results on a computed node', () => {
  it('uses Object.is for signed zero and repeated NaN', () => {
    const source = atom(0);
    const result = compute(() => [0, -0, NaN, NaN][source()]);
    const seen: number[] = [];
    const sub = syncEffect(result, (value) => {
      seen.push(value);
    });
    source.set(1);
    source.set(2);
    source.set(3);
    expect(seen).toEqual([0, -0, NaN]);
    sub.destroy();
    source.destroy();
  });

  it('restores a detached object before switching to a number and back', () => {
    const source = atom(0);
    const result = compute(() => (source() % 2 ? 0 : { n: source() }));
    const first = result();
    expect(result()).toBe(first);
    source.set(1);
    expect(result()).toBe(0);
    source.set(2);
    expect(result()).toEqual({ n: 2 });
    expect(result()).not.toBe(first);
    source.destroy();
  });

  it('keeps custom equality and retries after a numeric exception', () => {
    const source = atom(0);
    const kept = compute(() => source(), { equal: () => true });
    const retried = compute(() => {
      if (source() === 0) throw 1;
      return source();
    });
    expect(kept()).toBe(0);
    let failure: unknown;
    try {
      retried();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBe(1);
    source.set(1);
    expect(retried()).toBe(1);
    expect(kept()).toBe(0);
    source.destroy();
  });
});
