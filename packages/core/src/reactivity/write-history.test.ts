import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { atom, compute, getAtomNode, syncEffect } from './reactivity';
import type { SourceAtom } from './types';

function writePastHistory(input: SourceAtom<number>) {
  for (let i = 1; i <= 40; i++) input.set(i);
}

describe('detached reads beyond the recent write history', () => {
  it('skips the child when only unrelated inputs changed', () => {
    const source = atom(1);
    // A distance of 17 changes both halves of the input mask.
    for (let i = 1; i < 17; i++) atom(i);
    const other = atom(0);
    const child = compute(source);
    const parent = compute(child);
    expect(parent()).toBe(1);
    const node = getAtomNode(child);
    if (!('checkedAt' in node)) throw new Error('Expected a computed node');
    const initial = node.checkedAt;

    writePastHistory(other);
    expect(parent()).toBe(1);
    // A full validation also returns 1, but advances the child's epoch.
    expect(node.checkedAt).toBe(initial);
    // A second gap can use the cached proof on the child's revision.
    writePastHistory(other);
    expect(parent()).toBe(1);
    expect(node.checkedAt).toBe(initial);
    // Only the first write consumes a revision before the next read.
    source.set(2);
    source.set(3);
    source.set(4);
    writePastHistory(other);
    expect(parent()).toBe(4);
  });

  it('checks exact revisions when two inputs share a mask', () => {
    const source = atom(1);
    for (let i = 1; i < 256; i++) atom(i);
    const collision = atom(0);
    expect(getAtomNode(source).inputMask).toBe(
      getAtomNode(collision).inputMask,
    );
    const view = compute(() => ({ value: source() }));
    const first = view();
    compute(collision)();
    writePastHistory(collision);
    expect(view()).toBe(first);
    source.set(2);
    writePastHistory(collision);
    expect(view().value).toBe(2);
  });

  it('tracks the new branch across long intervals inside a batch', () => {
    const gate = atom(false);
    const left = atom(1);
    const right = atom(2);
    const other = atom(0);
    const selected = compute(() => (gate() ? right() : left()));
    const view = compute(() => selected() * 2);
    expect(view()).toBe(2);

    batch(() => {
      gate.set(true);
      writePastHistory(other);
      expect(view()).toBe(4);
      writePastHistory(other);
      right.set(3);
      expect(view()).toBe(6);
    });
    right.set(4);
    writePastHistory(other);
    expect(view()).toBe(8);
  });

  it.each([
    false,
    true,
  ])('follows active writes after a long gap (early read = %s)', (earlyRead) => {
    const former = atom(1);
    const current = atom(1);
    const selectFormer = atom(true);
    const alternate = atom(1);
    const connected = atom(true);
    const noise = atom(0);
    const branch = compute(() => (selectFormer() ? former() : current()));
    const parent = compute(branch);
    const selected = compute(() => (connected() ? branch() : alternate()));
    const sibling = compute(compute(compute(current)));

    parent();
    selectFormer.set(false);
    parent();
    selected();
    former.set(2);
    if (earlyRead) parent();
    // The parent may validate its old input before or after the gap.
    writePastHistory(noise);
    parent();

    const log: string[] = [];
    const subscriptions = [
      syncEffect(parent, () => {}),
      syncEffect(selected, (value) => log.push('selected' + value)),
      syncEffect(sibling, (value) => log.push('sibling' + value)),
    ];
    try {
      connected.set(false);
      log.length = 0;
      batch(() => {
        current.set(3);
        alternate.set(3);
      });
      expect(log).toEqual(['sibling3', 'selected3']);
      batch(() => {
        alternate.set(4);
        current.set(4);
      });
      expect(log).toEqual(['sibling3', 'selected3', 'selected4', 'sibling4']);
    } finally {
      for (const sub of subscriptions) sub.destroy();
    }
  });

  it('drops a cached result after a reset without a value write', () => {
    const source = atom(1);
    const other = atom(0);
    const child = compute(source);
    const parent = compute(() => ({ value: child() }), { equal: () => true });
    const first = parent();
    source.destroy();
    writePastHistory(other);
    expect(parent()).not.toBe(first);
    expect(parent().value).toBe(1);
  });
});
