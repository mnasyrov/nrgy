# Migration

## Upgrading from @nrgyjs/* 2.0 to 2.1

If you already use `@nrgyjs/*`, keep your imports, `count()` reads and
`count.withUpdates(actions)` calls. The new `withUpdates(count, actions)`
function is useful when you define actions separately. It returns a view of
the same source. Destroying the view also ends the source's lifetime.

```ts
import { atom, batch, compute, withUpdates } from '@nrgyjs/core';

const count = atom(1);
const { set } = count;
const counter = withUpdates(count, {
  add: (value, by: number) => value + by,
});
const { add } = counter.updates;
const doubled = compute(() => count() * 2);

batch(() => {
  set(2);
  add(3);
  console.log(doubled()); // 10
});

console.log(count(), counter()); // 5 5
counter.destroy();
```

### What to check in your application

1. **Dependencies.** You can upgrade `@nrgyjs/core` to 2.1.0 while keeping
   the 2.0.0 integrations. Run `npm ls @nrgyjs/core` and check that the atoms,
   computations and effects in each graph use a single copy of core.
   Both `@nrgyjs/react` and `@nrgyjs/ditox-react` require React 18 or later.
2. **Pure computations.** A `compute` callback can be skipped when its
   inputs keep their values. Move writes and external actions into handlers
   or effects. `runAsUntracked` disables dependency tracking. A write to a
   live atom from `compute`, even inside `runAsUntracked`, throws
   `AtomUpdateError` before the updater runs.
3. **Delivery order and errors.** Check final results after `batch` and
   explicit reads inside it. Avoid relying on the relative order of
   independent branches. If a synchronous subscriber throws, other pending
   subscribers can still receive the value before the caller sees the error.
   Cleanup also continues when a disposer fails.
4. **Teardown.** After `destroy()` completes, core skips updater functions
   and named actions. The `onDestroy()` handler can still write during
   teardown in 2.1. A later read sees the final write.

### Keeping a computation after teardown

In 2.1, destroying an input directly or through its scope releases
obsolete cached objects and errors in unsubscribed computations
even if the application keeps the getter. No extra `scope.add()` or read is
needed. The computation stays lazy.

For example, if a computation derives a large preview from a scoped atom,
you can keep the preview getter after `scope.destroy()`. The runtime drops
the obsolete cached preview without calculating a new one. References to
the preview held by your code still keep it alive. Garbage collection
determines when the memory is reclaimed.

An earlier write can require the old object for a custom `equal` comparison.
A valid result can therefore survive teardown. If a reset and a successful
retry after an error have the same revision timestamp, the reset takes
precedence. Do not rely on the old object's identity in that case.

When the last subscriber leaves a linear chain of computations that return
objects or functions, the chain can share cache storage on the source atom.
Unsubscribing does not trigger recomputation. If another subscriber still
reads an intermediate value, that part of the chain stays active.

### Upgrading from a release candidate

If you used RC4, upgrade the `@nrgyjs/*` packages you use to 2.1.0.
No application code changes are needed.

To test a release candidate, use the same candidate version for all
`@nrgyjs/*` packages in your application. The 2.0.0 integrations exclude
prerelease versions of core from their peer ranges.

If you tested 2.1.0-rc.0, replace `count.get()` with `count()`.
Pass `count` directly when a callback needs to read the value.

### Choosing between independent subscribers

In 2.1 a branch that stops reading an input and later reads it again can
reconnect behind branches that kept reading it. For example, if a dialog
and its nested popup both handle Escape, the last handler registered
may belong to the dialog. Choose the active popup first using the widget
hierarchy. Callback order does not express that priority, even outside
`batch`.

### Reading during teardown

In 2.0 the final call to `doubled()` below could still return `2`. In
2.1 it reflects the write inside `onDestroy()`. Reading the value later
does not restore subscriptions removed by the destruction.

```ts
import { atom, compute, type SourceAtom } from '@nrgyjs/core';

const source: SourceAtom<number> = atom(1, {
  onDestroy() {
    doubled(); // 2
    source.set(3);
  },
});
const doubled = compute(() => source() * 2);
source.destroy();
console.log(source(), doubled()); // 3 6
```

## Migrating from the monolithic nrgy package

This page explains how to migrate from the legacy `nrgy` package line, such as
`nrgy@0.0.46`, to the current `@nrgyjs/*` package structure and API.

## What Changed in the New Version

The migration is not only about renamed imports. The package model and the
preferred architecture both changed.

Main changes:

- the old monolithic `nrgy` package was split into scoped packages:
  `@nrgyjs/core`, `@nrgyjs/react`, `@nrgyjs/ditox`,
  `@nrgyjs/ditox-react`, `@nrgyjs/rxjs`, and `@nrgyjs/rx-effects`
- MVC/MVVM APIs now live primarily in `@nrgyjs/core` and `@nrgyjs/react`
- the preferred model is clearer controller or view-model driven logic with
  explicit lifecycle and cleanup
- old store-oriented and effect-state oriented patterns are no longer the
  preferred direction for new code

From `nrgy@0.0.46`, the most visible migration step is package splitting:

- `nrgy` -> `@nrgyjs/core`
- `nrgy/react` and `nrgy/mvc-react` -> `@nrgyjs/react`
- `nrgy/ditox` -> `@nrgyjs/ditox`
- `nrgy/ditox-react` -> `@nrgyjs/ditox-react`
- `nrgy/rxjs` -> `@nrgyjs/rxjs`
- `nrgy/rx-effects` -> `@nrgyjs/rx-effects`

The old package also exposed entry points that do not have a direct modern
equivalent as first-class recommendations:

- `nrgy/store`
- `nrgy/rxjs-react`
- older signal-oriented helpers from the monolith

## Import Mapping

| Old import | New import |
| --- | --- |
| `nrgy` | `@nrgyjs/core` |
| `nrgy/mvc` | `@nrgyjs/core` |
| `nrgy/react` | `@nrgyjs/react` |
| `nrgy/mvc-react` | `@nrgyjs/react` |
| `nrgy/ditox` | `@nrgyjs/ditox` |
| `nrgy/ditox-react` | `@nrgyjs/ditox-react` |
| `nrgy/rxjs` | `@nrgyjs/rxjs` |
| `nrgy/rx-effects` | `@nrgyjs/rx-effects` |
| `nrgy/store` | no direct package replacement; rewrite to `@nrgyjs/core` primitives |
| `nrgy/rxjs-react` | no direct package replacement; use `@nrgyjs/react` and `@nrgyjs/rxjs` deliberately |

## Which Concepts Are Legacy

The following concepts should be treated as legacy when migrating older code:

- store-first state organization through `nrgy/store`
- `declareStore`, `createStore`, `createStoreUpdates`, `declareStateUpdates`
- old effect-state patterns that are no longer recommended
- older MVC-specific shapes that do not match the current preferred
  controller or view-model architecture
- `rxjs-react` as a dedicated integration path from the monolithic package
- `rx-effects` as a less relevant integration for most teams

There are also API-level clues in `nrgy@0.0.46` itself:

- `nrgy/store` already contained deprecated helpers such as
  `pipeStateMutations`
- the old monolith exposed `signal`, `signalChanges`, `mixSignals`, and other
  signal-first utilities that are not the center of the current product docs

## What Not To Write in New Code

Avoid these patterns in new code:

- new store-based state layers using `declareStore` and related APIs
- new effect-state style abstractions if the same workflow can be expressed with
  atoms, effects, scopes, controllers, or view models
- new code that mixes UI lifecycle and business lifecycle implicitly
- new code built around the old monolithic package structure
- new investment into `rx-effects` unless you are maintaining an existing
  integration

Prefer these patterns instead:

- `atom`, `compute`, `effect`, `scope`, and `batch` from `@nrgyjs/core`
- `declareController()` for business logic boundaries
- `declareViewModel()` for UI-facing contracts
- `@nrgyjs/react` for React bindings
- `@nrgyjs/ditox` and `@nrgyjs/ditox-react` for DI

## Concept Mapping

| Old concept | Recommended modern pattern |
| --- | --- |
| monolithic `nrgy` package | scoped `@nrgyjs/*` packages by responsibility |
| `nrgy/store` | atoms, computed atoms, effects, scopes, controllers, and view models |
| `declareStore` and store update helpers | `atom()`, `compute()`, `batch()`, and controller or view-model actions |
| custom state update collections | `atom.withUpdates()` for named atom-level updates |
| effect-state style abstractions | plain atoms plus explicit actions and effects |
| UI-owned business logic | controller or view-model owned feature logic |
| implicit resource ownership | explicit scopes and `destroy()` |
| `rxjs-react` specific hooks | `@nrgyjs/react` for UI binding and `@nrgyjs/rxjs` only where stream bridging is really needed |
| heavy investment into `rx-effects` | treat as legacy-oriented unless maintaining existing code |

## How To Rewrite Old Code

### Old controller imports

If old code imports from the monolith:

```ts
import { declareController } from 'nrgy/mvc';
import { useController } from 'nrgy/mvc-react';
```

move to:

```ts
import { declareController } from '@nrgyjs/core';
import { useController } from '@nrgyjs/react';
```

### Old store-based state

If old code uses store-based APIs from `nrgy/store`, prefer rewriting the state
as:

- atoms for mutable state
- computed atoms for derivations
- effects for reactions
- a controller or view model as the feature boundary
- `atom.withUpdates()` when you want explicit named updates on top of atom state

This is not a one-to-one mechanical rename. It is usually a structural rewrite
from store-first modeling to explicit reactive state and lifecycle ownership.

For example, store update helpers can often be rewritten into named atom
updates:

```ts
const count = atom(0).withUpdates({
  increase: (value, step: number = 1) => value + step,
  decrease: (value, step: number = 1) => value - step,
});

count.updates.increase();
count.updates.decrease(2);
```

### Old effect-state patterns

If old code uses effect-state style patterns, migrate them toward:

- plain atoms for state
- controller or view-model actions for workflow steps
- effects only where real side effects are needed

The key idea is to make writes, derivations, and cleanup explicit instead of
embedding them into custom effect-state layers.

### Old shared screen logic

If old code keeps screen logic directly in React components, move it toward:

- a controller when the logic is mainly business-oriented
- a view model when the contract is primarily UI-facing

### Old DI wiring

If old code wires services implicitly or through globals, move it toward:

- `withContainer()`
- `withInjections()`
- `applyInjections()`
- `DitoxNrgyExtension` in React applications

## Migration Checklist

1. Replace monolithic `nrgy/*` imports with the corresponding `@nrgyjs/*`
   packages.
2. Identify usages of `nrgy/store` and plan a rewrite to atoms, effects,
   controllers, or view models.
3. Move business logic out of React components into controllers or view models.
4. Replace implicit resource ownership with explicit scopes and `destroy()`.
5. Review long-lived state and add cleanup strategy where needed.
6. Separate feature params from injected services.
7. Move DI wiring to `@nrgyjs/ditox` and `@nrgyjs/ditox-react`.
8. Treat `rx-effects` integrations as legacy-oriented unless they are already in
   production and need maintenance.
