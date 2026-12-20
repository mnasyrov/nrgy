import { defaultEquals } from '../common/defaultEquals';
import type { ValueEqualityFn } from '../common/types';
import { nextSafeInteger } from '../internals/nextSafeInteger';

import {
  createMicrotaskScheduler,
  createSyncTaskScheduler,
  type TaskScheduler,
} from './schedulers';
import type {
  Atom,
  AtomFn,
  AtomList,
  AtomOptions,
  Computation,
  ComputeFn,
  ComputeOptions,
  EffectCallback,
  EffectFn,
  EffectOptions,
  SourceAtom,
} from './types';

//
// TYPES and CONSTANTS
//

/**
 * Symbol used to indicate that an object is an Atom
 */
export const ATOM_SYMBOL: symbol = Symbol.for('ngry.atom-1.0');

/** @internal */
export const ATOM_STATE_ALIVE = 0;
/** @internal */
export const ATOM_STATE_PREDESTROY = 1;
/** @internal */
export const ATOM_STATE_DESTROYED = 2;

/** @internal */
export type AtomState =
  | typeof ATOM_STATE_ALIVE
  | typeof ATOM_STATE_PREDESTROY
  | typeof ATOM_STATE_DESTROYED;

/** @internal */
export const NODE_TYPE_COMPUTED = 1;
/** @internal */
export const NODE_TYPE_EFFECT = 2;

/** @internal */
export type ObserverNode = ComputedNode<any> | EffectNode<any>;

/** @internal */
export type ObserverRef = {
  node: ObserverNode;
  source: Source;
  index: number;
  // Effects compare the source's public value version in runEffect.
  revision?: Revision | undefined;
  // Position in the reader's inputs. index is the reverse position at source.
  slot?: number;
  retired?: boolean;
  order: number;
};

// Readers share a marker only for the revision they actually observed.
// A lazy parent can skip many resets without a log of prior revisions.
type Revision = {
  // A detached reader proved the path below this revision has no
  // former positions. Recomputing the input replaces this marker.
  plainChain?: true;
  changedAt: number;
  cleared?: boolean;
  // Undefined for ordinary reads, null while a former reader may need a
  // position, then only revision markers and numbers. No producer pointers.
  snapshot: OrderEdge[] | null | undefined;
  // Only marked computations need the read sequence at invalidation.
  changedBeforeRead?: number;
  // Only plain atom revisions can be looked up directly on a later write.
  atomOrder?: 'recent' | 'archived';
};

// Most branch switches remove just one input.
type PreviousOrder =
  | { revision: Revision; order: number }
  | Map<Revision, number>;

// A registered effect occupies its own slot in the source's list.
type EffectRef = EffectNode<any> & ObserverRef;
type Source = AtomNode | ComputedNode<any>;
const UNORDERED = 1;
const EFFECT_STEP = 2;
type Observers = {
  items: (ObserverRef | undefined)[];
  live: number;
  lastOrder: number;
  // Each active effect contributes EFFECT_STEP. The low bit tracks order.
  // Keep this a number rather than truncating the observer count to 32 bits.
  flags: number;
  lastRead: number;
  nextList?: Observers;
};

/** @internal */
export type BaseSourceNode = {
  id: number;
  label: string | undefined;
  observerRefs: Observers | undefined;
  inputMask: number;
  version: number;
  revision: Revision | undefined;
};

/** @internal */
export type AtomNode = BaseSourceNode & {
  state: AtomState;
};

// Cached edges need only graph metadata. A previous input must not keep an
// abandoned source's value, comparator or teardown closure alive.
type AtomStorage<T> = {
  node: AtomNode;
  value: T;
  equal: ValueEqualityFn<T> | undefined;
  onDestroy: (() => void) | undefined;
};

// Both stable states are nonpositive. LIVE marks a successful cache hit
// whose inputs still propagate every invalidation to this node.
const COMPUTED_STATUS_LIVE = -1;
/** @internal */
export const COMPUTED_STATUS_STABLE = 0;
/** @internal */
export const COMPUTED_STATUS_STALE = 1;
/** @internal */
export const COMPUTED_STATUS_COMPUTING = 2;

/** @internal */
export const COMPUTED_VALUE_UNSET = 0;
/** @internal */
export const COMPUTED_VALUE_SET = 1;
/** @internal */
export const COMPUTED_VALUE_ERROR = 2;

/** @internal */
export type ComputedNode<T> = BaseSourceNode & {
  type: typeof NODE_TYPE_COMPUTED;
  computation: Computation<T>;
  dependencies: ObserverRef[];
  reads: number;
  bySource: Map<Source, ObserverRef> | undefined;
  previousOrder: PreviousOrder | undefined;
  // Scratch space for one propagation. Cleared before any user callback.
  batchPosition: Visit | undefined;
  checkedAt: number;
  equal: ValueEqualityFn<T> | undefined;
  value: any;
  valueState:
    | typeof COMPUTED_VALUE_UNSET
    | typeof COMPUTED_VALUE_SET
    | typeof COMPUTED_VALUE_ERROR;
  status:
    | typeof COMPUTED_STATUS_LIVE
    | typeof COMPUTED_STATUS_STABLE
    | typeof COMPUTED_STATUS_COMPUTING
    | typeof COMPUTED_STATUS_STALE;
};

/** @internal */
export type EffectNode<T> = {
  type: typeof NODE_TYPE_EFFECT;
  id: number;
  label: string | undefined;
  ref: ObserverRef | undefined;
  node?: EffectNode<any>;
  source?: Source;
  index?: number;
  order?: number;
  action: EffectCallback<T> | undefined;
  dirty: boolean;
  isDestroyed: boolean;
  lastValueVersion: number | undefined;
  onDestroy: (() => void) | undefined;
  onError: ((error: unknown) => void) | undefined;
  scheduler: TaskScheduler<EffectNode<any>> | undefined;
  sourceAtom: Atom<T> | undefined;
};

//
// RUNTIME
//

type OrderEdge = { revision: Revision; order: number };
type Path = { depth: number; order: number; next: Path | undefined };
const DIRECT: Path = { depth: 0, order: 0, next: undefined };
const INITIAL: Path = { depth: Infinity, order: 0, next: undefined };
type Position = { epoch: number; path: Path };
type BatchEntry = Position & { node: EffectNode<any> };

// Several switches can retire a plain input before its first write. Keep
// just the read order, weakly keyed by both the reader and the revision.
// Neither a discarded source nor a detached computation is kept alive.
const earlierOrders = new WeakMap<
  ComputedNode<any>,
  WeakMap<Revision, number>
>();

function archivePrevious(
  node: ComputedNode<any>,
  previous: PreviousOrder,
): void {
  if (previous instanceof Map) {
    for (const [revision, order] of previous)
      archiveOrder(node, revision, order);
  } else archiveOrder(node, previous.revision, previous.order);
}

function archiveOrder(
  node: ComputedNode<any>,
  revision: Revision,
  order: number,
): void {
  if (revision.changedAt || !revision.atomOrder) return;
  let orders = earlierOrders.get(node);
  if (!orders) {
    orders = new WeakMap();
    earlierOrders.set(node, orders);
  }
  orders.set(revision, order);
  revision.atomOrder = 'archived';
}

// Older reads can invalidate a marker before a later batch. Include
// just those that were still valid when this revision was computed.
function includePrevious(
  current: ComputedNode<any>,
  inputs: OrderEdge[],
): void {
  const previous = current.previousOrder;
  if (previous instanceof Map) {
    for (const [marker, order] of previous)
      if (!expired(marker, current.checkedAt))
        inputs.push({ revision: marker, order });
  } else if (previous && !expired(previous.revision, current.checkedAt))
    inputs.push(previous);
}

function rememberInputs(current: ComputedNode<any>, revision: Revision): void {
  // Switching back and forth can detach the same unchanged chain repeatedly.
  // Reuse its snapshot only if both the revision and read order still match.
  if (current.dependencies.length === 1 && !current.previousOrder) {
    const ref = current.dependencies[0];
    const input = ref.revision!;
    const previous = revision.snapshot;
    input.snapshot ??= null;
    if (
      previous?.length !== 1 ||
      previous[0].revision !== input ||
      previous[0].order !== ref.order
    ) {
      revision.snapshot = [{ revision: input, order: ref.order }];
    }
    return;
  }

  const inputs: OrderEdge[] = [];
  for (const ref of current.dependencies) {
    const input = ref.revision!;
    input.snapshot ??= null;
    inputs.push({ revision: input, order: ref.order });
  }
  // The write disconnecting this reader can also have consumed a former
  // position of its own. Keep the earliest event, never the former path.
  // Copying old paths here would retain an unbounded chain of snapshots.
  if (current.previousOrder) {
    const former: OrderEdge[] = [];
    includePrevious(current, former);
    let first = Infinity;
    let position = 0;
    for (const { revision: marker, order } of former) {
      const time = firstChange(marker, order);
      if (time < first) {
        first = time;
        position = order;
      }
    }
    if (first !== Infinity) {
      inputs.push({
        revision: { changedAt: first, snapshot: undefined },
        order: position,
      });
    }
  }
  revision.snapshot = inputs;
}

// Capture the marked live input before a read or subscription can rebuild
// its edges. Multiple readers of a revision share this snapshot.
function rememberActive(
  current: ComputedNode<any>,
  revision: Revision,
  epoch: number,
): void {
  // Save the unbranched prefix directly. A saved edge stops a second
  // visit, so this also terminates if a temporary cycle reaches the prefix.
  while (current.dependencies.length === 1 && !current.previousOrder) {
    const ref = current.dependencies[0];
    const input = ref.revision!;
    if (input.changedAt !== epoch) return;
    revision.snapshot = [{ revision: input, order: ref.order }];
    if ('state' in ref.source || input.snapshot) return;
    current = ref.source;
    revision = input;
  }
  const pending = new Map([[revision, current]]);
  for (const [marker, node] of pending) {
    const inputs: OrderEdge[] = [];
    for (const ref of node.dependencies) {
      const input = ref.revision!;
      if (input.changedAt !== epoch) continue;
      inputs.push({ revision: input, order: ref.order });
      if ('dependencies' in ref.source && !input.snapshot)
        pending.set(input, ref.source);
    }
    includePrevious(node, inputs);
    if (inputs.length) marker.snapshot = inputs;
  }
}

// The first write consumes the former position. An earlier mutation on
// any input invalidates it even if a different input changes in this batch.
function expired(revision: Revision, start: number, readOrder = 0): boolean {
  return firstChange(revision, readOrder) <= start;
}

// Bound speculative walks. The general traversal handles forks, cycles
// and longer chains using a visited set.
const LINEAR_LIMIT = 128;

function includeChange(
  first: number,
  input: Revision,
  readOrder: number,
): number {
  // An earlier write cannot consume the position of a newer reader.
  if (
    input.changedAt &&
    input.changedAt < first &&
    (input.changedBeforeRead === undefined ||
      input.changedBeforeRead > readOrder)
  )
    return input.changedAt;
  return first;
}

function firstChange(revision: Revision, readOrder: number): number {
  if (revision.cleared) return -Infinity;
  let first = revision.changedAt || Infinity;
  let inputs = revision.snapshot;
  let remaining = LINEAR_LIMIT;
  while (inputs?.length === 1 && remaining-- > 0) {
    const input = inputs[0].revision;
    if (input.cleared) return -Infinity;
    first = includeChange(first, input, readOrder);
    inputs = input.snapshot;
  }
  if (!inputs) return first;
  if (remaining <= 0) return firstChangeInGraph(inputs, first, readOrder);

  // A fork often has only linear branches. Share the remaining budget
  // across them so repeated inputs cannot multiply the speculative work.
  for (let i = 0; i < inputs.length; i++) {
    let input = inputs[i].revision;
    while (true) {
      if (input.cleared) return -Infinity;
      first = includeChange(first, input, readOrder);
      const parents = input.snapshot;
      if (!parents) break;
      if (parents.length !== 1 || remaining-- <= 0)
        return firstChangeInGraph(inputs, first, readOrder);
      input = parents[0].revision;
    }
  }
  return first;
}

// Revisit the fork with cycle detection. Taking the minimum again for
// the already inspected prefix leaves the first change unchanged.
function firstChangeInGraph(
  inputs: OrderEdge[],
  first: number,
  readOrder: number,
): number {
  const pending = new Set(inputs);
  for (const { revision: input } of pending) {
    if (input.cleared) return -Infinity;
    first = includeChange(first, input, readOrder);
    const parents = input.snapshot;
    if (parents) for (const parent of parents) pending.add(parent);
  }
  return first;
}

// Paths share their prefixes and point towards the original write. The
// last difference on the walk back is the first fork in delivery order.
function append(parent: Path, order: number): Path {
  return { depth: parent.depth + 1, order, next: parent };
}

function comparePaths(a: Path, b: Path): number {
  if (a.depth !== b.depth) return a.depth - b.depth;
  let diff = 0;
  while (a !== b) {
    if (a.order !== b.order) diff = a.order - b.order;
    a = a.next!;
    b = b.next!;
  }
  return diff;
}

function compareBatchEntries(a: Position, b: Position): number {
  return a.epoch - b.epoch || comparePaths(a.path, b.path);
}

type Vertex = ComputedNode<any> | Revision;

// Only computed inputs receive a transient frame. Old revisions stay
// independent of live nodes, even while looking up shared paths.
class Positions {
  private readonly live: ComputedNode<any>[] = [];
  // Siblings can share the same former chain but have different final
  // edges. Keep only the last successful prefix for this one write.
  chainRevision: Revision | undefined;
  chainEpoch = 0;
  chainPath = DIRECT;
  markers: Map<Revision, Visit> | undefined;

  mark(node: ComputedNode<any>, frame: Visit): void {
    this.live.push(node);
    node.batchPosition = frame;
  }

  clear(): void {
    for (const node of this.live) node.batchPosition = undefined;
  }
}

type Visit = Position & {
  parent: Visit | undefined;
  done: boolean;
  order: number;
  index: number;
  inputs: ObserverRef[];
  saved: OrderEdge[] | undefined;
};

function formerAtomOrder(
  reader: ComputedNode<any>,
  revision: Revision,
): number | undefined {
  const last = reader.previousOrder;
  if (last instanceof Map) {
    const order = last.get(revision);
    if (order !== undefined) return order;
  } else if (last?.revision === revision) return last.order;
  if (revision.atomOrder === 'archived')
    return earlierOrders.get(reader)?.get(revision);
  return undefined;
}

function visit(
  node: Vertex,
  parent: Visit | undefined,
  order: number,
  start: number,
  singleWrite?: Revision,
): Visit {
  let inputs = NO_INPUTS;
  let saved: OrderEdge[] | undefined;
  if (!('dependencies' in node)) {
    saved = node.snapshot ?? undefined;
  } else if (singleWrite) {
    // A former direct path is already the shortest possible path. Do
    // not infer a single write's position from unrelated snapshots.
    const prior = formerAtomOrder(node, singleWrite);
    if (prior === undefined) inputs = node.dependencies;
    else saved = [{ revision: singleWrite, order: prior }];
  } else {
    inputs = node.dependencies;
    // Chronological writes. A later match can never move the reader earlier.
    if (RUNTIME.earlierWrites) {
      const orders = earlierOrders.get(node);
      if (orders) {
        for (const revision of RUNTIME.earlierWrites) {
          const order = orders.get(revision);
          if (order !== undefined) {
            saved = [{ revision, order }];
            break;
          }
        }
      }
    }
    const previous = node.previousOrder;
    if (previous instanceof Map) {
      for (const [revision, position] of previous) {
        if (!expired(revision, start, position))
          (saved ??= []).push({ revision, order: position });
      }
    } else if (previous && !expired(previous.revision, start, previous.order)) {
      (saved ??= []).push(previous);
    }
  }
  return {
    parent,
    order,
    index: 0,
    done: false,
    epoch: Infinity,
    path: DIRECT,
    inputs,
    saved,
  };
}

// If the former path is a chain, there is a single dispatch order to
// compare. Save only the order numbers. A fork or a very long path uses
// the regular traversal below, which also handles repeated vertices.
function useSinglePath(
  frame: Visit,
  edge: OrderEdge,
  epoch: number,
  start: number,
  positions: Positions,
): boolean {
  if (positions.chainRevision === edge.revision) {
    acceptPosition(
      frame,
      positions.chainEpoch,
      positions.chainPath,
      edge.order,
    );
    return true;
  }
  const orders: number[] = [];
  let marker = edge.revision;
  while (marker.snapshot) {
    if (marker.snapshot.length !== 1 || orders.length === LINEAR_LIMIT)
      return false;
    const input = marker.snapshot[0];
    orders.push(input.order);
    marker = input.revision;
    if (marker.cleared) return true;
  }
  if (marker.changedAt > start && marker.changedAt <= epoch) {
    let path = DIRECT;
    for (let i = orders.length - 1; i >= 0; i--) path = append(path, orders[i]);
    positions.chainRevision = edge.revision;
    positions.chainEpoch = marker.changedAt;
    positions.chainPath = path;
    acceptPosition(frame, marker.changedAt, path, edge.order);
  }
  return true;
}

function acceptPosition(
  frame: Visit,
  epoch: number,
  path: Path,
  order: number,
) {
  if (epoch === Infinity || epoch > frame.epoch) return;
  if (epoch === frame.epoch && path.depth + 1 > frame.path.depth) return;
  const candidate = append(path, order);
  if (epoch < frame.epoch || comparePaths(candidate, frame.path) < 0) {
    frame.epoch = epoch;
    frame.path = candidate;
  }
}

// Rank inputs before their readers. Only the best route to each input
// matters since all continuations add the same edge. No user code runs
// during this walk. An explicit stack also handles long, unchanged paths.
function findPosition(
  source: ComputedNode<any>,
  epoch: number,
  start: number,
  positions: Positions,
  singleWrite?: Revision,
): Position {
  let frame: Visit | undefined;
  if (!source.batchPosition) {
    frame = visit(source, undefined, 0, start, singleWrite);
    positions.mark(source, frame);
  }
  while (frame) {
    const { inputs, saved } = frame;
    const index = frame.index++;
    if (index < inputs.length) {
      const ref = inputs[index];
      if ('state' in ref.source) {
        if (ref.revision!.changedAt === epoch)
          acceptPosition(frame, epoch, DIRECT, ref.order);
        continue;
      }
      const known = ref.source.batchPosition;
      if (known) {
        if (known.done)
          acceptPosition(frame, known.epoch, known.path, ref.order);
        continue;
      }
      frame = visit(ref.source, frame, ref.order, start, singleWrite);
      positions.mark(ref.source, frame);
    } else if (saved && index - inputs.length < saved.length) {
      const edge = saved[index - inputs.length];
      if (edge.revision.cleared) continue;
      if (!edge.revision.snapshot) {
        const changedAt = edge.revision.changedAt;
        if (changedAt > start && changedAt <= epoch)
          acceptPosition(frame, changedAt, DIRECT, edge.order);
        continue;
      }
      // Try the linear shortcut only when crossing from a live input to a
      // snapshot. A long or branching snapshot always uses the shared map.
      if (
        inputs !== NO_INPUTS &&
        edge.revision.snapshot.length === 1 &&
        useSinglePath(frame, edge, epoch, start, positions)
      )
        continue;
      const known = positions.markers?.get(edge.revision);
      if (known) {
        if (known.done)
          acceptPosition(frame, known.epoch, known.path, edge.order);
        continue;
      }
      frame = visit(edge.revision, frame, edge.order, start);
      (positions.markers ??= new Map()).set(edge.revision, frame);
    } else {
      frame.done = true;
      if (frame.parent)
        acceptPosition(frame.parent, frame.epoch, frame.path, frame.order);
      frame = frame.parent;
    }
  }
  const position = source.batchPosition!;
  return position.epoch === Infinity ? { epoch, path: DIRECT } : position;
}

// Each queue must be resumed or flushed even if an earlier one throws.
// Keep the first exception, including a failure of the batch body.
function runSchedulers(
  sync: () => void,
  deferred: () => void,
  microtasks: () => void,
  batchFailed = false,
): void {
  let failure;
  try {
    sync();
  } catch (error) {
    failure = { error };
  }
  try {
    deferred();
  } catch (error) {
    failure ??= { error };
  }
  try {
    microtasks();
  } catch (error) {
    failure ??= { error };
  }
  if (failure && !batchFailed) throw failure.error;
}

/**
 * @internal
 */
export class Runtime {
  readonly asyncScheduler: TaskScheduler<EffectNode<any>> =
    createMicrotaskScheduler(runEffect);
  readonly syncScheduler: TaskScheduler<EffectNode<any>> =
    createSyncTaskScheduler(runEffect);
  readonly microtaskScheduler: TaskScheduler<() => void> =
    createMicrotaskScheduler((callback) => callback());

  nextId = 1;
  epoch = 0;
  nextOrder = 1;
  // Fixed-size write history contains only bit masks, never sources.
  readonly recentMasks = new Int32Array(32);
  // Last write that consumed a tracked atom revision per low mask bit.
  readonly lastInputWrite = new Float64Array(16);

  /** @readonly */
  activeObserver: ObserverNode | undefined;

  /** @readonly */
  batchLock: number = 0;
  private batchStart = 0;
  // Only the last group of direct effects, until the outer batch exits.
  scheduledGroup: Observers | undefined;
  orderingBatch = false;
  earlierWrites: Revision[] | undefined;
  private readonly batchQueue: BatchEntry[] = [];

  /**
   * Run a function in a tracked context
   */
  runAsTracked<T>(node: ObserverNode, fn: () => T): T {
    const prev = this.activeObserver;
    this.activeObserver = node;

    try {
      return fn();
    } finally {
      this.activeObserver = prev;
    }
  }

  /**
   * Run a function in an untracked context
   */
  runAsUntracked<T>(fn: () => T): T {
    const prev = this.activeObserver;
    this.activeObserver = undefined;

    try {
      return fn();
    } finally {
      this.activeObserver = prev;
    }
  }

  batch<T>(fn: () => T): T {
    let failed = false;
    try {
      this.batchLock++;

      if (this.batchLock === 1) {
        this.batchStart = this.epoch;
        this.syncScheduler.pause();
        this.asyncScheduler.pause();
        this.microtaskScheduler.pause();
      }

      return fn();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      this.batchLock--;

      if (this.batchLock === 0) {
        // Delivery may immediately start another batch on the same source.
        this.scheduledGroup = undefined;
        if (this.orderingBatch) this.flushBatch();
        runSchedulers(
          this.syncScheduler.resume,
          this.asyncScheduler.resume,
          this.microtaskScheduler.resume,
          failed,
        );
      }
    }
  }

  // An obsolete input used to reserve a queue position on its first write.
  // Only move effects already reached through live dependencies. A dropped
  // branch must never run a computation or keep its callbacks alive.
  queueBatchEffect(node: EffectNode<any>, positions?: Positions): void {
    const source = node.ref?.source;
    const epoch = this.epoch;
    const queue = this.batchQueue;
    if (!source) {
      // Initial deliveries follow all readers of the preceding write.
      queue.push({ node, epoch, path: INITIAL });
    } else if ('state' in source) {
      // A lazy read can enable ordering before the first write. Do not
      // bypass a subscription already waiting for its initial delivery.
      if (epoch === this.batchStart + 1 && !queue.length)
        node.scheduler?.schedule(node);
      else queue.push({ node, epoch, path: DIRECT });
    } else {
      const previous = source.previousOrder;
      // A former single atom written first already gives the shortest
      // possible derived path. No graph search is needed for this switch.
      if (
        previous &&
        !(previous instanceof Map) &&
        previous.revision.changedAt === this.batchStart + 1 &&
        previous.revision.changedAt < epoch &&
        !previous.revision.cleared &&
        !previous.revision.snapshot
      ) {
        queue.push({
          node,
          epoch: previous.revision.changedAt,
          path: append(DIRECT, previous.order),
        });
        return;
      }
      const work = positions ?? new Positions();
      let position: Position;
      try {
        position = findPosition(source, epoch, this.batchStart, work);
      } finally {
        if (!positions) work.clear();
      }
      queue.push({ node, epoch: position.epoch, path: position.path });
    }
  }

  private flushBatch(): void {
    this.orderingBatch = false;
    this.earlierWrites = undefined;
    const queue = this.batchQueue;

    // A former path can win even within a single write. Compare positions
    // whenever multiple effects are waiting in this ordered queue. Pop both
    // entries to release the nodes and reuse the short array on the next batch.
    if (queue.length === 2) {
      let second = queue.pop()!;
      let first = queue.pop()!;
      if (compareBatchEntries(first, second) > 0) {
        const tmp = first;
        first = second;
        second = tmp;
      }
      first.node.scheduler?.schedule(first.node);
      second.node.scheduler?.schedule(second.node);
    } else if (queue.length) {
      // Both schedulers stay paused until the entire queue has been drained.
      if (queue.length > 1) queue.sort(compareBatchEntries);
      for (const { node } of queue) node.scheduler?.schedule(node);
      queue.length = 0;
    }
  }

  runEffects(): void {
    runSchedulers(
      this.syncScheduler.execute,
      this.asyncScheduler.execute,
      this.microtaskScheduler.execute,
    );
  }
}

/**
 * @internal
 *
 * The energy runtime
 */
export const RUNTIME: Runtime = new Runtime();

//
// UTILS
//

/** @internal */
export function getNodeLabel(node: { id: number; label?: string }): string {
  return node.label ?? `#${node.id}`;
}

/** @internal */
export function getSourceAtomNodeLabel(node: {
  id: number;
  label?: string;
}): string {
  return `SourceAtom ${getNodeLabel(node)}`;
}

// Only observed computations need reverse links. A detached computation
// retains its own cache and the versions needed to validate it on demand.
function connect(ref: ObserverRef): void {
  const root = attach(ref);
  if (root) {
    updateUpstream(root, true);
    // This successful read now has a complete reverse path. The last
    // detach restores lazy validation before any unobserved write.
    if (
      root.status === COMPUTED_STATUS_STABLE &&
      root.valueState === COMPUTED_VALUE_SET &&
      root.checkedAt === RUNTIME.epoch
    )
      root.status = COMPUTED_STATUS_LIVE;
  }
}

function disconnect(ref: ObserverRef): void {
  const root = detach(ref);
  if (root) releaseRoot(root);
}

function releaseRoot(root: ComputedNode<any>): void {
  // A private computation often has just one input and no saved order.
  // Keep its forward edge for lazy reads, but release the reverse edge.
  if (
    root.reads === 1 &&
    root.dependencies.length === 1 &&
    !root.previousOrder &&
    root.revision?.snapshot === undefined
  ) {
    const next = detach(root.dependencies[0]);
    if (root.status === COMPUTED_STATUS_LIVE)
      root.status = COMPUTED_STATUS_STABLE;
    if (next) updateUpstream(next, false);
  } else {
    updateUpstream(root, false);
  }
}

// A long chain can have been cached one node at a time before subscription.
function updateUpstream(root: ComputedNode<any>, active: boolean): void {
  let pending: ComputedNode<any>[] | undefined;
  let current: ComputedNode<any> | undefined = root;
  while (current) {
    let next: ComputedNode<any> | undefined;
    // The last reader may be a temporary effect unrelated to the switch.
    if (
      !active &&
      current.revision?.snapshot !== undefined &&
      !current.revision.changedAt
    ) {
      rememberInputs(current, current.revision);
    }
    for (const ref of current.dependencies) {
      const branch = active ? attach(ref) : detach(ref);
      if (branch) {
        if (next) (pending ??= []).push(next);
        next = branch;
      }
    }
    if (!active) {
      // After the last reader leaves, writes can bypass this cache.
      if (current.status === COMPUTED_STATUS_LIVE)
        current.status = COMPUTED_STATUS_STABLE;
      if (current.previousOrder)
        archivePrevious(current, current.previousOrder);
      current.previousOrder = undefined;
      if (current.reads < current.dependencies.length) {
        pruneDependencies(current);
      }
    }
    current = next ?? pending?.pop();
  }
}

function attach(ref: ObserverRef): ComputedNode<any> | undefined {
  if (ref.index >= 0) return undefined;
  const source = ref.source;
  let list = source.observerRefs;
  if (traversals) forgetTraversals(list);
  if (!list) {
    ref.index = 0;
    list = {
      items: [ref],
      live: 1,
      lastOrder: ref.order,
      lastRead: 0,
      flags: 0,
      nextList: undefined,
    };
    source.observerRefs = list;
  } else {
    if (list.live && ref.order < list.lastOrder && !(list.flags & UNORDERED))
      list.flags += UNORDERED;
    list.lastOrder = ref.order;
    list.lastRead = ref.index = list.items.length;
    list.items.push(ref);
    list.live++;
  }
  return list.live === 1 && 'dependencies' in source ? source : undefined;
}

// Cold reads and later subscriptions need not occur in the same order.
// Defer sorting until traversal, and only for out-of-order reattachments.
function restoreOrder(list: Observers): void {
  // Short packed lists can update indices as they sort.
  // Compact sparse lists and repair indices after a general sort.
  const items = list.items;
  if (items.length <= 32 && list.live === items.length) {
    for (let k = 1; k < items.length; k++) {
      const item = items[k]!;
      let i = k;
      while (i > 0 && items[i - 1]!.order > item.order) {
        const prev = items[i - 1]!;
        items[i] = prev;
        prev.index = i;
        i--;
      }
      if (i !== k) {
        item.index = i;
        items[i] = item;
      }
    }
  } else {
    items.sort((a, b) => a!.order - b!.order);
    items.length = list.live;
    for (let i = 0; i < items.length; i++) items[i]!.index = i;
  }
  list.lastOrder = list.items[list.items.length - 1]?.order ?? 0;
  list.flags -= UNORDERED;
}

function detach(ref: ObserverRef): ComputedNode<any> | undefined {
  const index = ref.index;
  if (index < 0) return undefined;
  const source = ref.source;
  const list = source.observerRefs;
  if (!list || list.items[index] !== ref) return undefined;

  if (traversals) forgetTraversals(list);
  const items = list.items;
  ref.index = -1;

  if (--list.live === 0) {
    // Compaction guarantees that the last reader owns the only slot.
    // Keep the empty list to distinguish a former reader from a cold one.
    items.pop();
    if ('dependencies' in source) return source;
    // An unindexed atom may still have a warmup counter.
    traversals?.delete(source);
    return undefined;
  }

  removeSlot(list, index);
  return undefined;
}

// Take the count and the slot from the same, still attached list.
function removeEffect(ref: ObserverRef): void {
  const index = ref.index;
  if (index < 0) return;
  const source = ref.source;
  // takeObservers resets the reverse index before invoking user code.
  const list = source.observerRefs!;
  if (traversals) forgetTraversals(list);
  ref.index = -1;
  if (--list.live) {
    list.flags -= EFFECT_STEP;
    const items = list.items;
    const length = items.length;
    if (index === length - 1 && length === list.live + 1) {
      // Removing a packed tail cannot change any remaining position.
      items.pop();
    } else if (length > 16 && index + 1 < length) {
      items[index] = undefined;
      if (list.live * 2 <= length) compactObservers(list);
    } else removeSlot(list, index);
    return;
  }
  list.flags = 0;
  list.items.pop();
  if ('dependencies' in source) releaseRoot(source);
  else traversals?.delete(source);
}

function removeSlot(list: Observers, index: number): void {
  const items = list.items;
  const length = items.length;
  if (index === length - 1) {
    items.pop();
  } else if (length <= 16 && list.live === length - 1) {
    // Short lists change often. Keep them packed and maintain read order.
    for (let i = index; i + 1 < length; i++) {
      const next = items[i + 1]!;
      items[i] = next;
      next.index = i;
    }
    items.pop();
  } else {
    items[index] = undefined;
  }

  if (list.live * (list.live <= 32 ? 2 : 4) <= items.length)
    compactObservers(list);
}

// Preserve notification order. Rebuilds are spaced geometrically.
function compactObservers(list: Observers): void {
  const items = list.items;
  const gaps = items.length - list.live;
  let read = 0;
  while (read < gaps && !items[read]) read++;

  // Removing readers in subscription order leaves a contiguous suffix.
  if (read === gaps) {
    const dense = items.slice(gaps);
    list.items = dense;
    for (let i = 0; i < dense.length; i++) dense[i]!.index = i;
    return;
  }

  let write = 0;
  for (; read < items.length; read++) {
    const entry = items[read];
    if (entry) {
      entry.index = write;
      items[write++] = entry;
    }
  }
  items.length = write;
}

// A computation may return a mutated object with the same identity.
// Its dependents still need to re-read it, even if its effects are silent.
// Add order metadata when the branch switches.
function revisionOf(source: Source): Revision {
  return (source.revision ??= {
    changedAt: 0,
    snapshot: undefined,
  });
}

function createRef(source: Source, node: ComputedNode<any>): ObserverRef {
  return {
    node,
    source,
    index: -1,
    revision: revisionOf(source),
    slot: -1,
    retired: false,
    order: RUNTIME.nextOrder++,
  };
}

// The original breadth-first pass rebuilt the list in read order.
// A read inside a batch can visit a later branch before an earlier one.
function recordRead(ref: ObserverRef, source: Source): void {
  // Even a detached reader needs a fresh position for a later attachment.
  const order = RUNTIME.nextOrder++;
  ref.order = order;
  const index = ref.index;
  if (index < 0) return;

  // A nonnegative reverse index belongs to a live observer list.
  const list = source.observerRefs!;
  // The first inversion already invalidated any route through this list.
  if (index < list.lastRead && !(list.flags & UNORDERED)) {
    list.flags += UNORDERED;
    if (traversals) forgetTraversals(list);
  }
  list.lastRead = index;
  list.lastOrder = order;
}

const NO_INPUTS: ObserverRef[] = [];

function findInput(observer: ComputedNode<any>, source: Source) {
  if (observer.bySource) return observer.bySource.get(source);
  const inputs = observer.dependencies;
  for (let i = 0; i < inputs.length; i++) {
    if (inputs[i].source === source) return inputs[i];
  }
  return undefined;
}

// The prefix [0, reads) holds this evaluation's distinct inputs in read
// order. A repeated read already in the prefix needs no further tracking.
// Swap a displaced edge into the unread suffix to keep lookup indexed.
function reorderInput(
  observer: ComputedNode<any>,
  source: Source,
  next: ObserverRef | undefined,
) {
  const inputs = observer.dependencies;
  const pos = observer.reads;
  // For a selector and two alternatives, only the last slot remains
  // unchecked after the expected slot and the preceding read.
  let ref: ObserverRef | undefined;
  if (pos === 1 && inputs.length <= 3) {
    if (inputs.length === 3 && inputs[2].source === source) ref = inputs[2];
  } else {
    ref = findInput(observer, source);
  }
  if (ref) {
    if (ref.slot! < pos) return undefined;
    const displaced = inputs[pos];
    inputs[ref.slot!] = displaced;
    displaced.slot = ref.slot;
    inputs[pos] = ref;
  } else {
    ref = createRef(source, observer);
    // A reader returning to the same revision keeps its first position.
    const previous = observer.previousOrder;
    if (previous instanceof Map) {
      const order = previous.get(ref.revision!);
      if (order !== undefined) {
        ref.order = order;
        previous.delete(ref.revision!);
      }
    } else if (previous && previous.revision === ref.revision) {
      ref.order = previous.order;
      observer.previousOrder = undefined;
    }
    if ('state' in source && ref.revision!.atomOrder === 'archived') {
      const orders = earlierOrders.get(observer);
      if (orders) {
        const order = orders.get(ref.revision!);
        if (order !== undefined) {
          ref.order = order;
          orders.delete(ref.revision!);
        }
      }
    }
    // Displaced and retired inputs can temporarily inflate a short list.
    // Cap the scan even if every new input is inserted near the front.
    if ((pos >= 16 || inputs.length >= 24) && !observer.bySource) {
      observer.bySource = new Map();
      for (const input of inputs) observer.bySource.set(input.source, input);
    }
    observer.bySource?.set(source, ref);
    if (!inputs.length) {
      observer.dependencies = [ref];
    } else if (next) {
      next.slot = inputs.length;
      inputs.push(next);
      inputs[pos] = ref;
    } else {
      inputs.push(ref);
    }
    if (observer.observerRefs?.live) connect(ref);
  }
  ref.slot = pos;
  return ref;
}

// The getter has checked the expected slot and the last two distinct
// inputs. Alternating reads can reuse both positions without a search.
function registerInput(
  source: Source,
  observer: ComputedNode<any>,
  next: ObserverRef | undefined,
  pos: number,
): void {
  const ref = reorderInput(observer, source, next);
  if (ref) readInput(source, observer, ref, pos);
}

function readInput(
  source: Source,
  observer: ComputedNode<any>,
  ref: ObserverRef,
  pos: number,
): void {
  observer.reads = pos + 1;
  observer.inputMask |= source.inputMask;
  ref.retired = false;
  const revision = source.revision;
  if (ref.revision !== revision) {
    ref.revision = revision ?? revisionOf(source);
    recordRead(ref, source);
  }
}

// A queued initial delivery or a nested write can run a later subscriber
// first. Update the batch cursor without changing the subscription order.
function recordEffectRead(ref: ObserverRef): void {
  if (ref.index >= 0) ref.source.observerRefs!.lastRead = ref.index;
}

function registerEffect(source: Source, observer: EffectNode<any>): void {
  if (observer.isDestroyed) return;
  if (observer.ref) {
    recordEffectRead(observer.ref);
    return;
  }
  // Array inputs have already been combined into one source by effect().
  // Each effect owns just one edge, active only between registration and removal.
  observer.node = observer;
  observer.source = source;
  observer.order = RUNTIME.nextOrder++;
  const ref = observer as EffectRef;
  observer.ref = ref;
  // Count effects only when their single edge is attached or removed.
  const root = attach(ref);
  // Commit the counter before traversing upstream, even if activation fails.
  source.observerRefs!.flags += EFFECT_STEP;
  if (root) updateUpstream(root, true);
}

/**
 * Creates a new Atom which takes the latest values from source atoms
 * and combines them into an array.
 */
export function combineAtoms<TValues extends unknown[]>(
  sources: AtomList<TValues>,
  options?: ComputeOptions<TValues>,
): Atom<TValues> {
  return compute<TValues>(
    () => sources.map((source) => source()) as TValues,
    options,
  );
}

//
// ATOM
//

/**
 * Error thrown when an attempt is made to update an atom in a tracked context.
 */
export class AtomUpdateError extends Error {
  constructor(name?: string) {
    super(
      'Atom cannot be updated in tracked context' + (name ? ` (${name})` : ''),
    );
    this.name = 'AtomUpdateError';
  }
}

/**
 * Checks if the given `value` is a reactive `Atom`.
 */
export function isAtom<T>(value: unknown): value is Atom<T> {
  return (
    typeof value === 'function' && (value as any)[ATOM_SYMBOL] !== undefined
  );
}

/**
 * @internal
 *
 * Returns `AtomNode` from the given Atom.
 */
export function getAtomNode<T>(value: Atom<T>): Source {
  return (value as any)[ATOM_SYMBOL] as Source;
}

/**
 * Returns a name of the given Atom.
 */
export function getAtomLabel(value: Atom<any>): string | undefined {
  return getAtomNode(value).label;
}

/**
 * Factory to create a writable `Atom` that can be set or updated directly.
 */
export const atom: AtomFn = function <T>(
  initialValue: T,
  options?: AtomOptions<T>,
): SourceAtom<T> {
  const id = RUNTIME.nextId++;
  // Keep inputMask, revision and observerRefs at the same offsets as compute.
  const node: AtomNode = {
    id,
    inputMask: (1 << (id & 15)) | (1 << (16 + ((id >>> 4) & 15))),
    revision: undefined,
    observerRefs: undefined,
    label: options?.label,
    state: ATOM_STATE_ALIVE,
    version: 0,
  };

  return createSourceAtom({
    node,
    value: initialValue,
    equal: options?.equal,
    onDestroy: options?.onDestroy,
  });
};

function createSourceAtom<T>(storage: AtomStorage<T>): SourceAtom<T> {
  const node = storage.node;
  const source = (() => getAtomValue(storage)) as SourceAtom<T>;
  source[ATOM_SYMBOL] = node;
  source.destroy = () => destroyAtom(storage);
  source.set = (value: T) => setAtomValue(storage, value);
  source.update = (updater: (value: T) => T) =>
    updateAtomValue(storage, updater);
  source.mutate = (mutator: (value: T) => void) =>
    mutateAtomValue(storage, mutator);

  source.withUpdates = (updates: any) => {
    const clone = createSourceAtom(storage);

    const actions: any = {};
    for (const key in updates) {
      actions[key] = (...args: any[]) =>
        clone.update((value) => updates[key](value, ...args));
    }
    (clone as any).updates = actions;
    return clone as any;
  };

  return source;
}

function takeObservers(
  sourceNode: BaseSourceNode,
  pending: ObserverRef[],
): void {
  const list = sourceNode.observerRefs;
  if (!list) {
    return;
  }

  // Detach the list before callbacks can remove siblings during teardown.
  if (traversals) forgetTraversals(list);
  sourceNode.observerRefs = undefined;
  if (list.flags & UNORDERED) restoreOrder(list);
  // Snapshot membership before the first onDestroy can update a sibling.
  for (let i = 0; i < list.items.length; i++) {
    const ref = list.items[i];
    if (!ref) continue;
    ref.index = -1;
    if (ref.node.type === NODE_TYPE_COMPUTED && ref.retired) {
      list.items[i] = undefined;
      pruneDependencies(ref.node);
    }
  }
  // Queue siblings in reverse so descendants always run before the next
  // sibling. Each destruction owns its stack, including reentrant calls.
  for (let i = list.items.length - 1; i >= 0; i--) {
    const ref = list.items[i];
    if (ref) pending.push(ref);
  }
  list.items.length = 0;
  list.live = list.flags = 0;
}

function destroyObserverRefs(
  sourceNode: BaseSourceNode,
): { error: unknown } | undefined {
  if (!sourceNode.observerRefs) return;
  let failure;
  const pending: ObserverRef[] = [];
  takeObservers(sourceNode, pending);
  while (pending.length) {
    const ref = pending.pop()!;
    const node = ref.node;
    if (node.type === NODE_TYPE_COMPUTED) {
      if (node.status !== COMPUTED_STATUS_STALE) {
        resetComputed(node);
        takeObservers(node, pending);
      } else if (ref.revision?.cleared) {
        // An independent input can be destroyed while a write is queued.
        // Reset this cache but do not cancel pending deliveries.
        clearComputedCache(node);
      }
    } else {
      node.ref = undefined;
      node.source = undefined;
      // An already queued final value must still be delivered.
      if (node.dirty) continue;
      try {
        destroyEffect(node);
      } catch (error) {
        // A failing onDestroy must not leave siblings attached to other inputs.
        failure ??= { error };
      }
    }
  }
  return failure;
}

let lastDestruction = 0;

// A callback earlier in the cascade may have read a detached parent.
// Every subsequent reset must be visible before the next callback can
// reuse that cache, even when no atom was written between the two reads.
function beginReset(): void {
  RUNTIME.epoch = nextSafeInteger(RUNTIME.epoch);
  lastDestruction = RUNTIME.epoch;
}

/** @internal */
function destroyAtom<T>(storage: AtomStorage<T>): void {
  const node = storage.node;
  if (node.state !== ATOM_STATE_ALIVE) {
    return;
  }
  node.state = ATOM_STATE_PREDESTROY;
  beginReset();
  if (node.revision) {
    node.revision.changedAt = lastDestruction;
    node.revision.cleared = true;
    node.revision = undefined;
  }

  let failure = destroyObserverRefs(node);
  traversals?.delete(node);
  try {
    storage.onDestroy?.();
  } catch (error) {
    failure ??= { error };
  }
  node.state = ATOM_STATE_DESTROYED;
  if (failure) throw failure.error;
}

function getAtomValue<T>(storage: AtomStorage<T>): T {
  const node = storage.node;
  const observer = RUNTIME.activeObserver;
  if (observer && node.state === ATOM_STATE_ALIVE) {
    // Check the same prefix as finishComputedRead. Both paths share
    // the actual edge updates in readInput.
    if (observer.type === NODE_TYPE_COMPUTED) {
      const pos = observer.reads;
      const inputs = observer.dependencies;
      // A selector and the chosen branch may alternate many times. Once
      // both are in the read prefix, the selector needs no slot lookup.
      if (pos === 2 && inputs[0].source === node) return storage.value;
      const next = inputs[pos];
      if (next?.source === node) {
        readInput(node, observer, next, pos);
      } else if (
        (!pos || inputs[pos - 1].source !== node) &&
        (pos <= 2 || inputs[pos - 2].source !== node)
      ) {
        registerInput(node, observer, next, pos);
      }
    } else {
      registerEffect(node, observer);
    }
  }

  return storage.value;
}

function setAtomValue<T>(
  storage: AtomStorage<T>,
  newValue: T | undefined,
): void {
  const node = storage.node;
  if (node.state === ATOM_STATE_ALIVE && RUNTIME.activeObserver) {
    throw new AtomUpdateError(getSourceAtomNodeLabel(node));
  }

  if (node.state !== ATOM_STATE_DESTROYED) {
    const equal = storage.equal ?? defaultEquals;
    const isChanged = !equal(storage.value, newValue!);
    if (isChanged) {
      storage.value = newValue!;
      commitAtomValue(node);
    }
  }
}

function mutateAtomValue<T>(
  storage: AtomStorage<T>,
  mutator: (value: T) => void,
): void {
  const node = storage.node;
  if (node.state === ATOM_STATE_ALIVE && RUNTIME.activeObserver) {
    throw new AtomUpdateError(getSourceAtomNodeLabel(node));
  }

  if (node.state !== ATOM_STATE_DESTROYED) {
    mutator(storage.value);
    commitAtomValue(node);
  }
}

function updateAtomValue<T>(
  storage: AtomStorage<T>,
  updater: (value: T) => T,
): void {
  const nextValue = updater(storage.value);
  setAtomValue(storage, nextValue);
}

function commitAtomValue(node: AtomNode): void {
  node.version = nextSafeInteger(node.version);
  RUNTIME.epoch = nextSafeInteger(RUNTIME.epoch);
  RUNTIME.recentMasks[RUNTIME.epoch & 31] = node.inputMask;

  const revision = node.revision;
  if (revision) {
    // The first write after a tracked read invalidates every reader of
    // this revision. Further writes have no new readers until revisionOf.
    RUNTIME.lastInputWrite[node.id & 15] = RUNTIME.epoch;
    if (revision.snapshot !== undefined) {
      revision.changedBeforeRead = RUNTIME.nextOrder;
      if (RUNTIME.batchLock) {
        RUNTIME.orderingBatch = true;
        if (revision.atomOrder === 'archived')
          (RUNTIME.earlierWrites ??= []).push(revision);
      }
    }
    revision.changedAt = RUNTIME.epoch;
    node.revision = undefined;
  }

  if (
    node.state !== ATOM_STATE_ALIVE ||
    node.observerRefs === undefined ||
    node.observerRefs.items.length === 0
  ) {
    return;
  }

  propagateAtomChanges(node, revision);
}

// Two sole-reader paths can meet either at one of the two readers or
// at a third computation. In both cases there is one path to effects.
function invalidateJoinedBranches(
  list: Observers,
  left: ComputedNode<any>,
  right: ComputedNode<any>,
): ComputedNode<any> | undefined {
  if (
    left.status === COMPUTED_STATUS_STALE ||
    right.status === COMPUTED_STATUS_STALE
  ) {
    return;
  }
  const leftRefs = left.observerRefs;
  if (leftRefs?.items.length !== 1) return;
  const rightRefs = right.observerRefs;
  if (rightRefs?.items.length !== 1) return;
  const join = leftRefs.items[0]!.node;
  const peer = rightRefs.items[0]!.node;
  if (join === right || peer === left) {
    // One reader also depends on the other. Preserve breadth-first
    // marking order even if the first subscription was out of order.
    const downstream = join === right ? right : left;
    if (list.flags & UNORDERED) restoreOrder(list);
    list.lastRead = leftRefs.lastRead = rightRefs.lastRead = -1;
    const epoch = RUNTIME.epoch;
    invalidate(list.items[0]!.node as ComputedNode<any>, epoch);
    invalidate(list.items[1]!.node as ComputedNode<any>, epoch);
    return downstream;
  }
  if (
    join !== peer ||
    join.type !== NODE_TYPE_COMPUTED ||
    join.status === COMPUTED_STATUS_STALE
  ) {
    return;
  }

  if (list.flags & UNORDERED) restoreOrder(list);
  list.lastRead = leftRefs.lastRead = rightRefs.lastRead = -1;
  const epoch = RUNTIME.epoch;
  invalidate(left, epoch);
  invalidate(right, epoch);
  invalidate(join, epoch);
  return join;
}

// One direct effect and one effect behind a computation need no worklists.
// The direct effect runs first in breadth-first order, but its callback may
// write again or cancel the derived effect. Mark the latter before scheduling.
function notifyMixedPair(
  list: Observers,
  direct: EffectNode<any>,
  branch: ComputedNode<any>,
): boolean {
  const readers = branch.observerRefs;
  if (readers?.items.length !== 1) return false;
  const derived = readers.items[0]!.node;
  if (derived.type !== NODE_TYPE_EFFECT) return false;

  if (list.flags & UNORDERED) restoreOrder(list);
  list.lastRead = -1;
  if (branch.status !== COMPUTED_STATUS_STALE) {
    invalidate(branch, RUNTIME.epoch);
    readers.lastRead = -1;
    if (!derived.dirty && !derived.isDestroyed) {
      derived.dirty = true;
      try {
        notifyEffect(direct);
      } catch (error) {
        finishNotifications([derived], 0, error);
      }
      scheduleEffect(derived);
      return true;
    }
  }
  notifyEffect(direct);
  return true;
}

// Repeated writes to the same atom can visit the same consumers through
// many different inputs. Cache the breadth-first order only while the
// reverse links and their order stay unchanged. A weak key alone would
// still retain a removed consumer when its source outlives it.
// Bound the total across overlapping routes, including wide graphs.
const TRAVERSAL_LIMIT = 32768;
const WARMUP_WRITES = 8;
type Traversal = {
  linear: boolean;
  nodes: ComputedNode<any>[];
  effects: EffectNode<any>[];
};
let traversals: WeakMap<AtomNode, Traversal | number> | undefined;
let availableSlots = 0;
let nextTraversalEpoch = 0;

// Normally index only small caches. If edits repeatedly discard a
// warmup spanning many writes, try a complete index from the start
// of the next table. Never promote a partially indexed table.
let interruptedWarmups = 0;
const INDEXED_SLOTS = 1024;
// Undefined during warmup, null when the table needs global invalidation.
let cachedLists: WeakSet<Observers> | undefined | null;

// Callers exclude a missing table before entering this invalidation path.
function forgetTraversals(list: Observers | undefined): void {
  if (cachedLists && (!list || !cachedLists.has(list))) return;
  // An undefined index means there are only counters, no routes
  // or failed builds. Only count additions to empty lists: edits to
  // live paths can discard a rebuilt table just as quickly.
  interruptedWarmups =
    cachedLists === undefined &&
    !list?.live &&
    RUNTIME.epoch - nextTraversalEpoch >= 2 * WARMUP_WRITES
      ? interruptedWarmups + 1
      : 0;
  cachedLists = undefined;
  traversals = undefined;
  // A selector can switch on every write. Wait several writes before
  // allocating the next table, even if the next write changes it again.
  nextTraversalEpoch = RUNTIME.epoch + WARMUP_WRITES;
}

function buildTraversal(first: Observers): Traversal | undefined {
  const nodes: ComputedNode<any>[] = [];
  const effects: EffectNode<any>[] = [];
  const seen = new Set<ComputedNode<any>>();
  let linear = true;
  // Each computed in the queue owns the next list in breadth-first order.
  for (let i = -1; i < nodes.length; i++) {
    const list = i < 0 ? first : nodes[i].observerRefs;
    // A previous fork can leave its order flag on a single reader.
    // No sibling can overtake it, and attaching a second one clears the route.
    if (!list || (list.flags & UNORDERED && list.live > 1)) return;
    // Two branches can converge on one effect. Check every list,
    // including the atom's, before treating this route as a chain.
    if (list.items.length !== 1) linear = false;
    for (const ref of list.items) {
      if (!ref) continue;
      const node = ref.node;
      if (node.type === NODE_TYPE_EFFECT) {
        effects.push(node);
      } else if (!seen.has(node)) {
        seen.add(node);
        nodes.push(node);
      }
      if (nodes.length + effects.length > availableSlots) return;
    }
  }
  if (!nodes.length) return;
  availableSlots -= nodes.length + effects.length;
  if (
    cachedLists !== null &&
    (interruptedWarmups >= 2 ||
      availableSlots >= TRAVERSAL_LIMIT - INDEXED_SLOTS)
  ) {
    // Include the source and every downstream list. A shared list can
    // participate in several routes, so one hit invalidates all of them.
    const lists = (cachedLists ??= new WeakSet());
    lists.add(first);
    for (const node of nodes) lists.add(node.observerRefs!);
  } else {
    cachedLists = null;
  }
  return { nodes, effects, linear: linear && effects.length === 1 };
}

function replayTraversal(source: AtomNode): boolean {
  if (RUNTIME.epoch < nextTraversalEpoch) return false;
  if (!traversals) {
    traversals = new WeakMap();
    // An empty set protects the warmup counters from unrelated edits.
    // A failed build or a change to an indexed list ends this trial.
    if (interruptedWarmups >= 2) cachedLists = new WeakSet();
    availableSlots = TRAVERSAL_LIMIT;
  }
  let route = traversals.get(source);
  if (route === undefined || typeof route === 'number') {
    // Count writes per source. A sentinel above the threshold skips
    // further attempts on oversized routes until the graph changes.
    const writes = route ?? 0;
    if (writes < WARMUP_WRITES) {
      traversals.set(source, writes + 1);
      return false;
    }
    if (writes > WARMUP_WRITES) return false;
    route = buildTraversal(source.observerRefs!);
    traversals.set(source, route ?? WARMUP_WRITES + 1);
    if (!route) {
      // A failed route is not indexed. Let the next edit clear its
      // sentinel so a smaller or reordered graph can try again.
      cachedLists = null;
      return false;
    }
  }

  const { nodes, effects } = route;
  // In a chain a stale node has already invalidated the remaining path.
  // A single reader cannot change places. Attaching a sibling drops the
  // route and sets lastRead, so only the atom needs its cursor reset here.
  if (route.linear) {
    source.observerRefs!.lastRead = -1;
    for (let i = 0; i < nodes.length; i++) {
      const branch = nodes[i];
      if (branch.status === COMPUTED_STATUS_STALE) return true;
      invalidate(branch, RUNTIME.epoch);
    }
    notifyEffect(effects[0]);
    return true;
  }
  // Only immutable, fully eligible sibling snapshots can be reused.
  // A pending or withdrawn subscriber needs normal filtering.
  const siblings = !RUNTIME.batchLock && effects.length !== 1;
  if (siblings && (nodes.length !== 1 || effects.length < 2)) return false;
  // Validate computations before marking any effects.
  // A marked revision needs the original walk
  // to capture earlier positions in this batch.
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (
      node.status > COMPUTED_STATUS_STABLE ||
      node.revision?.snapshot !== undefined
    )
      return false;
  }
  if (siblings) {
    // Only the marked prefix belongs to this write. A pending sibling
    // requires normal propagation, with its own place in the queue intact.
    for (let i = 0; i < effects.length; i++) {
      const effect = effects[i];
      if (effect.dirty || effect.isDestroyed) {
        while (i > 0) effects[--i].dirty = false;
        return false;
      }
      effect.dirty = true;
    }
  }
  source.observerRefs!.lastRead = -1;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    node.status = COMPUTED_STATUS_STALE;
    if (node.revision) node.revision.changedAt = RUNTIME.epoch;
    node.observerRefs!.lastRead = -1;
  }
  if (siblings) {
    deliverMarked(effects);
    return true;
  }
  // Remaining multi-effect routes run only while both schedulers are paused.
  for (let i = 0; i < effects.length; i++) notifyEffect(effects[i]);
  return true;
}

// Plain subscriptions do not create a revision marker. Direct effects
// can use the existing queue-free path without consulting the cache.
function propagateAtomChanges(
  sourceNode: AtomNode,
  revision: Revision | undefined,
): void {
  if (
    revision &&
    (RUNTIME.batchLock || sourceNode.observerRefs?.items.length === 1) &&
    !RUNTIME.orderingBatch &&
    !revision.atomOrder &&
    replayTraversal(sourceNode)
  )
    return;
  // Avoid queues while propagation has only one path to effects.
  let list = sourceNode.observerRefs;
  while (list) {
    if (list.items.length !== 1) {
      // A direct effect below the root can have a sibling with a shorter
      // former path. Defer the pair to the same ranking as a wider fork.
      if (list.items.length === 2 && list.live === 2) {
        const first = list.items[0]!.node;
        const second = list.items[1]!.node;
        if (first.type === NODE_TYPE_COMPUTED) {
          if (second.type === NODE_TYPE_COMPUTED) {
            const join = invalidateJoinedBranches(list, first, second);
            if (join) {
              list = join.observerRefs;
              continue;
            }
          } else if (
            (!revision?.atomOrder || list === sourceNode.observerRefs) &&
            notifyMixedPair(list, second, first)
          ) {
            return;
          }
        } else if (
          second.type === NODE_TYPE_COMPUTED &&
          (!revision?.atomOrder || list === sourceNode.observerRefs) &&
          notifyMixedPair(list, first, second)
        ) {
          return;
        }
      }
      propagateBranches(
        list,
        RUNTIME.batchLock > 0 && list === sourceNode.observerRefs,
        revision,
      );
      return;
    }
    const node: ObserverNode = list.items[0]!.node;
    list.lastRead = -1;
    if (node.type === NODE_TYPE_EFFECT) {
      notifyEffect(node);
      return;
    }
    if (node.status === COMPUTED_STATUS_STALE) return;
    invalidate(node, RUNTIME.epoch);
    list = node.observerRefs;
  }
}

// Only siblings reached by the live graph are eligible. Use the same
// breadth-first comparison as a batch, restricted to the written atom.
function orderSiblings(queue: EffectNode<any>[], revision: Revision): void {
  const positions = new Positions();
  const epoch = revision.changedAt;
  try {
    const rank = (node: EffectNode<any>) => {
      const source = node.ref!.source;
      return 'state' in source
        ? DIRECT
        : findPosition(source, epoch, epoch - 1, positions, revision).path;
    };
    if (queue.length === 2) {
      const first = queue[0],
        second = queue[1];
      if (comparePaths(rank(first), rank(second)) > 0) {
        queue[0] = second;
        queue[1] = first;
      }
      return;
    }
    const ranked = queue.map((node) => ({ node, path: rank(node) }));
    ranked.sort((a, b) => comparePaths(a.path, b.path));
    for (let i = 0; i < queue.length; i++) queue[i] = ranked[i].node;
  } finally {
    positions.clear();
  }
}

// Collect effects when their parent is discovered. Thus adjacent parents at
// the same depth contribute in FIFO order even when only some have children.
function collectEffects(list: Observers, queue: EffectNode<any>[]): void {
  if (list.flags & UNORDERED) restoreOrder(list);
  list.lastRead = -1;
  const items = list.items;
  for (let j = 0; j < items.length; j++) {
    const ref = items[j];
    if (!ref) continue;
    const effect = ref.node;
    if (
      effect.type === NODE_TYPE_EFFECT &&
      !effect.dirty &&
      !effect.isDestroyed
    ) {
      effect.dirty = true;
      queue.push(effect);
    }
  }
}

function propagateBranches(
  first: Observers,
  batchRoot: boolean,
  revision: Revision | undefined,
): void {
  const terminal = first.flags >= first.live * EFFECT_STEP;
  if (batchRoot && terminal) {
    // Paused schedulers keep the entire group dirty. Removal leaves a
    // subset of that group, while attachment or a fresh read sets lastRead
    // to a slot index. Never skip a mixed list with computed readers.
    if (first === RUNTIME.scheduledGroup && first.lastRead === -1) return;
    if (first.flags & UNORDERED) restoreOrder(first);
    first.lastRead = -1;
    const items = first.items;
    for (let i = 0; i < items.length; i++) {
      const ref = items[i];
      // Effect edges are the effects themselves. Sparse slots are empty.
      if (ref) notifyEffect(ref as EffectRef);
    }
    RUNTIME.scheduledGroup = first;
    return;
  }

  // Keep an independent delivery snapshot: callbacks can destroy a sibling,
  // compact the live list, or start another traversal.
  const queue: EffectNode<any>[] = [];
  if (!batchRoot && first.flags >= EFFECT_STEP) collectEffects(first, queue);
  if (!terminal) markBranches(first, queue, batchRoot);
  if (queue.length) dispatchMarked(queue, revision);
}

// Link only lists with computations. No callback runs during the marking pass.
function markBranches(
  first: Observers,
  queue: EffectNode<any>[],
  direct = false,
): void {
  let current: Observers | undefined = first;
  let tail = first;
  try {
    while (current) {
      const list: Observers = current;
      if (list.flags & UNORDERED) restoreOrder(list);
      list.lastRead = -1;
      const items = list.items;
      for (let j = 0; j < items.length; j++) {
        const ref = items[j];
        if (!ref) continue;
        const node = ref.node;
        if (node.type !== NODE_TYPE_COMPUTED) {
          // Preserve the registration point relative to marked revisions on a mixed batch root.
          if (direct && list === first) notifyEffect(node);
          continue;
        }
        if (node.status === COMPUTED_STATUS_STALE) continue;
        const marker = node.revision;
        if (marker && marker.snapshot === undefined) {
          node.status = COMPUTED_STATUS_STALE;
          marker.changedAt = RUNTIME.epoch;
        } else invalidate(node, RUNTIME.epoch);
        const next = node.observerRefs;
        if (!next) continue;
        if (next.flags >= EFFECT_STEP) {
          // A single live effect owns the only slot after compaction.
          if (next.flags === EFFECT_STEP && next.live === 1) {
            next.lastRead = -1;
            const effect = next.items[0]! as EffectRef;
            if (!effect.dirty && !effect.isDestroyed) {
              effect.dirty = true;
              queue.push(effect);
            }
            continue;
          }
          collectEffects(next, queue);
          if (next.flags >= next.live * EFFECT_STEP) continue;
        }
        tail.nextList = next;
        tail = next;
      }
      current = list.nextList;
      list.nextList = undefined;
    }
  } finally {
    while (current) {
      const list: Observers = current;
      current = list.nextList;
      list.nextList = undefined;
    }
  }
}

function dispatchMarked(
  effectQueue: EffectNode<any>[],
  revision: Revision | undefined,
): void {
  // A later branch can enable batch ordering midway through the traversal.
  // Keep derived siblings together until all marked revisions are known.
  if (RUNTIME.orderingBatch) {
    // A read or another write inside the batch can rebuild the graph.
    // Share positions only for siblings reached by this propagation.
    const positions = new Positions();
    try {
      for (const effect of effectQueue)
        RUNTIME.queueBatchEffect(effect, positions);
    } finally {
      positions.clear();
    }
    return;
  }

  if (effectQueue.length > 1 && !RUNTIME.batchLock && revision?.atomOrder)
    orderSiblings(effectQueue, revision);

  deliverMarked(effectQueue);
}

function deliverMarked(effectQueue: EffectNode<any>[]): void {
  // All effects are now dirty. Nested writes cannot enqueue pending siblings twice.
  let i = 0;
  try {
    for (; i < effectQueue.length; i++) {
      const effect = effectQueue[i];
      effect.scheduler?.schedule(effect);
    }
  } catch (error) {
    finishNotifications(effectQueue, i + 1, error);
  }
}

// A synchronous onError may throw before the remaining dirty siblings
// have reached their schedulers. Future writes would skip those siblings.
function finishNotifications(
  queue: EffectNode<any>[],
  start: number,
  firstError: unknown,
): never {
  for (let i = start; i < queue.length; i++) {
    try {
      scheduleEffect(queue[i]);
    } catch {
      // Keep the original error while finishing the remaining deliveries.
    }
  }
  throw firstError;
}

//
// COMPUTE
//

/**
 * Create a computed `Atom` which derives a reactive value from an expression.
 *
 * @param computation A pure function that returns a value
 * @param options ComputeOptions
 */
export const compute: ComputeFn = function <T>(
  computation: Computation<T>,
  options?: ComputeOptions<T>,
): Atom<T> {
  const node: ComputedNode<T> = {
    checkedAt: RUNTIME.epoch,
    inputMask: 0,
    revision: undefined,
    observerRefs: undefined,
    computation,
    dependencies: NO_INPUTS,
    reads: 0,
    bySource: undefined,
    previousOrder: undefined,
    batchPosition: undefined,
    equal: options?.equal,
    id: RUNTIME.nextId++,
    label: options?.label,
    status: COMPUTED_STATUS_STALE,
    type: NODE_TYPE_COMPUTED,
    value: undefined as any,
    valueState: COMPUTED_VALUE_UNSET,
    version: 0,
  };

  return createComputedAtom(node);
};

function createComputedAtom<T>(node: ComputedNode<T>): Atom<T> {
  const computed = (getComputedValue<T>).bind(node) as Atom<T>;
  computed[ATOM_SYMBOL] = node;

  return computed;
}

// A write invalidates downstream readers once. A later reset can still
// clear this node's cache, but must not clear those earlier readers.
function invalidate(node: ComputedNode<any>, epoch: number): void {
  node.status = COMPUTED_STATUS_STALE;
  if (node.revision) {
    if (RUNTIME.batchLock && node.revision.snapshot !== undefined) {
      RUNTIME.orderingBatch = true;
      if (
        node.observerRefs?.live &&
        !node.revision.changedAt &&
        !node.revision.snapshot
      ) {
        rememberActive(node, node.revision, epoch);
      }
    }
    if (node.revision.snapshot !== undefined)
      node.revision.changedBeforeRead = RUNTIME.nextOrder;
    node.revision.changedAt = epoch;
  }
}

function clearComputedCache(node: ComputedNode<any>): void {
  node.value = undefined;
  node.valueState = COMPUTED_VALUE_UNSET;
}

function resetComputed<T>(node: ComputedNode<T>): void {
  beginReset();
  invalidate(node, RUNTIME.epoch);
  if (node.revision) node.revision.cleared = true;
  clearComputedCache(node);

  // onDestroy may immediately resubscribe to this same computation.
  for (const ref of node.dependencies) disconnect(ref);
  node.dependencies = NO_INPUTS;
  node.reads = 0;
  node.bySource = undefined;
  earlierOrders.delete(node);
  node.previousOrder = undefined;
}

// A long gap normally requires validating every dependency. Even if the
// value is unchanged, advancing a child's checkedAt can expire a former
// position used during batch delivery. Skip only a proven plain chain.
function unchangedChain(node: ComputedNode<any>, since: number): boolean {
  if (node.inputMask === -1 || node.dependencies.length !== 1) return false;
  let bits = node.inputMask & 0xffff;
  while (bits) {
    const bit = 31 - Math.clz32(bits);
    if (RUNTIME.lastInputWrite[bit] > since) return false;
    bits ^= 1 << bit;
  }

  const first = node.dependencies[0];
  if ('state' in first.source) return true;
  const marker = first.revision!;
  if (marker !== first.source.revision) return false;
  if (marker.plainChain) return true;

  // Limit speculative work on long paths and cycles. The marker stores
  // no node references and is shared by all readers of this input.
  let current = first.source;
  for (let depth = 0; depth < 32; depth++) {
    if (current.previousOrder || current.dependencies.length !== 1)
      return false;
    const input = current.dependencies[0].source;
    if ('state' in input) {
      marker.plainChain = true;
      return true;
    }
    current = input;
  }
  return false;
}

// Each source contributes one bit in each half of the mask. For recent
// writes both bits must match before checking exact revisions.
function unaffectedByWrites(node: ComputedNode<any>, epoch: number): boolean {
  const since = node.checkedAt;
  if (since < lastDestruction || epoch <= since) return false;
  if (epoch - since > 32) return unchangedChain(node, since);
  const mask = node.inputMask;
  do {
    const changed = RUNTIME.recentMasks[epoch & 31];
    if ((mask & changed) === changed) return false;
  } while (--epoch > since);
  return true;
}

// Only internal data is inspected here. No computation or callback runs
// until every visited node has been popped, including on early invalidation.
const validationPath: ComputedNode<any>[] = [];
const resumeAt: number[] = [];

function needsRefresh(node: ComputedNode<any>): boolean {
  const epoch = RUNTIME.epoch;

  const checkResets = node.checkedAt < lastDestruction;
  let current = node;
  let index = 0;

  for (;;) {
    if (index === current.dependencies.length) {
      if (current.status <= COMPUTED_STATUS_STABLE) current.checkedAt = epoch;
      if (!validationPath.length) return node.status === COMPUTED_STATUS_STALE;
      current = validationPath.pop()!;
      index = resumeAt[validationPath.length];
      continue;
    }

    const ref = current.dependencies[index++];
    const source = ref.source;
    const change = ref.revision!;
    if (source.revision === change && !change.changedAt) {
      if ('state' in source) continue;
      if (source.checkedAt !== epoch && !source.observerRefs?.live) {
        if (unaffectedByWrites(source, epoch)) {
          source.checkedAt = epoch;
          continue;
        }
        // Ordinary changes return early. After teardown the parent also
        // needs to inspect the child's revision marker on the way back.
        resumeAt[validationPath.length] = checkResets ? index - 1 : index;
        validationPath.push(current);
        current = source;
        index = 0;
      }
      continue;
    }

    if (!checkResets) {
      invalidate(current, epoch);
      while (validationPath.length) {
        invalidate(validationPath.pop()!, epoch);
      }
      return true;
    }

    // A later input may have been destroyed even if an earlier one changed.
    // In that case the old result must not participate in equality checks.
    current.status = COMPUTED_STATUS_STALE;
    const marker = current.revision;
    // For a detached computation inputs are visited in read order. Only
    // the first event in time reached its readers before they detached.
    if (marker && (!marker.changedAt || change.changedAt < marker.changedAt)) {
      marker.changedAt = change.changedAt;
      marker.cleared = change.cleared;
    }
    if (change.cleared) clearComputedCache(current);
  }
}

// A shallow, ordinary read needs no explicit stack. Stop at a fixed
// depth and let the iterative walk handle the remainder. A reset must
// inspect all inputs even after the first change.
function inputsChanged(
  node: ComputedNode<any>,
  epoch: number,
  depth: number,
): boolean {
  const inputs = node.dependencies;
  for (let i = 0; i < inputs.length; i++) {
    const ref = inputs[i];
    const source = ref.source;
    if (ref.revision !== source.revision || ref.revision!.changedAt) {
      invalidate(node, epoch);
      return true;
    }
    if (
      'state' in source ||
      source.checkedAt === epoch ||
      source.observerRefs?.live
    )
      continue;
    if (unaffectedByWrites(source, epoch)) {
      source.checkedAt = epoch;
      continue;
    }
    if (
      depth > 0 ? inputsChanged(source, epoch, depth - 1) : needsRefresh(source)
    ) {
      invalidate(node, epoch);
      return true;
    }
  }
  if (node.status <= COMPUTED_STATUS_STABLE) node.checkedAt = epoch;
  return node.status === COMPUTED_STATUS_STALE;
}

function refreshDetached(node: ComputedNode<any>): boolean {
  if (unaffectedByWrites(node, RUNTIME.epoch)) {
    node.checkedAt = RUNTIME.epoch;
    return false;
  }
  return node.checkedAt >= lastDestruction
    ? inputsChanged(node, RUNTIME.epoch, 10)
    : needsRefresh(node);
}

// A temporary recovery link forwards invalidation only. It never performs a
// user computation and is dropped when the reader resumes its ordinary path.
const recoveryLink = () => undefined;

// Retrying an observed error from the other end of a cycle can reverse
// the failed path. Keep the current acyclic inputs until a write makes the
// computation stale. Only nested retries need this check.
function preserveFailedPath(node: ComputedNode<any>): boolean {
  const reader = RUNTIME.activeObserver;
  if (reader?.type !== NODE_TYPE_COMPUTED || !node.observerRefs?.live) {
    return false;
  }

  // Following an existing edge cannot close a new cycle. Walk the path
  // once on the missing edge, not once per failed node on a long chain.
  if (findInput(reader, node)) return false;

  const pending = new Set([node]);
  let hasInputs = false;
  let closes = false;
  for (const current of pending) {
    for (const { source, retired } of current.dependencies) {
      if (retired) continue;
      if ('state' in source) {
        if (source.state === ATOM_STATE_ALIVE) hasInputs = true;
      } else if (source.status === COMPUTED_STATUS_COMPUTING) {
        closes = true;
      } else if (source.computation !== recoveryLink) pending.add(source);
    }
  }
  // If only the previous path has a live input, let that path retry
  // normally so the new reader can subscribe to it in dependency order.
  if (!closes || (!reader.reads && hasInputs)) return false;

  // Keep the distance from each live input to the failed reader. Flattening
  // the path would move it ahead of shorter paths in breadth-first delivery.
  // Local copies share only atom metadata, never the old callback or value.
  if (hasInputs) {
    const copies = new Map<ComputedNode<any>, ComputedNode<any>>();
    for (const current of pending) {
      const copy = getAtomNode(compute(recoveryLink)) as ComputedNode<any>;
      copy.status = COMPUTED_STATUS_STABLE;
      copy.valueState = COMPUTED_VALUE_SET;
      copy.inputMask = -1;
      copies.set(current, copy);
    }
    for (const [current, copy] of copies) {
      for (const { source, retired } of current.dependencies) {
        if (retired) continue;
        const input =
          'state' in source
            ? source.state === ATOM_STATE_ALIVE
              ? source
              : undefined
            : copies.get(source);
        if (input) registerInput(input, copy, undefined, copy.reads);
      }
    }
    registerInput(
      copies.get(node)!,
      reader,
      reader.dependencies[reader.reads],
      reader.reads,
    );
  }
  return true;
}

// Keep the computation in the getter. A separate evaluator would take
// an extra stack frame at each level of a deep chain.
function getComputedValue<T>(this: ComputedNode<T>): T {
  const node = this;
  const reader = RUNTIME.activeObserver;
  if (node.status !== COMPUTED_STATUS_LIVE) {
    if (node.status === COMPUTED_STATUS_STABLE) {
      if (node.valueState === COMPUTED_VALUE_ERROR)
        return retryFailed(node, reader);
      if (node.checkedAt !== RUNTIME.epoch) {
        // Only promote on an untracked hit. A short-lived input may
        // switch branches again before another reader reuses its cache.
        if (!node.observerRefs?.live) refreshDetached(node);
        else if (!reader) node.status = COMPUTED_STATUS_LIVE;
      } else if (
        !reader &&
        (node.observerRefs?.flags ?? 0) >= 2 * EFFECT_STEP
      ) {
        // A second untracked read in this epoch can precede many more.
        // Releasing the last reader demotes the cache back to stable.
        node.status = COMPUTED_STATUS_LIVE;
      }
    } else if (node.status === COMPUTED_STATUS_COMPUTING) {
      throw new Error('Detected cycle in computations');
    } else if (
      node.checkedAt < lastDestruction &&
      node.valueState === COMPUTED_VALUE_SET &&
      !node.observerRefs?.live
    ) {
      // An input may have been destroyed after the last reader left and
      // before a queued update. Check whether equality is still meaningful.
      needsRefresh(node);
    }

    if (node.status === COMPUTED_STATUS_STALE) {
      RUNTIME.activeObserver = node;
      node.status = COMPUTED_STATUS_COMPUTING;
      node.revision = undefined;
      node.reads = 0;
      node.inputMask = 0;
      try {
        commitComputedValue(node, node.computation());
      } catch (error) {
        failComputedValue(node, error);
      }
      RUNTIME.activeObserver = reader;
      node.checkedAt = RUNTIME.epoch;
      if (node.reads < node.dependencies.length) pruneDependencies(node);
      if (node.valueState === COMPUTED_VALUE_ERROR)
        return finishComputedRead(node, reader);
    }
  }
  if (!reader) return node.value;
  if (reader.type === NODE_TYPE_COMPUTED) {
    const pos = reader.reads;
    const inputs = reader.dependencies;
    // The chosen branch is already registered, even when its displaced
    // predecessor still occupies the next slot. Errors took the path above.
    if (pos === 2 && inputs[1].source === node) return node.value;
    const ref = inputs[pos];
    if (ref?.source === node) {
      readInput(node, reader, ref, pos);
      return node.value;
    }
  }
  return finishComputedRead(node, reader);
}

function commitComputedValue<T>(node: ComputedNode<T>, value: T): void {
  node.status = COMPUTED_STATUS_STABLE;
  const equal = node.equal ?? defaultEquals;
  if (node.valueState !== COMPUTED_VALUE_SET || !equal(node.value, value)) {
    node.value = value;
    node.valueState = COMPUTED_VALUE_SET;
    node.version = nextSafeInteger(node.version);
  }
}

function failComputedValue(node: ComputedNode<any>, error: unknown): void {
  node.status = COMPUTED_STATUS_STABLE;
  node.inputMask = -1;
  node.value = error;
  node.valueState = COMPUTED_VALUE_ERROR;
  node.version = nextSafeInteger(node.version);
}

// Retrying can replace a revision without a write. When the retry also
// fails, preserve the previous marker for readers with a cached fallback.
function retryFailed<T>(
  node: ComputedNode<T>,
  reader: ObserverNode | undefined,
): T {
  if (preserveFailedPath(node)) throw node.value;
  const retry =
    node.checkedAt === RUNTIME.epoch ||
    !!node.observerRefs?.live ||
    !needsRefresh(node);
  const previous = retry ? node.revision : undefined;
  RUNTIME.activeObserver = node;
  node.status = COMPUTED_STATUS_COMPUTING;
  node.revision = undefined;
  node.reads = 0;
  node.inputMask = 0;
  try {
    const value = node.computation();
    if (previous) previous.changedAt = RUNTIME.epoch || -1;
    commitComputedValue(node, value);
  } catch (error) {
    if (retry) node.revision = previous;
    failComputedValue(node, error);
  } finally {
    RUNTIME.activeObserver = reader;
    node.checkedAt = RUNTIME.epoch;
    if (node.reads < node.dependencies.length) pruneDependencies(node);
  }
  return finishComputedRead(node, reader);
}

function finishComputedRead<T>(
  node: ComputedNode<T>,
  observer: ObserverNode | undefined,
): T {
  if (observer) {
    if (observer.type === NODE_TYPE_COMPUTED) {
      const pos = observer.reads;
      const inputs = observer.dependencies;
      const next = inputs[pos];
      if (next?.source === node) {
        readInput(node, observer, next, pos);
      } else if (
        (!pos || inputs[pos - 1].source !== node) &&
        (pos < 2 || inputs[pos - 2].source !== node)
      ) {
        registerInput(node, observer, next, pos);
      }
    } else {
      registerEffect(node, observer);
    }
  }

  if (node.valueState === COMPUTED_VALUE_ERROR) {
    throw node.value;
  }

  return node.value;
}

// Initial subscription reads precede attachment. A lazy computed source
// with neither a live reader nor a saved path has no event to rank yet.
function keepDetachedOrder(node: ComputedNode<any>, ref: ObserverRef): boolean {
  const observer = RUNTIME.activeObserver;
  if (ref.retired || !observer) return false;
  const source = ref.source;
  if ('state' in source)
    return (
      !node.observerRefs ||
      !source.observerRefs?.live ||
      observer.type === NODE_TYPE_EFFECT
    );
  return (
    !node.observerRefs &&
    !!(source.observerRefs?.live || ref.revision?.snapshot)
  );
}

function replacePreviousOrder(
  node: ComputedNode<any>,
  removed: PreviousOrder | undefined,
): void {
  const previous = node.previousOrder;
  if (previous && (previous instanceof Map || !previous.revision.changedAt)) {
    archivePrevious(node, previous);
  }
  node.previousOrder = removed;
}

// 2.0 allows one last invalidation from the previous branch. Retain at
// most the preceding set of plain atoms while observed. Older branches
// and computed inputs (which could introduce a cycle) must be released.
function pruneDependencies(node: ComputedNode<any>): void {
  const inputs = node.dependencies;
  // With one unread input its own flag tells us whether the branch changed.
  let switched = false;
  if (node.reads + 1 === inputs.length) {
    // A single retained atom already occupies the final slot. Its mask
    // is still required even when it retired on an earlier evaluation.
    const last = inputs[node.reads];
    if (
      last.index >= 0 &&
      'state' in last.source &&
      last.revision === last.source.revision
    ) {
      node.inputMask |= last.source.inputMask;
      if (!last.retired) {
        last.retired = true;
        replacePreviousOrder(node, undefined);
      }
      return;
    }
    switched = !last.retired;
  } else if (node.observerRefs?.live) {
    for (let i = node.reads; i < inputs.length; i++) {
      if (!inputs[i].retired) {
        switched = true;
        break;
      }
    }
  }
  let removed: PreviousOrder | undefined;
  let write = node.reads;
  for (let i = write; i < inputs.length; i++) {
    const ref = inputs[i];
    if (
      ref.index >= 0 &&
      'state' in ref.source &&
      ref.revision === ref.source.revision &&
      (!switched || !ref.retired)
    ) {
      ref.retired = true;
      // A retired atom may still invalidate an active child of a lazy parent.
      node.inputMask |= ref.source.inputMask;
      ref.slot = write;
      inputs[write++] = ref;
    } else {
      // The last subscriber detached. Preserve only the number, even for
      // the most recent atom that still had a reverse link.
      if (
        ref.retired &&
        ref.index < 0 &&
        ref.revision === ref.source.revision
      ) {
        const revision = ref.revision!;
        revision.atomOrder ??= 'recent';
        revision.snapshot ??= null;
        archiveOrder(node, revision, ref.order);
      }
      // A subscription evaluates its reader before reconnecting. Both
      // ends may be detached. Avoid backdating a change first discovered
      // by a lazy read or competing with an already active branch.
      if (ref.index >= 0 || keepDetachedOrder(node, ref)) {
        const revision = ref.revision!;
        if (revision === ref.source.revision && !revision.changedAt) {
          if ('state' in ref.source) revision.atomOrder ??= 'recent';
          revision.snapshot ??= null;
          if (!removed) {
            removed = { revision, order: ref.order };
          } else {
            if (!(removed instanceof Map)) {
              const first = removed;
              removed = new Map();
              removed.set(first.revision, first.order);
            }
            removed.set(revision, ref.order);
          }
        }
        if (ref.index >= 0) disconnect(ref);
      }
      node.bySource?.delete(ref.source);
    }
  }
  if (removed || switched) replacePreviousOrder(node, removed);
  if (write + 1 === inputs.length) inputs.pop();
  else if (write < inputs.length) inputs.length = write;
  if (write <= 4) node.bySource = undefined;
}

//
// EFFECT
//

/**
 * Creates a new synchronous effect
 */
export const syncEffect: EffectFn = function <T>(
  source: Atom<T> | AtomList<T[]>,
  callback: EffectCallback<T>,
  options?: EffectOptions,
) {
  return effect(source as any, callback, { sync: true, ...options });
};

/**
 * Creates a new effect
 */
export const effect: EffectFn = function <T>(
  sourceArg: Atom<T> | AtomList<T[]>,
  callback: EffectCallback<T>,
  options?: EffectOptions,
) {
  const sourceAtom: Atom<any> = Array.isArray(sourceArg)
    ? combineAtoms(sourceArg)
    : sourceArg;

  const scheduler = options?.sync
    ? RUNTIME.syncScheduler
    : RUNTIME.asyncScheduler;

  let fxCallback: EffectCallback<T> = callback;

  if (options?.waitChanges) {
    let skipFirst = true;

    fxCallback = (value) => {
      if (skipFirst) {
        skipFirst = false;
      } else {
        callback(value);
      }
    };
  }

  const node: EffectNode<T> = {
    action: fxCallback,
    dirty: true,
    id: RUNTIME.nextId++,
    isDestroyed: false,
    label: options?.label,
    lastValueVersion: undefined,
    onDestroy: options?.onDestroy,
    onError: options?.onError,
    ref: undefined,
    node: undefined,
    source: undefined,
    index: -1,
    order: 0,
    scheduler,
    sourceAtom,
    type: NODE_TYPE_EFFECT,
  };

  try {
    scheduleEffect(node);
  } catch (error) {
    // A failed synchronous registration cannot return a subscription.
    try {
      destroyEffect(node);
    } catch {
      // Cleanup must not hide the initial failure.
    }
    throw error;
  }

  return createSubscription(node);
};

// Keep the handle outside the closure that captures callback for waitChanges.
function createSubscription(node: EffectNode<any>) {
  return {
    destroy: destroySubscription.bind(node),
  };
}

// Bind just the receiver. An extracted destroy function needs no closure
// environment or bound argument array and can be called without its handle.
function destroySubscription(this: EffectNode<any>): void {
  destroyEffect(this);
}

/**
 * @internal
 *
 * Destroys the effect
 */
export function destroyEffect<T>(node: EffectNode<T>): void {
  if (node.isDestroyed) {
    return;
  }

  node.isDestroyed = true;
  node.scheduler = undefined;
  node.sourceAtom = undefined;
  node.action = undefined;
  node.onError = undefined;
  if (node.ref) {
    removeEffect(node as EffectRef);
    node.ref = undefined;
    node.source = undefined;
  }

  const onDestroy = node.onDestroy;
  node.onDestroy = undefined;
  onDestroy?.();
}

/**
 * @internal
 *
 * Schedule the effect to be re-run
 */
export function notifyEffect<T>(node: EffectNode<T>): void {
  if (node.isDestroyed || node.dirty) return;
  node.dirty = true;
  scheduleEffect(node);
}

function scheduleEffect(node: EffectNode<any>): void {
  if (RUNTIME.orderingBatch) RUNTIME.queueBatchEffect(node);
  else node.scheduler?.schedule(node);
}

/**
 * @internal
 *
 * Execute the reactive expression in the context of this `AtomEffect`.
 *
 * Should be called by the user scheduling algorithm when the provided
 * `scheduler` TaskScheduler is called.
 */
export function runEffect<T>(node: EffectNode<T>): void {
  if (!node.dirty) {
    return;
  }

  node.dirty = false;

  if (node.isDestroyed || !node.action || !node.sourceAtom) {
    return;
  }

  const onError = node.onError;
  let sourceValue: any;
  let resultError;
  let isResultError;

  // An effect always reads the same single source (including combineAtoms).
  // Only the first read has to discover the edge.
  const ref = RUNTIME.activeObserver === undefined ? node.ref : undefined;
  try {
    if (ref) {
      sourceValue = node.sourceAtom();
    } else {
      sourceValue = RUNTIME.runAsTracked(node, node.sourceAtom);
    }
  } catch (error) {
    isResultError = true;
    resultError = error;
  }
  if (node.isDestroyed) return;
  if (ref) recordEffectRead(ref);

  try {
    const sourceVersion =
      node.ref?.source.version ?? getAtomNode(node.sourceAtom).version;
    if (node.lastValueVersion === sourceVersion) {
      // Value is not changed
      return;
    }
    node.lastValueVersion = sourceVersion;

    if (!isResultError) {
      node.action(sourceValue);
    }
  } catch (error) {
    isResultError = true;
    resultError = error;
  }

  if (isResultError) {
    onError?.(resultError);
    return;
  }
}
