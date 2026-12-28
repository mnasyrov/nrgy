import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { atom, compute, getAtomNode, syncEffect } from './reactivity';

describe('replaying a warmed chain', () => {
  it('invalidates a freshly read prefix without moving the pending effect', () => {
    const input = atom(0);
    const head = compute(() => input() * 2);
    const middle = compute(() => head() + 1);
    let reads = 0;
    const tail = compute(() => {
      reads++;
      return middle() + 3;
    });
    const other = atom(0);
    const seen: string[] = [];
    const reader = syncEffect(tail, (v) => seen.push('tail' + v));
    const marker = syncEffect(other, (v) => seen.push('other' + v));
    for (let i = 1; i <= 40; i++) input.set(i);
    seen.length = 0;
    reads = 0;

    batch(() => {
      input.set(41);
      expect(head()).toBe(82);
      other.set(1);
      // Only the head has been refreshed. The rest of the chain is stale.
      input.set(42);
      expect(head()).toBe(84);
      expect(reads).toBe(0);
      expect(seen).toEqual([]);
    });
    expect(seen).toEqual(['tail88', 'other1']);
    expect(reads).toBe(1);
    input.set(43);
    expect(seen).toEqual(['tail88', 'other1', 'tail90']);
    reader.destroy();
    marker.destroy();
  });

  it('appends a returning sibling even if it read the revision first', () => {
    const input = atom(0);
    const shared = compute(input);
    const first = compute(shared);
    const second = compute(shared);
    const seen: string[] = [];
    syncEffect(first, () => {}).destroy();
    const active = syncEffect(second, (v) => seen.push('second' + v));
    for (let i = 1; i <= 40; i++) input.set(i);

    batch(() => {
      input.set(41);
      // The detached sibling reads this revision before the queued reader.
      expect(first()).toBe(41);
    });
    const returning = syncEffect(first, (v) => seen.push('first' + v));
    seen.length = 0;
    batch(() => input.set(42));
    expect(seen).toEqual(['second42', 'first42']);
    returning.destroy();
    input.set(43);
    expect(seen).toEqual(['second42', 'first42', 'second43']);
    active.destroy();
  });

  it('visits both paths to a single effect and honors cancellation', () => {
    const input = atom(0);
    const head = compute(input);
    const left = compute(head);
    const right = compute(() => head() * 2);
    const sum = compute(() => left() + right());
    const seen: number[] = [];
    const reader = syncEffect(sum, (v) => seen.push(v));
    for (let i = 1; i <= 40; i++) input.set(i);
    seen.length = 0;

    batch(() => {
      input.set(41);
      expect(right()).toBe(82);
      // The stale left branch must not prevent invalidating the right one.
      input.set(42);
      expect(sum()).toBe(126);
      reader.destroy();
    });
    expect(getAtomNode(input).observerRefs?.live ?? 0).toBe(0);
    input.set(43);
    expect(sum()).toBe(129);
    expect(seen).toEqual([]);
  });

  it('delivers a nested write once after an error on a warmed path', () => {
    const input = atom(0);
    const head = compute(() => {
      const value = input();
      if (value === 41) throw new Error('retry');
      return value;
    });
    const tail = compute(head);
    const seen: Array<number | string> = [];
    const reader = syncEffect(tail, (v) => seen.push(v), {
      onError: (error) => {
        seen.push((error as Error).message);
        input.set(42);
      },
    });
    for (let i = 1; i <= 40; i++) input.set(i);
    seen.length = 0;
    input.set(41);
    expect(seen).toEqual(['retry', 42]);
    reader.destroy();
    input.set(43);
    expect(seen).toEqual(['retry', 42]);
    for (const source of [input, head, tail])
      expect(getAtomNode(source).observerRefs?.items.length ?? 0).toBe(0);
  });
});
