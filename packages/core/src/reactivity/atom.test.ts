import { describe, expect, it, vi } from 'vitest';
import { batch } from '../utils/batch';
import { runAsUntracked } from '../utils/runAsUntracked';
import { runEffects } from '../utils/runEffects';

import {
  AtomUpdateError,
  atom,
  compute,
  effect,
  getAtomNode,
  syncEffect,
} from './reactivity';
import { type SourceAtom } from './types';

describe('atom()', () => {
  it('should create a value store with the provided initial state', () => {
    const store = atom(1);

    expect(store).toBeInstanceOf(Function);

    expect(store).toEqual(
      expect.objectContaining({
        set: expect.any(Function),
        update: expect.any(Function),
        mutate: expect.any(Function),
        destroy: expect.any(Function),
      }),
    );

    expect(store()).toEqual(1);
  });
});

describe('WritableAtom', () => {
  describe('getter', () => {
    it('should return a current state of the store', () => {
      const store = atom(1);
      expect(store()).toEqual(1);
    });
  });

  describe('set()', () => {
    it('should set a new state to the store', () => {
      const store = atom({ value: 1 });
      store.set({ value: 2 });
      expect(store()).toEqual({ value: 2 });

      // Do not update the destroyed atom
      store.destroy();
      store.set({ value: 3 });
      expect(store()).toEqual({ value: 2 });
    });

    it('must use a custom comparator', async () => {
      const store = atom(
        { value: 1, data: 'a' },
        { equal: (s1, s2) => s1.value === s2.value },
      );

      const changes: any[] = [];
      effect(store, (state) => changes.push(state));
      runEffects();

      store.set({ value: 1, data: 'b' });
      expect(store()).toEqual({ value: 1, data: 'a' });

      store.set({ value: 2, data: 'c' });
      expect(store()).toEqual({ value: 2, data: 'c' });

      runEffects();

      expect(changes).toEqual([
        { value: 1, data: 'a' },
        { value: 2, data: 'c' },
      ]);
    });

    it('should not notify destroyed effect', () => {
      const onChange = vi.fn();

      const store = atom<number>(1);
      const fx = syncEffect(store, onChange);

      onChange.mockClear();
      store.set(2);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(2);

      onChange.mockClear();
      fx.destroy();
      store.set(3);
      expect(onChange).toHaveBeenCalledTimes(0);
    });
  });

  describe('update()', () => {
    it('ignores updates after destruction and discards an update that destroys its atom', () => {
      const store = atom(1);
      store.update(() => {
        store.destroy();
        return 2;
      });
      const updater = vi.fn(() => 3);
      store.update(updater);
      expect(updater).not.toHaveBeenCalled();
      expect(store()).toBe(1);
    });

    it('rejects an update before the updater can mutate the object in place', () => {
      const store = atom({ value: 1 });
      const derived = compute(() =>
        store.update((state) => {
          state.value = 2;
          return state;
        }),
      );

      expect(derived).toThrow(AtomUpdateError);
      expect(store()).toEqual({ value: 1 });
    });

    it('should apply a mutation to the store', () => {
      const store = atom({ value: 1 });
      store.update((state) => ({ value: state.value + 10 }));
      expect(store()).toEqual({ value: 11 });
    });

    it('should not apply a mutation if the new state is the same', async () => {
      const store = atom({ value: 1 });

      const changes: any[] = [];
      effect(store, (state) => changes.push(state));

      store.update((state) => state);
      runEffects();

      expect(changes).toEqual([{ value: 1 }]);
    });
  });

  describe('mutate()', () => {
    it('should provide the current value to the mutator function and trigger "has changed" flow without any equality checks', () => {
      const store = atom({ value: 1 });

      const collectedValues: number[] = [];
      syncEffect(store, (state) => collectedValues.push(state.value));

      store.mutate((state) => (state.value = 2));
      store.mutate((state) => (state.value = 3));
      store.mutate(() => {
        // Do nothing
      });

      // Do not mutate destroyed atom
      store.destroy();
      store.mutate((state) => (state.value = 4));

      expect(collectedValues).toEqual([1, 2, 3, 3]);
    });

    it('should not allow mutating an atom in tracked context', () => {
      const store = atom({ value: 1 }, { label: 'store' });

      const derived = compute(() => {
        store.mutate((state) => {
          state.value = 2;
        });
        return store().value;
      });

      expect(() => derived()).toThrow(new AtomUpdateError('SourceAtom store'));
      expect(store()).toEqual({ value: 1 });
    });
  });

  describe('destroy()', () => {
    it('should complete an internal store', async () => {
      const changes: number[] = [];
      const store = atom<number>(1);

      effect(store, (value) => changes.push(value));
      runEffects();

      store.set(2);
      runEffects();

      store.set(3);
      store.destroy();
      store.set(4);
      runEffects();

      expect(changes).toEqual([1, 2, 3]);
    });

    it('should call `onDestroy` callback', async () => {
      const onDestroy = vi.fn();
      const store = atom<number>(1, { onDestroy });

      store.destroy();
      expect(onDestroy).toHaveBeenCalledTimes(1);

      // It should destroy once if called twice
      store.destroy();
      expect(onDestroy).toHaveBeenCalledTimes(1);
    });

    it('should allow `onDestroy` callback to change its value', async () => {
      const store: SourceAtom<number> = atom<number>(1, {
        onDestroy: () => store.set(0),
      });

      expect(store()).toBe(1);

      store.destroy();
      expect(store()).toBe(0);
    });

    it('invalidates a lazy read made before the final write', () => {
      const source: SourceAtom<number> = atom(1, {
        onDestroy() {
          expect(doubled()).toBe(2);
          source.set(3);
        },
      });
      const read = vi.fn(() => source() * 2);
      const doubled = compute(read);
      source.destroy();
      expect(read).toHaveBeenCalledTimes(1);
      expect([source(), doubled()]).toEqual([3, 6]);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('keeps a pending parent connected through a reset input', () => {
      const source: SourceAtom<number> = atom(1, {
        onDestroy() {
          expect(parent()).toBe(2);
          source.set(3);
        },
      });
      const live = atom(0);
      const sum = compute(() => live() + source());
      const parent = compute(sum);
      const log: number[] = [];
      const subscription = syncEffect(parent, (value) => {
        log.push(value);
      });

      batch(() => {
        live.set(1);
        expect(sum()).toBe(2);
        source.destroy();
        expect(log).toEqual([1]);
      });

      expect([source(), sum(), parent()]).toEqual([3, 4, 4]);
      expect(log).toEqual([1, 4]);
      live.set(2);
      expect(log).toEqual([1, 4, 5]);
      subscription.destroy();
      expect(getAtomNode(source).observerRefs).toBeUndefined();
    });

    it('ignores a pending write if the comparator destroyed its source', () => {
      const source: SourceAtom<number> = atom(1, {
        equal() {
          source.destroy();
          return false;
        },
        onDestroy() {
          expect(parent()).toBe(1);
        },
      });
      const parent = compute(source);
      source.set(3);
      expect([source(), parent()]).toEqual([1, 1]);
    });

    it('tracks reads between writes and preserves lazy parents across a batch', () => {
      const source: SourceAtom<{ n: number }> = atom(
        { n: 1 },
        {
          onDestroy() {
            expect(parent()).toBe(2);
            update(({ n }) => ({ n: n + 1 }));
            expect(parent()).toBe(4);
            mutate((value) => value.n++);
            expect(child()).toBe(3);
            updates.add(1);
          },
        },
      );
      const { update, mutate, updates, destroy } = source.withUpdates({
        add: ({ n }, by: number) => ({ n: n + by }),
      });
      const child = compute(() => source().n);
      const parent = compute(() => child() * 2);
      batch(destroy);
      const noise = atom(0);
      for (let i = 1; i <= 40; i++) noise.set(i);
      expect(parent()).toBe(8);
      expect(getAtomNode(source).observerRefs).toBeUndefined();
      expect(getAtomNode(source).revision).toBeUndefined();
    });

    it('keeps reads of nested teardowns separate even when cleanup throws', () => {
      const first: SourceAtom<number> = atom(1, {
        onDestroy() {
          second.destroy();
          first.set(3);
          expect(sum()).toBe(7);
          throw new Error('cleanup');
        },
      });
      const second: SourceAtom<number> = atom(2, {
        onDestroy() {
          first.destroy();
          expect(sum()).toBe(3);
          second.set(4);
          expect(sum()).toBe(5);
        },
      });
      const sum = compute(() => first() + second());
      expect(first.destroy).toThrow('cleanup');
      first.set(10);
      expect(sum()).toBe(7);
      for (const source of [first, second]) {
        expect(getAtomNode(source).observerRefs).toBeUndefined();
        expect(getAtomNode(source).revision).toBeUndefined();
      }
    });

    it('updates a new reader during teardown without reconnecting the source', () => {
      const source: SourceAtom<number> = atom(1, {
        onDestroy() {
          source.set(2);
        },
      });
      const live = atom(10);
      const sum = compute(() => source() + live());
      const result = compute(() => sum() * 2);
      const log: number[] = [];
      let stop: (() => void) | undefined;
      syncEffect(result, () => {}, {
        onDestroy() {
          stop = syncEffect(result, (value) => {
            log.push(value);
            if (value === 24) source.set(3);
          }).destroy;
        },
      });
      source.destroy();
      live.set(11);
      stop?.();
      expect(log).toEqual([22, 24, 26, 28]);
      expect(getAtomNode(source).observerRefs).toBeUndefined();
    });

    it('leaves a switched branch and untracked reads alone during cleanup', () => {
      const enabled = atom(true);
      const source: SourceAtom<number> = atom(1, {
        onDestroy() {
          expect(view()).toBe(1);
          enabled.set(false);
          expect(view()).toBe(2);
          source.set(3);
        },
      });
      const read = vi.fn(() =>
        enabled() ? source() : runAsUntracked(source) + 1,
      );
      const view = compute(read);
      source.destroy();
      expect(view()).toBe(2);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('does not report an error from a different branch twice', () => {
      const enabled = atom(true);
      const failure = new Error('switched');
      const errors: unknown[] = [];
      const source: SourceAtom<number> = atom(1, {
        onDestroy() {
          const sub = syncEffect(view, () => {}, {
            onError: (error) => errors.push(error),
          });
          enabled.set(false);
          expect(view).toThrow(failure);
          source.set(2);
          sub.destroy();
        },
      });
      const view = compute(() => {
        if (!enabled()) throw failure;
        return source();
      });
      source.destroy();
      expect(errors).toEqual([failure]);
    });

    it('invalidates a cached fallback even when the failed read was retried', () => {
      const source: SourceAtom<number> = atom(1, {
        onDestroy() {
          expect(fallback()).toBe(-1);
          expect(value).toThrow('missing');
          source.set(2);
        },
      });
      const value = compute(() => {
        if (source() === 1) throw new Error('missing');
        return source();
      });
      const fallback = compute(() => {
        try {
          return value();
        } catch {
          return -1;
        }
      });
      source.destroy();
      expect(fallback()).toBe(2);
    });

    it.each([
      true,
      false,
    ])('delivers the final value once on a warmed path (sync %s)', (sync) => {
      const source: SourceAtom<number> = atom(0, {
        onDestroy() {
          expect(parent()).toBe(2);
          source.set(130);
          expect(parent()).toBe(1);
          source.set(131);
        },
      });
      const parity = compute(() => source() % 2);
      const view = compute(() => parity() + 1);
      const parent = compute(view);
      const seen: number[] = [];
      const sub = effect(view, (value) => seen.push(value), { sync });
      runEffects();
      for (let i = 1; i <= 64; ++i) {
        source.set(i * 2);
        runEffects();
      }
      expect(parent()).toBe(1);
      batch(() => {
        source.set(129);
        source.destroy();
        expect(seen).toEqual([1]);
      });
      runEffects();
      expect(parent()).toBe(2);
      expect(seen).toEqual([1, 2]);
      sub.destroy();
      expect(getAtomNode(source).observerRefs).toBeUndefined();
    });

    it('guards computed writes even while the atom is being destroyed', () => {
      const store: SourceAtom<number> = atom(1, {
        onDestroy: () => {
          const derived = compute(() => runAsUntracked(() => store.set(2)));
          expect(derived).toThrow(AtomUpdateError);
          expect(store()).toBe(1);
          store.set(0);
        },
      });
      store.destroy();
      expect(store()).toBe(0);
    });

    it('should not notify destroyed effects', () => {
      const store = atom<number>(1);

      const onDestroy = vi.fn();
      const fx = syncEffect(store, () => {}, { onDestroy });

      store.set(2);
      fx.destroy();

      expect(onDestroy).toHaveBeenCalledTimes(1);

      store.destroy();
      expect(onDestroy).toHaveBeenCalledTimes(1);

      store.destroy();
      expect(onDestroy).toHaveBeenCalledTimes(1);
    });
  });
});
