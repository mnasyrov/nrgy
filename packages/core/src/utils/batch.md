# `batch.ts`

## Purpose

This module provides `batch()`, which groups multiple reactive changes into a
single execution unit.

## Overview

When multiple atoms need to be updated inside one action, `batch()` defers
effect execution until the callback completes. This avoids transient states and
redundant observer notifications.

## Conceptual Architecture

`batch()` is a thin public wrapper around `RUNTIME.batch()`. During execution,
the runtime temporarily pauses sync, async, and microtask queues, then resumes
them after the action is finished.

## Public API Description

### `batch<T>(action: () => T): T`

- `action`: function that performs several updates.
- Returns the result of `action`.
- Guarantees deferred reactive effect execution until the batch block ends.

### Notification order

Nested batches share the outer batch. Writes are immediately readable.
Effects wait until the outer action exits, even if it throws. Changes are
not rolled back. Synchronous effects resume first. Deferred effects run
when their queue drains, either automatically or via `runEffects()` after
the batch.

- Within each queue, pending effects keep their place. Repeated writes
  coalesce until delivery. The effect reads the current value when it runs.
  A callback can cancel a pending effect or make another write.
- Independent writes schedule readers in the order of the writes. When
  one write adds several direct subscribers of the same atom to a queue,
  they enter in subscription order, before derived readers added by that
  write. An initial call already in the queue keeps its place. For example,
  if X is subscribed and a batch subscribes Y before writing to the atom,
  Y can run before X. The next write after the queue drains runs X before Y.
- After a branch switch, a disconnected path no longer confers priority.
  A plain atom from the previous branch may remain connected for one more
  write.

The relative order of effects on independent computed branches is
unspecified, even outside `batch()`. For example, suppose X and Y both
derive from the same atom. If X loses its last subscriber and reconnects
while Y stays active, the next write can deliver Y first. Reading X before
Y inside a batch gives X no priority on the next write.

Compared with 2.0.0, a different callback can run first and cancel a
pending subscription or write a new value. In the latter case the pending
effect receives the latest value and skips the intermediate one. The order
of `onDestroy` callbacks across branches can also change. If operations
must run in sequence, use a single effect or coordinate them explicitly.

## Usage Examples

```ts
import { atom, batch, effect } from '@nrgyjs/core';

const a = atom(1);
const b = atom(2);

effect([a, b], ([x, y]) => {
  console.log(x + y);
});

batch(() => {
  a.set(10);
  b.set(20);
});
```

