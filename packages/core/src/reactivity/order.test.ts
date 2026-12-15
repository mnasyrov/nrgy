import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { runEffects } from '../utils/runEffects';
import { atom, compute, effect, getAtomNode } from './reactivity';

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
