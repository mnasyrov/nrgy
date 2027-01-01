---
description: Install @nrgyjs/core, edit a live counter, derive values with compute and connect a controller to a React component.
---

# Quick Start

## Installation

The first two examples need only the core package. Run this in your project directory.

```sh
npm install @nrgyjs/core
```

Save the first example as `counter.mjs` and run `node counter.mjs`.
You can also edit and run it on this page.

## Mental Model

Nrgy.js has two main layers:

1. A reactive runtime built around `atom()`, `compute()`, and `effect()`.
2. A controller layer for keeping business logic outside of UI components.

You can use the reactive layer on its own, or build controllers and view
models on top of it.

## First Reactive Example

```js [counter.mjs]
import { atom, compute, syncEffect } from '@nrgyjs/core';

const count = atom(0);
const doubled = compute(() => count() * 2);
const sub = syncEffect(doubled, value => console.log(value));

count.set(1);
count.set(2);
sub.destroy();
```

The console prints **0**, **2**, then **4**. The atom holds the count and
`compute` doubles it. `syncEffect` delivers the initial value immediately
and runs after each write. Finally, `sub.destroy()` cancels the subscription.

The regular `effect` schedules its callback asynchronously. Destroying the
subscription immediately cancels the pending callback. Keep it alive until
the work finishes or use `syncEffect` for synchronous delivery.

## First Controller Example

```ts
import { declareController, readonlyAtom } from '@nrgyjs/core';

export const CounterController = declareController(({ scope }) => {
  const count = scope.atom(0, { label: 'count' });

  return {
    state: {
      count: readonlyAtom(count),
    },
    increase: () => count.update((value) => value + 1),
    decrease: () => count.update((value) => value - 1),
  };
});

const controller = new CounterController();

controller.increase();
console.log(controller.state.count());

controller.destroy();
```

After `increase()` the console prints **1**.

- `scope` owns resources created by controller logic.
- The controller exposes read-only state and two actions to the UI.
- `destroy()` makes lifecycle explicit.

## Using It in React

In a React 18 or newer project, install the integration and use the
`CounterController` from the previous example.

```sh
npm install @nrgyjs/react
```

```tsx
import React from 'react';
import { useAtom, useController } from '@nrgyjs/react';

function CounterScreen() {
  const controller = useController(CounterController);
  const count = useAtom(controller.state.count);

  return (
    <button onClick={controller.increase}>
      Count: {count}
    </button>
  );
}
```

## Recommended Learning Path

1. Learn [Core](./core/README.md) primitives.
2. Understand [Architecture](./architecture/README.md).
3. Move to [MVVM and Controllers](./mvvm/README.md).
4. Use [Integrations](./integrations/README.md) and
   [Recipes](./recipes/README.md) for production code.
