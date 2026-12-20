# `reactivity.ts`

## Purpose

This module implements the core reactive runtime of `@nrgyjs/core`: atom
creation, computed atoms, effects, and the runtime that propagates changes.

## Overview

This file defines the behavior of `atom()`, `compute()`, `effect()`,
`syncEffect()`, `combineAtoms()`, and helper APIs such as `isAtom()` and
`getAtomLabel()`. All higher-level parts of the package, including `Scope`,
MVC/MVVM, and adjacent integrations, rely on this runtime.

## Conceptual Architecture

The internal architecture is built from several layers:

1. A source node (`AtomNode`) stores state, version and graph links. The
   atom and its `withUpdates` clones share storage for the value, comparator
   and teardown callback. An edge to a previous input alone cannot retain
   this storage.
2. Computed nodes (`ComputedNode`) evaluate lazily and track dependencies
   through `RUNTIME.activeObserver`.
3. Effect nodes (`EffectNode`) subscribe to sources and are scheduled through
   synchronous or microtask schedulers.
4. `Runtime` manages batch state, the active observer, and three execution
   queues: sync, async, and microtask.
5. Helper APIs such as `combineAtoms()` and `isAtom()` are built on top of the
   low-level primitives.

This design supports lazy derivations, deterministic propagation, and explicit
control over deferred effects.

## Observer lifetime

An observed computation holds one indexed reverse link per dependency. When
its last reader leaves, the runtime disconnects the upstream chain. A retained
computed atom can validate its cached inputs on the next read and reconnect
on the next subscription. When a source is destroyed, detached readers
recognize the invalidated revision on demand, even across nested caches.
Reading a computed atom outside a tracked context
does not register a permanent observer.

An observed computation receives invalidations through its live links.
When a later write leaves a successful result valid, the next untracked
read marks that cache as live. With at least two effects attached to the
computation, an untracked read of the cached result can do this in the
same epoch as the computation. Further reads skip epoch and observer checks.
A tracked read still records its dependency. An input change invalidates
the result, and losing the last reader restores validation on demand.
Failed computations remain eligible for retry, even in the same epoch.

A detached read checks shared inputs once per write epoch. In the absence
of a reset, the first changed input invalidates the path back to the reader.
The first ten descents use bounded recursion. The iterative walk handles
longer paths. After destruction the walk inspects every relevant input
because another branch can invalidate the cached value used for equality.

During propagation, a computed revision without an order snapshot needs
only a stale flag and a change epoch. Marked revisions still go through
the full ordering logic. Both paths finish invalidation before delivery.

A computation can read an atom both directly and through another
computation. If these two readers each have a single consumer, the
runtime can mark both in read order and continue from the downstream
reader. An independent subscriber on either reader requires the general
traversal.

When a selected input becomes active, the runtime can reuse a successful
read from the current write epoch once the reverse links are in place.
Removing the last reader restores lazy validation. Failed reads still
retry on the next access.

When the graph and its read order stay stable, repeated writes to an atom
can reuse the breadth-first order of its consumers. If every list on the
route has one slot and the chain ends in a single effect, the runtime
invalidates the nodes in one pass. It stops at the first stale node.
A computation can still have several inputs. Each list along this path
has a single reader, so its position cannot change until another reader
attaches and invalidates the route.

Two paths can reach the same effect. For routes with branches the runtime
checks all computations first. A pending computation or a saved revision
position requires the regular traversal.

Outside `batch`, the atom must have a single direct reader. The route can
end in one effect, or it can consist of one computation shared by several
effects. For a shared computation the runtime checks and marks its effects
in one pass. If an effect is already pending or has been destroyed, the
runtime undoes only the marks made in this pass and resumes normal
propagation. Pending effects keep their queue positions. On success the
whole group is marked before the first callback.

The cache uses weak atom keys and holds at most 32,768 consumer references.
Normally a weak set indexes all lists up to 1,024 slots, including
the source. A larger table is discarded on any link change. An edit
during warmup can also discard write counters before any route is built.

If two consecutive edits to empty lists discard only counters and
each follows at least 16 writes after cooldown, the next table starts
with an empty weak index. Unrelated edits then preserve the counters.
Removing an atom’s last reader or destroying the atom deletes its own
warmup counter, even when other routes in the table remain valid.
This table indexes every list from the first route up to the same limit.
Attaching or removing a reader or reversing read order on an indexed
list still discards the table immediately. A failed route build restores
global invalidation on the next edit.

The common read path updates an existing input in place. Alternating reads
of two inputs reuse their first positions in the current computation.
The first evaluation, retries and detached validation retain the full checks.

Each effect has one source because `effect()` combines array inputs first.
On the first tracked read, the effect node itself becomes the reverse link
in the source's observer list. It stores the source, slot index and
registration order. Later reads update the batch cursor without moving
the subscription. A pending initial call or a nested write can change
delivery order for the current queue without affecting the next write.

A subscription binds `destroy` to the effect node. The function works when
extracted from the handle. Before calling `onDestroy`, the runtime removes
the link and clears the node's references to the source, scheduler and
callbacks, even when the caller keeps the function.

For compatibility with 2.0, a live computation can receive one last
invalidation from a plain atom in the previous branch. These links are
discarded on a subsequent branch switch or after the last unsubscribe.
Use pure computations and avoid relying on redundant notifications.

When a reader observes a new input revision, it gets a fresh position in
notification order. Adjacent slots may still have old positions if a deferred
effect skipped a write. A later attachment can trigger a sort, so those
positions must reflect the actual read order.
The first out-of-order read invalidates cached routes through the list.
Later reads still update their positions while the list awaits sorting.

On a branch switch, the reader remembers the most recent group of removed
inputs by revision and read position. A subscription can also see a switch
before the reader has a reverse link. This includes a new subscription when
both the reader and the previous plain atom are disconnected. An unobserved computation
without a saved path cannot date a change until its next read, so the
runtime skips that path.

Older plain atoms can still affect delivery after several switches or a
new subscription. A weak index stores a number for each such pair of reader
and unchanged atom revision. When the last reader leaves, the runtime
removes the links and drops the recent group. Only the weak positions can
survive disconnection. Neither key keeps the other alive. The index can
grow while both keys remain live. Resetting the computation clears its index.

A batch records writes to these revisions in chronological order, starting
with the first such write. For each scheduled reader the first matching
revision suffices. The runtime discards the list before resuming delivery,
including when the action throws. Returning to an unchanged input restores
its position. A new revision gets a fresh position.

When a switch marks an intermediate computation, the last reader to leave
saves its input revisions and numeric read positions. That reader can be a
temporary subscription which remains active after the switch.
The snapshot belongs to the revision that the reader observed.
No saved path references a producer, its value, or its callbacks. Unmarked
computations skip this step. The snapshot follows current
inputs only. Copying earlier snapshots every time a reader is replaced
would retain a growing chain of discarded positions. When a write already
consumed a former position, the snapshot keeps just the first change time
and its read order. This prevents the next batch from reusing that position.

Outside a batch, a write to a marked atom can reach an effect through a
longer path than on its first read. If several effects are ready, the runtime
compares their current paths and the former direct reads of that atom only.
It shares the traversal across siblings and clears the temporary positions
before scheduling. Other detached paths do not establish a priority for
this write. This comparison does not move effects already in the deferred
queue. When callbacks depend on each other, coordinate them explicitly or
combine their inputs into a single effect.

Within a `batch`, a write to a former input can give an effect an earlier
position only if a live input schedules it. The runtime compares the first
write, then the distance from that write, then read order at the first fork.
The runtime ranks inputs before readers on an explicit stack. Effects reached
by one write share temporary positions on live computations. The runtime
clears these positions before any callback or subsequent write, even in the
same batch. A former atom written first can settle the order immediately.
The runtime follows a short, linear snapshot using only its read positions.
For siblings that share a former chain, the runtime reuses the last path
found during this write. Each reader adds its own final position.
At a fork or after 128 edges it uses a map to visit each remaining revision
once and to stop at cycles. The threshold limits work on the shortcut and
does not limit the length of a supported path.

A change before the batch
expires the saved position, even if a detached computation is first read
after an unrelated write inside the batch. To check for expiration, the
runtime can scan one fork with short linear branches without allocating
a set. All branches share a budget of 128 steps. At a nested fork or
when the budget runs out, a `Set` tracks visited edges.

An earlier change to a shared computation cannot consume a position that
a reader acquired later. When a cached branch returns, the first change
recorded for its previous inputs still determines its place in the batch.
A stable intermediate computation can hide a former branch farther upstream.
The search follows these inputs without evaluating them. Even a single
write can reach two effects by routes of different lengths, so the ordered
queue compares paths within the same write as well.

A subscription created before the first write keeps its initial delivery
ahead of that write, even if a preceding lazy read enabled batch ordering.

Ordinary batches with no marked writes use the usual queues. For two pending
effects one comparison suffices. The runtime removes both before resuming
the schedulers. A write exclusively to a removed path does not schedule a
reader. Older branches and repeated changes to a shared graph can still
differ from 2.0.0, which kept obsolete links until the next write.

A computation keeps distinct inputs in read order at the front of its list.
If the order changes, it swaps the matching edge with the next unread one.
Only the unread suffix needs pruning. A selector and its computed branch
can be read repeatedly without searching the unread suffix. A displaced
input stays available until the computation finishes because a later read
may still need it. When adding an input, the runtime builds a lookup map
if the computation has already read 16 distinct inputs in this pass or
the list already holds 24 edges. A short branch switch can temporarily
keep both displaced and retired edges in the suffix. Counting reads avoids
indexing that temporary growth. The limit on list length bounds linear
searches even when each new input is inserted near the front. The runtime
releases the map when at most four edges remain. Reentrant writes use
their own worklists.

A detached chain can reuse a saved ordering snapshot for a single input
when its revision and read order still match and the node has no earlier
positions to include. The snapshot contains only the revision and position.
It keeps no link to the previous source.

A change follows a chain of single observers directly. It can also pass
through two computed branches if their only reader is the same computation.
The runtime marks both branches and their join stale before continuing.

A direct effect and a computation with a single effect can share a source
without requiring temporary worklists. The runtime marks the derived effect
before scheduling the direct one. A nested write from the direct callback
cannot enqueue the derived effect twice, and unsubscribing can still cancel
the pending delivery.

Each observer list counts all attached readers in `live`. In `flags`,
each attached effect contributes two and the low bit indicates that the
list needs sorting. The runtime counts an effect once on attachment,
before activating upstream inputs, and removes its contribution on
detachment. These counts identify lists that contain only effects.

For other forks, `nextList` temporarily links lists containing computations
into a breadth-first queue. The first visit marks a computation stale and
collects its effects in notification order. Later visits skip it. Lists
containing only effects need no further traversal. The runtime clears the
temporary links before callbacks run, even if traversal fails.

Outside a batch, pending effects form a separate snapshot for delivery.
An earlier callback can unsubscribe a sibling, compact the live list or
start a nested write without disturbing the remaining delivery order.

Inside a `batch`, direct effects of the written atom go straight to the
batch queue or a paused scheduler in list order. If these are the only
readers, the runtime needs no temporary queue. Effects on computations
wait for traversal to finish so that all affected revision positions are
known. Direct effects compare value versions without allocating input
markers.

For a group of direct effects, the observer slots are the effect nodes.
The runtime remembers the last such group scheduled in the current batch.
A second write can skip the group while all schedulers are paused and no
reader has attached or read again. Removing readers only narrows the group.
A computed reader forces ordinary traversal. The outer batch clears the
reference before delivery resumes, even on failure.

Removing the last element of a packed group needs only a pop. Every other
reader keeps its position. A sparse tail still goes through the usual
compaction check.

Both getters check the expected input slot first. A match reactivates the
edge and contributes to the dependency mask on every pass. Consecutive
reads of the same input need no further lookup.
Only a new revision changes the reader's position in the source list.
For a selector and two alternatives only the third slot remains to check
after the first two.

If the only unread input is a plain atom that remains connected at the
same revision, it keeps the last slot and contributes to the dependency
mask on every evaluation. The runtime records the branch switch the first
time the computation skips this input. A write to the previous atom can
still invalidate the computation once. A changed revision, a detached
link or a computed input requires the usual cleanup.

Teardown detaches the source's observer list and sets every former slot
index to `-1` before the first callback. If a callback resubscribes and
then removes an old sibling, the old index cannot remove a new reader.
An effect with a pending final value loses its reverse link but keeps
the scheduled delivery.

Each teardown uses a local stack and processes descendants in depth-first
order, even if a callback destroys another source. Updating a chain still
calls user computations synchronously. Its maximum depth depends on the
JS engine and the stack used by each computation.

For packed lists of up to 32 slots, insertion sort restores order and
updates moved indices in one pass. Larger or sparse lists use a general
sort followed by compaction and a separate index pass.

Computed readers of one revision share a marker recording when and how it first
changed. For example, a write to one input followed by destruction of
another clears the computation's own cache. Its readers still see the
first event, an ordinary write, regardless of subsequent read order.
No change log or list of detached readers is needed.

Every reset in a teardown cascade advances the runtime epoch before
callbacks run. A detached parent read by an earlier callback must see a
later reset, including when a new subscription is created during teardown.

Retrying a failed computation can produce another error without an input
write. Direct readers receive the latest error. A parent that handled the
error keeps its fallback cached until the inputs change. A successful
retry marks the previous revision as changed, even before the first write.
A detached parent can then validate its cache on the next epoch.

Retrying from another node in a temporary cycle can disconnect a reader
from the input that resolves the cycle. The runtime checks active failed
paths during nested retries. It can reuse the existing error
and forward invalidation from independent inputs over temporary links.
These links preserve the distance from each input, so a shorter path
still delivers first. They contain no user callbacks or cached results.
Each retry skips links from earlier attempts, and the next successful
read removes them.

The getter binds the computation as its receiver so it passes no extra
arguments through deep calls. Detached readers combine the masks of
direct and indirect inputs, including retired inputs that can still
invalidate an active child. Each source sets one bit in each half of a
32-bit mask. A write can affect the reader only if both bits are present.
The runtime stores the last 32 write masks in a ring without references to
sources. For longer intervals it also records the most recent write that
consumed an atom revision for each of the 16 low bits. Further writes to
that atom have no new readers until another tracked read creates a revision.

A detached reader with one input may skip validation after a long interval
if no matching bit was written and the path below that input is a plain
chain. The runtime checks up to 32 computed nodes for a single input and
no former positions, then caches the result on the input revision. Its
replacement discards the proof. Advancing a child's validation epoch can
expire a former position used by batch delivery, so other paths retain
exact checks. A reset always requires checking the actual revisions.
Validation walks the graph iteratively without retaining a path after it
returns. Source teardown requires checking all inputs to avoid applying
an equality function to a cleared value. A successful read after an error
rebuilds the mask.

Removing the last slot shortens the list immediately. For other positions,
a packed list of up to 16 slots shifts later entries and updates their
reverse indices. Otherwise the runtime clears the slot immediately.

Removing an effect before the last slot of a list longer than 16 slots
triggers compaction when at most half the slots remain occupied. For other
removals, the threshold is one half when at most 32 readers remain and
one quarter otherwise.

If all gaps are at the front, the runtime copies the dense suffix into a
new array. Otherwise it skips holes while copying in place. Both paths
preserve delivery order and repair reverse indices. The last reader always
occupies the only remaining slot. Removing it leaves an empty list so a
later subscription can distinguish a detached computation from one that
was never observed.

When that reader leaves a computation with a single fully read input and
no order history to save, the runtime detaches the input directly. The
computation keeps its forward edge to validate the cache on a later read.
The runtime clears the live cache flag. It continues upstream only when
the input is itself a computation that just lost its last reader.
Branch history and unused inputs still require the full traversal. All
reverse links for this subscription are gone before `onDestroy` runs.

## Errors during delivery and teardown

When an effect's `onError` throws, the runtime finishes scheduling pending
siblings. At the end of a `batch` it resumes all three queues. An explicit
`runEffects()` flushes all three queues even if an earlier one fails.
The caller receives the first exception. If the batch action also failed,
its exception takes precedence. Deferred effects still run in a microtask
unless the caller flushes them explicitly.

If synchronous registration throws before returning a subscription, the
runtime disconnects that effect and runs its teardown. An exception from
teardown cannot replace the registration error.

If an effect's `onDestroy` throws during `atom.destroy()`, the runtime
finishes the cascade and calls the atom's own `onDestroy`. This callback
can still write a final value. The runtime then marks the atom as destroyed
and rethrows the first exception. Further writes and repeated calls to
`destroy()` leave the atom unchanged.

## Public API Description

### `atom<T>(initialValue, options?): SourceAtom<T>`

- `initialValue`: initial source value.
- `options`: `label`, `equal`, and `onDestroy`.
- Returns a writable atom with `set`, `update`, `mutate`, `destroy`, and
  `withUpdates`.

### `compute<T>(computation, options?): Atom<T>`

- `computation`: pure function deriving a value from other atoms.
- `options`: `label` and `equal`.
- Returns a read-only computed atom.

### `effect(source, callback, options?): EffectSubscription`

- `source`: one atom or a list of atoms.
- `callback`: change handler.
- `options`: scheduling and error-handling options.
- Creates an asynchronous effect and returns a subscription with `destroy()`.

### `syncEffect(source, callback, options?): EffectSubscription`

- Equivalent to `effect()`, but scheduled synchronously inside the runtime.

### `combineAtoms<TValues>(sources): Atom<TValues>`

- Accepts a tuple of atoms.
- Returns a computed atom that reads all source values.

### `isAtom(value): boolean`

- Checks whether a value implements the Atom API contract.

### `getAtomLabel(source): string | undefined`

- Returns the atom label, if one was assigned.

## Usage Examples

```ts
import { atom, compute, effect } from '@nrgyjs/core';

const price = atom(10);
const quantity = atom(2);
const total = compute(() => price() * quantity(), { label: 'total' });

const subscription = effect(total, (value) => {
  console.log('Total:', value);
});

price.set(12);
subscription.destroy();
```

```ts
import { atom, combineAtoms } from '@nrgyjs/core';

const first = atom('A');
const second = atom('B');
const both = combineAtoms([first, second]);

console.log(both()); // ['A', 'B']
```

