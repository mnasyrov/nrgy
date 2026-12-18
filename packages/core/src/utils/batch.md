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
- With unchanged dependencies, independent writes are delivered in the
  order they first scheduled their readers. For a single write, direct
  subscriptions to that atom run in subscription order before derived
  readers in the same queue.
- After a branch switch, an earlier read of a former input can affect
  priority. The exact relative order of independent dynamic branches is
  unspecified. If one operation must precede another, use a single effect
  or coordinate the operations explicitly.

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

