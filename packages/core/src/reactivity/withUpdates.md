# `withUpdates.ts`

## Named updates

Use `withUpdates(source, actions)` to expose a small set of named updates.
Each action receives the current value followed by its arguments and returns
the next value. The matching function in `updates` takes just those arguments
and returns `void`. It can be passed to a consumer as a callback.

```ts
import { atom, withUpdates } from '@nrgyjs/core';

const source = atom(1);
const count = withUpdates(source, {
  add: (value, by: number) => value + by,
  reset: () => 0,
});
const { add } = count.updates;
add(3);
console.log(source(), count()); // 4 4
count.destroy();
```

Each call creates a separate wrapper and a fresh action set. The input
keeps its existing properties. The wrappers share a graph node, value,
equality function and lifetime. Destroying either stops further actions
through both. Updates follow the runtime's write guards, including the
restriction on writes inside `compute()`.

The helper delegates to the source method. A source created by 2.0 keeps
the write and destruction rules of that runtime. Use a single instance
of core for atoms, computations and effects that share a dependency graph.
