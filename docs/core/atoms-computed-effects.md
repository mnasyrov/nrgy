# Atoms, Computed, and Effects

## Purpose

This page documents the three primitives you will use most often in Nrgy.js.

## Atom

An `atom()` stores mutable reactive state.

```ts
import { atom } from '@nrgyjs/core';

const userName = atom('Alice', { label: 'userName' });

userName.set('Bob');
userName.update((value) => value.trim());
```

You can also customize equality and cleanup behavior:

```ts
import { atom } from '@nrgyjs/core';

const user = atom(
  { id: '1', name: 'Alice' },
  {
    equal: (a, b) => a.id === b.id && a.name === b.name,
    onDestroy: () => {
      console.log('user atom destroyed');
    },
  },
);
```

Important properties:

- Read the current value with `a()` or, starting in 2.1, `a.get()`.
- A source atom exposes `set()`, `update()`, `mutate()`, and `destroy()`.
- `withUpdates()` lets you define named update helpers on top of the atom.
- `atom()` and `compute()` use `Object.is` by default. Set `equal` to supply
  a different comparison. Objects are compared by reference by default.
- Cleanup can be attached through `onDestroy`.

Use an atom for state that changes over time and must be observed by other
parts of the system.

If several updates form a stable API, `withUpdates()` can make them explicit:

```ts
const count = atom(0).withUpdates({
  increase: (value, step: number = 1) => value + step,
  decrease: (value, step: number = 1) => value - step,
});

count.updates.increase();
count.updates.decrease(2);
```

Starting in 2.1 you can also call the standalone function. It returns a
view with its own actions. Both the view and the original atom read and
update the same value and share their lifetime.

```ts
import { atom, withUpdates } from '@nrgyjs/core';

const source = atom(2);
const counter = withUpdates(source, {
  add: (value, by: number) => value + by,
});

counter.updates.add(3);
counter.get(); // 5
source(); // 5
```

### Migrating reads to `get()`

Existing calls keep working in 2.1. Both forms read the same reactive value.
You can also extract the method and call it later.

```ts
const read = count.get;
count.set(5);
read(); // 5
```

Update the package that creates the atom before switching its callers to
`get()`. Atoms created by 2.0 lack this method. Keep using `a()` for inputs
that can still come from 2.0. When writing a test double for `Atom<T>`,
provide both forms or use `atom()` to create it.

In 2.1, `get` is an enumerable own property. If you copy atom methods with
`Object.assign` or spread syntax, check for an existing `get` in the target.

## Compute

`compute()` creates a derived atom from other atoms.

```ts
import { atom, compute } from '@nrgyjs/core';

const price = atom(100);
const quantity = atom(2);
const total = compute(() => price.get() * quantity(), { label: 'total' });
total.get(); // 200
```

`compute()` uses dynamic dependency tracking. It subscribes to the atoms that
are actually read while the computation runs.

```ts
const mode = atom<'price' | 'quantity'>('price');
const selected = compute(() => {
  return mode() === 'price' ? price() : quantity();
});
```

In this example, the active dependency can change between runs. That is why the
computation must stay pure and deterministic.

### What equality controls

For an atom, an equal result from `set()` or `update()` leaves the previous
value in place and does not trigger an update. Use a new object for changed
data, or call `mutate()` to signal an in-place edit explicitly.

For a computed value, `equal` compares the result **after** evaluation.
When it returns true, the previous value and version are kept. Direct
effects see no value change. A downstream computation can still run.
For example, `compute(() => count() % 2)` keeps its value when the count
goes from 1 to 3. Do not rely on a particular number of evaluations.

Rules for computed expressions:

- Keep them pure.
- Do not write to atoms inside a computation.
- Keep them fast.
- Avoid heavy sorting or large transformations if the result can be cached in a
  different layer.

### Writes inside `compute()`

`runAsUntracked()` suspends dependency tracking for the current observer
while its callback runs synchronously. Even nested calls preserve the write
restriction inside `compute()`. A write to a live atom throws `AtomUpdateError`.

If a computation used `runAsUntracked(() => target.set(value))`, return
`value` from the computation and move the write into an event handler or
a separate effect. Outside a computation, `runAsUntracked()` allows writes.
Use `syncEffect()` when the target must update synchronously.

```ts
import { atom, compute, syncEffect } from '@nrgyjs/core';

const count = atom(1);
const doubled = compute(() => count() * 2);
const target = atom(0);
const subscription = syncEffect(doubled, (value) => target.set(value));

count.set(2);
target(); // 4
```

Call `subscription.destroy()` when the effect is no longer needed.

Why state writes are forbidden inside `compute()`:

- it breaks the separation between derivation and effects
- it can create unstable or cyclic update graphs
- it makes dependency tracking harder to reason about
- it turns a pure read phase into hidden workflow execution

## Effect

`effect()` reacts to changes in atoms or computed atoms.

```ts
import { atom, effect } from '@nrgyjs/core';

const count = atom(0);

const subscription = effect(count, (value) => {
  console.log('Count changed:', value);
});

count.set(1);
subscription.destroy();
```

By default, `effect()` is deferred. `syncEffect()` runs in the synchronous
queue.

```ts
import { atom, effect, syncEffect } from '@nrgyjs/core';

const value = atom(0);

effect(value, (next) => {
  console.log('deferred', next);
});

syncEffect(value, (next) => {
  console.log('sync', next);
});

value.set(1);
```

Use `effect()` for:

- logging
- synchronization with external systems
- triggering async work
- updating UI adapters

Use `syncEffect()` only when you need synchronous observation and clearly
understand the ordering requirements.

Execution model:

- creating an effect usually triggers an initial run so the subscriber sees the
  current value
- `effect()` is usually observed after the current synchronous update flow
- `syncEffect()` reacts in the synchronous queue
- batched updates let deferred effects observe the final consistent state
- the first effect run is part of subscription setup unless effect options say
  otherwise

## Reading Guidelines

Ask these questions when choosing a primitive:

- Is this mutable state? Use `atom()`.
- Is this a pure derivation? Use `compute()`.
- Is this a reaction with side effects? Use `effect()`.

## Common Mistakes

- Writing state from inside `compute()`.
- Treating `compute()` as a place for async workflows.
- Keeping large objects alive without destruction strategy.
- Using effects as a replacement for domain modeling.
- Using `syncEffect()` by default without real ordering requirements.
- Encoding too much workflow directly in UI code instead of controllers.
