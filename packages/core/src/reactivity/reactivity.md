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
   through `RUNTIME.activeObserver`. When an untracked read or an effect
   temporarily replaces the observer, `RUNTIME.hasOuterComputation` keeps
   the enclosing computation's write restriction in force. The runtime
   restores both fields in `finally`.
3. Effect nodes (`EffectNode`) subscribe to sources and are scheduled through
   synchronous or microtask schedulers.
4. `Runtime` manages batch state, the active observer, and three execution
   queues: sync, async, and microtask.
5. Helper APIs such as `combineAtoms()` and `isAtom()` are built on top of the
   low-level primitives.

This design supports lazy derivations, deterministic propagation, and explicit
control over deferred effects.

## Observer lifetime

When a computation reads the same source in the same position again,
the reader checks the edge revision and whether the edge is still active.
If both match, only the read count and the input mask need updating.
The mask is rebuilt on every evaluation, including unchanged inputs.
A retired edge must be reactivated even if its revision still matches.
The reader accesses the graph node through the storage. The node itself
has no reference back to the stored value or callbacks.

An observed computation holds one indexed reverse link per dependency. When
its last reader leaves, the runtime disconnects the upstream chain.
It follows single-input nodes until another reader still needs an input.
Branches and nodes with unused dependencies use the general traversal,
which also removes obsolete inputs. A retained
computed atom can validate its cached inputs on the next read and reconnect
on the next subscription. When a source is destroyed, detached readers
recognize the invalidated revision on demand, even across nested caches.
Reading a computed atom outside a tracked context
does not register a permanent observer.

An observed computation receives invalidations through its live links.
After a successful recomputation with readers attached, the runtime can
reuse the result without checking the write epoch. A tracked read still
records its dependency, even when it adds a new input to the reader.
When a row repeatedly reads a few shared computations, the reader checks
the first four positions it has already visited. A match by identity can
reuse the existing edge. A new evaluation starts with an empty prefix,
so reordering inputs still updates their positions.
When a wide reader has an input index, registration can recognize a
repeat in the first three inputs before consulting the index. It only
checks those positions once all three have been read in this evaluation.
When an early lookup finds the source one slot ahead, the runtime
remembers the reader's numeric ID. A later miss for that reader can
check the next slot before consulting the index. Nested readers can
replace this hint without retaining a reader or changing the result. Only an exact match can reuse
that edge. Both positions are updated when the two inputs swap.
The index still handles other moves, repeats and new sources.
After the first five distinct inputs, a repeated computed read can use
the reader's own index. The order in which other effects subscribed to
the source has no bearing on this lookup. A failing input remains
tracked so the next read can retry it without an intervening write.
Losing the last reader restores validation on demand. An untracked read
of a result already checked in the current epoch can return immediately.
The next tracked read of that same value still registers the dependency,
even if both reads occur in the same computation.
Failed computations and failed equality checks remain eligible for retry
in the same epoch.

A detached read checks shared inputs once per write epoch. In the absence
of a reset, the first changed input invalidates the path back to the reader.
The first ten descents use bounded recursion. The iterative walk handles
longer paths. After destruction the walk inspects every relevant input
because another branch can invalidate the cached value used for equality.

Propagation marks each affected computation stale and records the change
epoch on its revision. Invalidation finishes before callbacks run.

A computation can read an atom both directly and through another
computation. If these two readers each have a single consumer, the
runtime can mark both in connection order and continue from the
downstream reader. An independent subscriber on either reader requires
the general traversal.

When a selected input becomes active, the runtime can reuse a successful
read from the current write epoch once the reverse links are in place.
Removing the last reader restores lazy validation. Failed reads still
retry on the next access.

While the connections stay stable, repeated writes to an atom can
reuse the breadth-first order of its consumers. If every list on the
route has one slot and the chain ends in a single effect, the runtime
invalidates the nodes in one pass. It stops at the first stale node.
A computation can still have several inputs. Each list along this path
has a single reader, so its position cannot change until another reader
attaches and invalidates the route.

Two paths can reach the same effect. For routes with branches the runtime
checks all computations first. If a computation is already stale or is
being evaluated, the runtime uses the regular traversal.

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
Attaching or removing a reader on an indexed list immediately discards
the table. Reading existing inputs in a different order leaves the route
intact. A failed route build restores global invalidation on the next edit.

The common read path updates an existing input in place. Alternating reads
of two inputs reuse their first positions in the current computation.
The first evaluation, retries and detached validation retain the full checks.

When a computation rereads a computed input after visiting 8 to 16 inputs,
the runtime also checks the midpoint of the visited prefix. An identity
match preserves the first occurrence of the dependency. A miss falls
through to the usual list or index lookup.

Each effect has one source because `effect()` combines array inputs first.
On the first tracked read, the effect node itself becomes the reverse link
in the source's observer list. It stores the source and slot index.
Later reads leave the subscription in place. A pending initial call or
a nested write can change delivery order for the current queue without
affecting the next write.

When a source is destroyed with only direct effects attached, one reverse
pass clears their indices and pushes them onto the teardown stack. Empty
slots are skipped. Popping the stack restores registration order. All links
are prepared before the first `onDestroy` callback.

While the effect is attached, its `source` field points to the source node.
Detaching the edge clears this field. A queued effect can still read a final
value through its separate `sourceAtom` reference. Cancelling the subscription
also cancels that delivery.

A subscription binds `destroy` to the effect node. The function works when
extracted from the handle. Before calling `onDestroy`, the runtime removes
the link and clears the node's references to the source, scheduler and
callbacks, even when the caller keeps the function.

For compatibility with 2.0, a live computation can receive one last
invalidation from a plain atom in the previous branch. These links are
discarded on a subsequent branch switch or after the last unsubscribe.
Use pure computations and avoid relying on redundant notifications.

Each source appends readers as they connect. Reading a new revision leaves
that order intact. When a computation loses its last subscriber and later
reconnects, its link follows the readers that stayed attached. Earlier
untracked reads give it no priority. The runtime maintains this order
without a global read counter or sorting.

Delivery follows the current observer lists in breadth-first order.
Within each scheduler, the first write that queues an effect determines
its place until delivery. Later writes can change the value the callback
will read. A callback can cancel a later subscription or write again while
another effect is pending.

Disconnecting a computed input removes its influence on future scheduling.
For example, suppose X switches from a computation over A to B, while Y
still reads A. If a batch writes A and then B, Y is queued first and can
cancel X before X runs. A plain atom that is still connected for one last
invalidation can queue its reader earlier. Once the link is gone, no
saved path can move the reader ahead of another pending effect.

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

A change follows a chain of single observers directly. It can also pass
through two computed branches if their only reader is the same computation.
The runtime marks both branches and their join stale before continuing.

A direct effect and a computation with a single effect can share a source
without requiring temporary worklists. The runtime marks the derived effect
before scheduling the direct one. A nested write from the direct callback
cannot enqueue the derived effect twice, and unsubscribing can still cancel
the pending delivery.

Each observer list counts all attached readers in `live` and direct
effects in `effects`. The runtime counts each effect once on attachment,
before activating upstream inputs, and decrements the count on removal.
When the counts match, the list contains only effects.

For other forks, `nextList` temporarily links lists containing computations
into a breadth-first queue. The first visit marks a computation stale and
collects its effects in notification order. Later visits skip it. Lists
containing only effects need no further traversal. The runtime clears the
temporary links before callbacks run, even if traversal fails.

At each list the runtime checks the live count and the effect count.
When every slot holds a computation, it visits the entries directly.
Lists with gaps or effects use the same queue and skip empty slots.
The next write checks the counts again, so removing or adding a reader
cannot leave a cached traversal mode behind.

If a list contains just one effect, queuing it completes effect collection
for that list.
A mixed list tracks how many computations remain, including stale ones.
After the last computation, traversal can stop if direct effects have
already been collected. A batch root still visits trailing direct effects.

Outside a batch, pending effects form a separate snapshot for delivery.
An earlier callback can unsubscribe a sibling, compact the live list or
start a nested write without disturbing the remaining delivery order.

When two effects occupy both slots and neither is pending, the runtime
can hold both references in local variables. It marks both effects
before scheduling either one. The first callback can still cancel the
second subscription. If the first `onError` throws, the runtime schedules
the second effect if it is still active, then rethrows the first error.

Inside a `batch`, direct effects enter the paused scheduler in list order.
A list of direct effects needs no temporary queue. Derived effects are
collected during traversal. Direct effects compare value versions without
allocating input markers.

For a group of direct effects, the observer slots are the effect nodes.
During a `batch` the runtime remembers the first two groups of pending
effects and the most recent other group. A write to a matching source
updates the version and invalidates the previous revision before skipping
propagation. Detached reads still see intermediate values. Removal only
narrows a group. Attaching a reader clears the matching reference. Computed
readers still require ordinary traversal. The outer batch clears all three
references before delivery resumes, even on failure.

Removing the last element of a packed group needs only a pop. Every other
reader keeps its position. A sparse tail still goes through the usual
compaction check.

Both getters try to reuse the expected input slot. A match reactivates the
edge and contributes to the dependency mask on every pass. Consecutive
reads of the same input need no further lookup.
For a selector and two alternatives only the third slot remains to check
after the first two.

The atom getter returns the value immediately when no observer is tracking
reads or when the atom is being destroyed. Effects register their single
edge separately. For a computed reader, only the distinct inputs already
read in this evaluation can count as duplicates. For example, reading
`a, b, a, b` uses two edges even when a previous branch left a third edge
in the list. Reading that previous branch again must reactivate its edge
and record its current revision.

Both plain and computed inputs can be appended directly once the reader
has consumed all previous inputs and ruled out a duplicate.
If any inputs remain unread, the runtime checks for a displaced input
before adding a new edge.
The getter has already checked the last two positions. An unindexed
reader only needs to search earlier positions. With an index a membership
test suffices.
A fresh list starts with space for up to 2 inputs on the tested V8
runtime. Its visible length is one until a distinct second input is
read. The runtime does not depend on how the engine allocates capacity.
A new edge joins the list immediately. If the computation is live, the
source is connected during the read, before the computation returns.

When a computed input matches the expected slot, the getter updates the
read count and dependency mask even if the revision is unchanged. This
keeps lazy validation correct after the last observer leaves. Only plain
atoms can be retired, so the getter can skip resetting that flag here.

When a detached reader with an input index shrinks to four or fewer inputs, it can discard the index and truncate the unused suffix once all those edges are disconnected. Expanding the reader registers the missing edges again.

If the only unread input is a plain atom that remains connected at the
same revision, it keeps the last slot and contributes to the dependency
mask on every evaluation. The runtime records the branch switch the first
time the computation skips this input. A write to the previous atom can
still invalidate the computation once. A changed revision, a detached
link or a computed input requires the usual cleanup.

When an atom from a previous branch is destroyed, a live
computation can remove its retired edge by slot. The last retired edge
moves into the gap and keeps its identity in the source index, if present. This
preserves the order of the active prefix. Removing a whole retired
suffix this way takes linear time. At four remaining inputs any index
is discarded. During evaluation, including an untracked call inside
a comparator, the suffix may still be changing, so the runtime checks
the whole suffix. It also does so for stale readers.

Teardown detaches the source's observer list and sets every former slot
index to `-1` before the first callback. If a callback resubscribes and
then removes an old sibling, the old index cannot remove a new reader.
An effect with a pending final value loses its reverse link but keeps
the scheduled delivery.

Each teardown uses a local stack and processes descendants in depth-first
order, even if a callback destroys another source. Siblings follow their
connection order, so reconnecting a branch can change which `onDestroy`
runs first. Updating a chain still calls user computations synchronously.
Its maximum depth depends on the JS engine and the stack used by each
computation.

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

A detached computation checks the first revision it read before scanning
the write history. If that input is an atom and the revision records a
write after the last check, the computation must run again. Another
reader may already have obtained a newer revision. A reset, a write
during evaluation or an unchanged first input still takes the general
validation path. The remaining inputs retain their original order.
A read inside `equal` uses only the current read prefix for this shortcut.
An unread input from the previous evaluation cannot trigger it.

A detached reader with one input may skip validation after a long interval
if no matching bit was written and the path below that input is a plain
chain. The runtime checks up to 32 computed nodes for a single input
and caches the result on the input revision. A new revision discards
this proof. Other paths and resets require exact checks.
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

When compacting a list with gaps, the runtime checks whether the first
slot is empty and the last `live` slots are all occupied. If so, those
slots contain every remaining reader. The runtime copies this suffix to a
new array without scanning the prefix. Otherwise it skips empty slots
while moving readers in place. Both paths preserve delivery order and
repair reverse indices. The last reader always occupies the only remaining
slot. Removing it leaves an empty list so a later subscription can
distinguish a detached computation from one that was never observed.

When that reader leaves a computation with a single fully read input,
the runtime detaches the input directly. The computation keeps its
forward edge to validate the cache on a later read.
The runtime clears the live cache flag. It continues upstream only when
the input is itself a computation that just lost its last reader.
Unused inputs require the full traversal. All reverse links for this
subscription are gone before `onDestroy` runs.

When a cached chain gains a reader, activation follows the single
input of each fully read node. It stops at an already observed
ancestor. Branches and unread inputs use the general traversal.

Destroying a source with an empty observer list clears the list and
its cached routes without allocating a delivery queue. Revision
invalidation and the source's own cleanup still run.

Only subscriptions with `waitChanges` create a wrapper to skip the
first value. Each such subscription has its own flag, even when
multiple effects share a callback.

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
`destroy()` leave the atom unchanged. After destruction, `update()` and
`mutate()` skip their callbacks.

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

During evaluation, writes to live atoms throw `AtomUpdateError` even inside
nested [runAsUntracked](../utils/runAsUntracked.md) calls. The runtime
rejects `set()` before comparing values, `update()` and `mutate()` before
invoking their callbacks, and actions created by `withUpdates()` before
running their handlers.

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

## Named updates

Use `withUpdates(source, actions)` or `source.withUpdates(actions)`. Both return
a callable view with its own actions over the same value and lifetime. The
standalone function calls the source method, including on sources created
with an earlier 2.x release. The method can still be passed as a callback.

[`withUpdates`](withUpdates.md)

## Split experiment for 2.1

On a warmed traversal the runtime samples up to 32 computation versions
along the common prefix. Over the next four replays it looks for the first
scalar result whose version stayed unchanged. Each version is compared
only with the previous version of that node. Selection or exhaustion
releases the temporary array. Computations require no additional field.
A separate WeakSet excludes opaque reads, errors and cycles.

A write marks only the eligible prefix through the checkpoint stale.
The first scheduled effect read checks the new version. A hit preserves
downstream caches. A changed result, intermediate read, topology change
or error resumes ordinary invalidation. The route shape is checked again
before the next attempt after a miss. Effects retain their queue and order.
Only one traversal can be suspended at once. Unobserved computations stay
lazy. The public API is unchanged.

A terminal reader of the checkpoint and additional plain atoms is always
invalidated on write, even if siblings can reuse their caches. Such a
reader must have no computed children. Other nodes must be unary.

### Read

On the Read branch a suspended traversal uses a temporary HELD status.
Ordinary live reads and effect execution no longer test the pending route.
The first scheduled read resolves the checkpoint. An explicit read or a
detached reader validating its inputs resumes propagation. On a hit the
prefix is current and suspended unary descendants regain LIVE without
changing their revisions. This costs status writes across the route both
at suspension and restoration. Mixed leaves remain stale until read.

The first reader remains on the logical evaluation stack until the
checkpoint returns. Adding a dependency or catching a cycle may already
have cleared HELD. Reading that caller again must still report the cycle
so the next valid update can recover.

## Combo experiment for 2.1

Combine Read2 with Retry. A temporary HELD state protects pending values.
After four unsuccessful observations an eligible traversal drops its probe
and waits at least 32 replays before sampling again. The negative cut counter is
local to the traversal. No additional per-node storage is required. A
shape change or a failed validation still falls back to normal propagation.

### Changing chains

After eight consecutive changes at a selected checkpoint the traversal
returns to ordinary invalidation. An equal result resets the count.
An explicit read or graph edit that interrupts a check also breaks the
sequence. The existing validation field stores this count. No computation
or effect gains a field.

At the start of a 32-replay pause a linear traversal saves its final
computation's version in place of the sample. If that version advances by
at least 32, the runtime waits another interval without allocating a new
sample. Otherwise it samples the prefix again, so a different computation
can become the checkpoint. Branching traversals always sample again after
the pause. This hint can delay discovering a stable result. Only the
normal eligibility and version checks can suppress a computation.

### Cycles across intermediate readers

If adding a new input resumes a suspended traversal, all intermediate
callers remain on the logical stack until the checkpoint returns. Check
that stack on stale reads after resumption. A mixed reader reached from
the checkpoint must retain its cycle guard during a branch switch.

### A mixed reader that changes its branch

If the first reader read an atom before the checkpoint, let it select
its branch at delivery. A changed atom can remove the dependency on the
checkpoint. Keep siblings suspended during the read. Reuse their caches
only if the checkpoint actually ran, its version stayed the same and the
route remained valid. The active reader detects real cycles as usual.

Both read paths count only a live checkpoint whose version changed. A reader
that drops the checkpoint interrupts the sequence without counting a miss.

### Hit experiment

Claim clean effects before suspending a traversal, rolling back the prefix
if a sibling is already pending. Mark the prefix and descendants HELD
directly, preserving the revision updates on the prefix and mixed readers.
A mixed first reader always evaluates its inputs in its own order. An
ordinary first reader can return its restored value directly on equality.

On a plain synchronous path outside a batch, the first delivery may resolve
the stop immediately. Skip scheduling a remaining sibling only while its
source is live and its current version was already delivered. A pending
first delivery, a write, an interruption or a miss keeps normal scheduling.
Queued effects are never removed.
