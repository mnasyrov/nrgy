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
};

// Readers share a marker only for the revision they actually observed.
// A lazy parent can skip many resets without a log of prior revisions.
type Revision = {
  owner?: Owner;
  linear?: Owner;
  // A detached reader verified a chain of single inputs ending at an atom.
  plainChain?: true;
  changedAt: number;
  cleared?: boolean;
  // Only allocated for reads during synchronous source teardown.
  teardownReaders?: Map<ComputedNode<any>, Revision>;
  teardownErrorVersion?: number;
};

// A registered effect occupies its own slot in the source's list.
type EffectRef = EffectNode<any> & ObserverRef;
type Source = AtomNode | ComputedNode<any>;
type Observers = {
  items: (ObserverRef | undefined)[];
  live: number;
  effects: number;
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
// Reserved only while a checkpoint is queued. Live cache hits and ordinary
// stale reads need no shared pending-state lookup.
const COMPUTED_STATUS_HELD = 3;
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
  checkedAt: number;
  equal: ValueEqualityFn<T> | undefined;
  value: any;
  cache: Entry | undefined;
  valueState:
    | typeof COMPUTED_VALUE_UNSET
    | typeof COMPUTED_VALUE_SET
    | typeof COMPUTED_VALUE_ERROR;
  status:
    | typeof COMPUTED_STATUS_LIVE
    | typeof COMPUTED_STATUS_STABLE
    | typeof COMPUTED_STATUS_COMPUTING
    | typeof COMPUTED_STATUS_STALE
    | typeof COMPUTED_STATUS_HELD;
};

/** @internal */
export type EffectNode<T> = {
  type: typeof NODE_TYPE_EFFECT;
  id: number;
  label: string | undefined;
  node?: EffectNode<any>;
  source?: Source;
  index?: number;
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
  // Fixed-size write history contains only bit masks, never sources.
  readonly recentMasks = new Int32Array(32);
  // Last write that consumed a tracked atom revision per low mask bit.
  readonly lastInputWrite = new Float64Array(16);

  /** @readonly */
  activeObserver: ObserverNode | undefined;

  // A computation can still be running behind an effect source or untracked read.
  hasOuterComputation = false;

  /** @readonly */
  batchLock: number = 0;
  // Keep the first two groups and the most recent overflow group.
  scheduledGroup: Observers | undefined;
  secondGroup: Observers | undefined;
  latestGroup: Observers | undefined;

  /**
   * Switch dependency tracking without lifting an enclosing computation's write guard.
   */
  runWithObserver<T>(node: ObserverNode | undefined, fn: () => T): T {
    const prev = this.activeObserver;
    if (prev?.type === NODE_TYPE_COMPUTED) excludeStop(prev);
    const outer = this.hasOuterComputation;
    this.hasOuterComputation = outer || prev?.type === NODE_TYPE_COMPUTED;
    this.activeObserver = node;

    try {
      return fn();
    } finally {
      this.activeObserver = prev;
      this.hasOuterComputation = outer;
    }
  }

  /**
   * Run a function in an untracked context
   */
  runAsUntracked<T>(fn: () => T): T {
    return this.runWithObserver(undefined, fn);
  }

  batch<T>(fn: () => T): T {
    let failed = false;
    try {
      this.batchLock++;

      if (this.batchLock === 1) {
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
        this.secondGroup = undefined;
        this.latestGroup = undefined;
        runSchedulers(
          this.syncScheduler.resume,
          this.asyncScheduler.resume,
          this.microtaskScheduler.resume,
          failed,
        );
      }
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
  if (
    !scalar(root.value) &&
    !teardownDepth &&
    root.reads === 1 &&
    root.dependencies.length === 1 &&
    'dependencies' in root.dependencies[0].source &&
    releaseChain(root)
  )
    return;
  const first = root;
  // An unshared chain needs neither a pending stack nor a branch scan.
  // Stop when detach finds another reader. Branches and unread tails
  // still need the general walk.
  while (root.reads === 1 && root.dependencies.length === 1) {
    const next = detach(root.dependencies[0]);
    if (root.status === COMPUTED_STATUS_LIVE)
      root.status = COMPUTED_STATUS_STABLE;
    if (root.revision?.owner?.parents)
      reconnectOwner(root, root.revision.owner);
    if (first !== root && typeof root.value !== 'number') park(root);
    if (!next) {
      park(first);
      return;
    }
    root = next;
  }
  updateUpstream(root, false);
  if (first !== root) park(first);
}

// A chain with no other readers is already on its way to becoming
// detached. Parking an intermediate node before unlinking the next
// one would treat that next node as a live checkpoint. Check the
// entire path before changing any edge so the usual walk can take over.
function releaseChain(first: ComputedNode<any>): boolean {
  let last = first;
  for (;;) {
    if (
      last.dependencies.length !== 1 ||
      last.reads !== 1 ||
      last.status > COMPUTED_STATUS_STABLE ||
      last.valueState !== COMPUTED_VALUE_SET ||
      last.equal ||
      last.cache ||
      last.revision?.owner ||
      scalar(last.value)
    )
      return false;
    const ref = last.dependencies[0];
    const source = ref.source;
    const revision = ref.revision;
    if (
      !revision ||
      revision.changedAt ||
      revision.teardownErrorVersion ||
      source.revision !== revision ||
      ref.index < 0 ||
      source.observerRefs?.items[ref.index] !== ref
    )
      return false;
    if ('state' in source) break;
    if (source.observerRefs.live !== 1) return false;
    last = source;
  }

  // As in linearOwner, the atom revokes the indirect entries only after
  // live teardown callbacks. Its direct reader uses the ordinary table.
  const origin = last.dependencies[0].revision!;
  const owner = (origin.linear ??= {});
  const values = (owner.values ??= new WeakMap());
  let node = first;
  let previous: unknown;
  let entry: Entry | undefined;
  while (node !== last) {
    const next = detach(node.dependencies[0])!;
    node.status = COMPUTED_STATUS_STABLE;
    // Equal references in this immutable revision expire together.
    if (!entry || previous !== node.value) {
      entry = { owner, last: true };
      values.set(entry, node.value);
      previous = node.value;
    }
    node.cache = entry;
    node.value = undefined;
    node = next;
  }
  detach(last.dependencies[0]);
  last.status = COMPUTED_STATUS_STABLE;
  park(last);
  return true;
}

// A long chain can have been cached one node at a time before subscription.
function updateUpstream(root: ComputedNode<any>, active: boolean): void {
  if (active) {
    while (root.dependencies.length === 1 && root.reads === 1) {
      const single = attach(root.dependencies[0]);
      if (!single) return;
      root = single;
    }
  }
  let pending: ComputedNode<any>[] | undefined;
  let current: ComputedNode<any> | undefined = root;
  while (current) {
    let next: ComputedNode<any> | undefined;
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
      if (current.reads < current.dependencies.length) {
        pruneDependencies(current);
      }
      if (current.revision?.owner?.parents)
        reconnectOwner(current, current.revision.owner);
      park(current);
    }
    current = next ?? pending?.pop();
  }
}

function attach(ref: ObserverRef): ComputedNode<any> | undefined {
  if (ref.index >= 0) return undefined;
  const source = ref.source;
  let list = source.observerRefs;
  if (traversals) forgetTraversals(list);
  if ('dependencies' in source && !list?.live) {
    if (source.cache) {
      const holder = source.cache.owner;
      source.value = cached(source, true);
      if (holder.resetOnly) endOwner(holder, true);
    }
    const group = source.revision?.owner;
    if (group?.parents) {
      for (const parent of group.parents) disconnectOwner(parent, group);
      group.parents = [];
      group.priorWrite = false;
    }
  }
  if (!list) {
    ref.index = 0;
    list = {
      items: [ref],
      live: 1,
      effects: 0,
      nextList: undefined,
    };
    source.observerRefs = list;
  } else {
    // A new reader was not part of the group scheduled by the last write.
    if (list === RUNTIME.scheduledGroup) RUNTIME.scheduledGroup = undefined;
    if (list === RUNTIME.secondGroup) RUNTIME.secondGroup = undefined;
    if (list === RUNTIME.latestGroup) RUNTIME.latestGroup = undefined;
    ref.index = list.items.length;
    list.items.push(ref);
    list.live++;
  }
  return list.live === 1 && 'dependencies' in source ? source : undefined;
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
    list.effects--;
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
  list.effects = 0;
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
    // Short lists change often. Keep them packed and maintain attachment order.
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

  // There are exactly live entries. A full suffix of that size proves
  // that every preceding slot is empty, without scanning a long prefix.
  // A live first slot already disproves this when there are gaps.
  if (!items[0] && !items.includes(undefined, gaps)) {
    const dense = items.slice(gaps);
    list.items = dense;
    for (let i = 0; i < dense.length; i++) dense[i]!.index = i;
    return;
  }

  let write = 0;
  for (let read = 0; read < items.length; read++) {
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
function revisionOf(source: Source): Revision {
  return (source.revision ??= {
    changedAt: 0,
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
  };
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

// Swap a displaced edge into the unread suffix to keep lookup indexed.
function placeInput(
  observer: ComputedNode<any>,
  source: Source,
  next: ObserverRef | undefined,
  pos: number,
  ref: ObserverRef | undefined,
) {
  const inputs = observer.dependencies;
  if (ref) {
    const displaced = inputs[pos];
    inputs[ref.slot!] = displaced;
    displaced.slot = ref.slot;
    inputs[pos] = ref;
  } else {
    ref = createRef(source, observer);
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

// Only a numeric hint. The identity of each moved edge is checked again.
let slidingReader = 0;

// The getter has checked the expected slot and the last two distinct
// inputs. Alternating reads can reuse both positions without a search.
function registerInput(
  source: Source,
  observer: ComputedNode<any>,
  next: ObserverRef | undefined,
  pos: number,
): void {
  const inputs = observer.dependencies;
  const index = observer.bySource;
  let ref: ObserverRef | undefined;
  if (index) {
    // Only the prefix [0, pos) belongs to this evaluation. Repeated
    // reads of shared inputs can skip the lookup once this prefix exists.
    if (
      pos >= 3 &&
      (inputs[0].source === source ||
        inputs[1].source === source ||
        inputs[2].source === source)
    )
      return;
    if (
      observer.id === slidingReader &&
      pos + 1 < inputs.length &&
      inputs[pos + 1].source === source
    )
      ref = inputs[pos + 1];
    else {
      ref = index.get(source);
      if (pos < 3) slidingReader = ref?.slot === pos + 1 ? observer.id : 0;
    }
  } else if (pos === 1 && inputs.length <= 3) {
    // For a selector and two alternatives, the getter has already
    // checked the first two positions.
    if (inputs.length === 3 && inputs[2].source === source) ref = inputs[2];
  } else {
    ref = findInput(observer, source);
  }
  if (ref && ref.slot! < pos) return;
  readInput(
    source,
    observer,
    placeInput(observer, source, next, pos, ref),
    pos,
  );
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
  }
}

function registerEffect(source: Source, observer: EffectNode<any>): void {
  if (observer.isDestroyed || observer.source) return;
  // Array inputs have already been combined into one source by effect().
  // Each effect owns just one edge, active only between registration and removal.
  observer.node = observer;
  observer.source = source;
  const ref = observer as EffectRef;
  // Count effects only when their single edge is attached or removed.
  const root = attach(ref);
  // Commit the counter before traversing upstream, even if activation fails.
  source.observerRefs!.effects++;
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
 * Error thrown for writes during computation or tracked source evaluation.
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

// Only a settled live reader can have a fully retired suffix. During
// evaluation even equal() can destroy an input before pruning has run.
// A moved retired edge is still outside the ordered, active prefix.
function removeRetired(node: ComputedNode<any>, ref: ObserverRef): void {
  const inputs = node.dependencies;
  const slot = ref.slot;
  if (
    RUNTIME.activeObserver ||
    RUNTIME.hasOuterComputation ||
    node.status !== COMPUTED_STATUS_LIVE ||
    slot === undefined ||
    slot < node.reads ||
    inputs[slot] !== ref ||
    !inputs[inputs.length - 1].retired
  ) {
    pruneDependencies(node);
    return;
  }
  const last = inputs.pop()!;
  if (last !== ref) {
    inputs[slot] = last;
    last.slot = slot;
  }
  node.bySource?.delete(ref.source);
  if (inputs.length <= 4) node.bySource = undefined;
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
  if (list.effects === list.live) {
    for (let i = list.items.length - 1; i >= 0; i--) {
      const ref = list.items[i];
      if (ref) {
        ref.index = -1;
        pending.push(ref);
      }
    }
    list.items.length = 0;
    list.live = list.effects = 0;
    return;
  }
  // Snapshot membership before the first onDestroy can update a sibling.
  for (let i = 0; i < list.items.length; i++) {
    const ref = list.items[i];
    if (!ref) continue;
    ref.index = -1;
    if (ref.node.type === NODE_TYPE_COMPUTED && ref.retired) {
      list.items[i] = undefined;
      removeRetired(ref.node, ref);
    }
  }
  // Queue siblings in reverse so descendants always run before the next
  // sibling. Each destruction owns its stack, including reentrant calls.
  for (let i = list.items.length - 1; i >= 0; i--) {
    const ref = list.items[i];
    if (ref) pending.push(ref);
  }
  list.items.length = 0;
  list.live = list.effects = 0;
}

// A callback may detach an active sibling whose reset has already been
// scheduled. That sibling must keep its place in the original delivery.
type ResetFrame = { pending: ObserverRef[]; inputs?: Set<ObserverRef> };
const resetFrames: ResetFrame[] = [];
function awaitsReset(node: ComputedNode<any>): boolean {
  for (let i = resetFrames.length - 1; i >= 0; i--) {
    const group = resetFrames[i];
    // A nested destroy can reset the node before this callback returns.
    // A new evaluation then owns different input slots and must subscribe
    // to its own writes, even if the node appears in the old snapshot.
    const inputs = (group.inputs ??= new Set(group.pending));
    for (const ref of node.dependencies) if (inputs.has(ref)) return true;
  }
  return false;
}
function destroyObserverRefs(
  sourceNode: BaseSourceNode,
): { error: unknown } | undefined {
  const list = sourceNode.observerRefs;
  if (!list) return;
  if (!list.live) {
    if (traversals) forgetTraversals(list);
    sourceNode.observerRefs = undefined;
    return;
  }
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
      } else {
        // A queued write keeps its delivery and its original equality test.
        if (ref.revision?.cleared) clearComputedCache(node);
        else if (!node.observerRefs?.live) {
          // An earlier callback can cancel the queued effect while this
          // slot is pending. Complete its deferred last unsubscribe now.
          park(node);
        }
        // takeObservers detached the input, but this pending parent can
        // reuse its slot on the next read. Restore a surviving computed
        // edge only if a previous callback has not replaced it.
        if (
          'dependencies' in ref.source &&
          node.observerRefs?.live &&
          ref.index < 0 &&
          node.dependencies[ref.slot!] === ref
        ) {
          connect(ref);
        }
      }
    } else {
      node.source = undefined;
      // An already queued final value must still be delivered.
      if (node.dirty) continue;
      const track = node.onDestroy && pending.length;
      if (track) resetFrames.push({ pending });
      try {
        destroyEffect(node);
      } catch (error) {
        // A failing onDestroy must not leave siblings attached to other inputs.
        failure ??= { error };
      } finally {
        if (track) resetFrames.pop();
      }
    }
  }
  return failure;
}

let lastDestruction = 0;
// PREDESTROY reads are temporarily notified by writes to the dying atom.
// A sibling reset cannot settle that marker before this delivery finishes.
let teardownDepth = 0;
let pendingOwners: Set<Owner> | undefined;

// A callback earlier in the cascade may have read a detached parent.
// Every subsequent reset must be visible before the next callback can
// reuse that cache, even when no atom was written between the two reads.
function beginReset(): void {
  if (pendingStop) resumePropagation();
  RUNTIME.epoch = nextSafeInteger(RUNTIME.epoch);
  if (deferredWrites) finishDeferredWrites();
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
  teardownDepth++;
  const former = node.revision?.linear;
  if (node.revision) {
    node.revision.changedAt = lastDestruction;
    node.revision.cleared = true;
    if (node.revision.owner) endOwner(node.revision.owner, true);
    node.revision = undefined;
  }

  let failure = destroyObserverRefs(node);
  // A prior effect may read a still-live linear path during teardown.
  // Let the active cascade establish its order before revoking the root.
  if (former) endOwner(former, true);
  traversals?.delete(node);
  try {
    storage.onDestroy?.();
  } catch (error) {
    failure ??= { error };
  } finally {
    // A last read without a subsequent write has no more work to do.
    node.revision = undefined;
    node.state = ATOM_STATE_DESTROYED;
    if (!--teardownDepth && pendingOwners) {
      const waiting = pendingOwners;
      pendingOwners = undefined;
      for (const guard of waiting) if (!guard.ended) endOwner(guard, true);
    }
  }
  if (failure) throw failure.error;
}

// A cleanup can read a computation, write, then read and write again.
// Track just the current evaluation, without reconnecting the dying atom.
function trackTeardownRead(source: AtomNode, reader: ComputedNode<any>): void {
  reader.inputMask |= source.inputMask;
  const readers = (revisionOf(source).teardownReaders ??= new Map());
  const seen = revisionOf(reader);
  seen.teardownErrorVersion = nextSafeInteger(reader.version);
  readers.set(reader, seen);
}

function invalidateTeardownReads(source: AtomNode, revision: Revision): void {
  const readers = revision.teardownReaders;
  if (!readers) return;
  if (pendingStop) resumePropagation();
  const items: ObserverRef[] = [];
  for (const [node, seen] of readers) {
    // A failed retry can restore an older marker for parents that caught
    // the error. Each failure still increments the version exactly once.
    if (
      node.valueState === COMPUTED_VALUE_ERROR
        ? node.version === seen.teardownErrorVersion
        : node.revision === seen
    ) {
      // The dying input has no ordinary edge. The result can be inline
      // or in another input's shared table. Drop only this reader's key.
      if (
        !node.observerRefs?.live &&
        (!node.equal || node.valueState === COMPUTED_VALUE_ERROR)
      )
        discardStale(node);
      items.push({ node, source, index: -1 });
    }
  }
  // commitAtomValue already detached this revision. A synchronous effect
  // that reads again will therefore join the next write's own snapshot.
  if (items.length)
    propagateBranches({ items, live: items.length, effects: 0 }, false);
}

// The entire list belongs to this pass. There is no unread edge to move.
function appendFresh(
  node: Source,
  observer: ComputedNode<any>,
  pos: number,
): void {
  const inputs = observer.dependencies;
  if (observer.bySource) {
    if (observer.bySource.has(node)) return;
  } else {
    // Both callers already checked the last two inputs.
    for (let i = 0; i < pos - 2; i++) {
      if (inputs[i].source === node) return;
    }
  }
  const ref = createRef(node, observer);
  ref.slot = pos;
  if (pos >= 16 && !observer.bySource) {
    observer.bySource = new Map();
    for (const item of inputs) observer.bySource.set(item.source, item);
  }
  observer.bySource?.set(node, ref);
  if (pos === 0) {
    // Start with room for a second dependency on V8. The pop leaves
    // exactly one edge, regardless of how the engine manages capacity.
    const slots = [ref, ref];
    slots.pop();
    observer.dependencies = slots;
  } else inputs.push(ref);
  observer.reads = pos + 1;
  observer.inputMask |= node.inputMask;
  if (observer.observerRefs?.live) connect(ref);
}

function getAtomValue<T>(storage: AtomStorage<T>): T {
  const observer = RUNTIME.activeObserver;
  if (observer === undefined) return storage.value;
  const node = storage.node;
  if (node.state !== ATOM_STATE_ALIVE) {
    if (observer.type === NODE_TYPE_COMPUTED) {
      excludeStop(observer);
      if (node.state === ATOM_STATE_PREDESTROY)
        trackTeardownRead(node, observer);
    }
    return storage.value;
  }
  if (observer.type !== NODE_TYPE_COMPUTED) {
    registerEffect(node, observer);
    return storage.value;
  }

  // Only computations track a sequence of distinct inputs.
  const pos = observer.reads;
  const inputs = observer.dependencies;
  // A selector can alternate with its branch without advancing the prefix.
  if (pos === 2 && inputs[0].source === node) return storage.value;
  const next = inputs[pos];
  if (next?.source === node) {
    // A retired input must rejoin the active prefix even on a revision hit.
    if (next.revision === node.revision && !next.retired) {
      observer.reads = pos + 1;
      observer.inputMask |= node.inputMask;
    } else {
      readInput(node, observer, next, pos);
    }
  } else if (
    (!pos || inputs[pos - 1].source !== node) &&
    (pos <= 2 || inputs[pos - 2].source !== node)
  ) {
    if (pos === inputs.length) {
      appendFresh(node, observer, pos);
    } else {
      registerInput(node, observer, next, pos);
    }
  }
  return storage.value;
}

function canWriteAtom(node: AtomNode): boolean {
  if (node.state === ATOM_STATE_DESTROYED) return false;
  const observer = RUNTIME.activeObserver;
  if (
    RUNTIME.hasOuterComputation ||
    (observer &&
      (node.state === ATOM_STATE_ALIVE || observer.type === NODE_TYPE_COMPUTED))
  ) {
    throw new AtomUpdateError(getSourceAtomNodeLabel(node));
  }
  return true;
}

function applyAtomValue<T>(storage: AtomStorage<T>, newValue: T): void {
  const equal = storage.equal;
  if (equal) {
    // Like an updater, a user comparator can destroy its own source.
    if (
      equal(storage.value, newValue) ||
      storage.node.state === ATOM_STATE_DESTROYED
    )
      return;
  } else if (defaultEquals(storage.value, newValue)) return;
  storage.value = newValue;
  commitAtomValue(storage.node);
}

function setAtomValue<T>(storage: AtomStorage<T>, newValue: T): void {
  if (canWriteAtom(storage.node)) applyAtomValue(storage, newValue);
}

function mutateAtomValue<T>(
  storage: AtomStorage<T>,
  mutator: (value: T) => void,
): void {
  const node = storage.node;
  if (canWriteAtom(node)) {
    mutator(storage.value);
    commitAtomValue(node);
  }
}

function updateAtomValue<T>(
  storage: AtomStorage<T>,
  updater: (value: T) => T,
): void {
  if (!canWriteAtom(storage.node)) return;
  const nextValue = updater(storage.value);
  // The updater itself can destroy the atom.
  if (storage.node.state !== ATOM_STATE_DESTROYED)
    applyAtomValue(storage, nextValue);
}

function commitAtomValue(node: AtomNode): void {
  node.version = nextSafeInteger(node.version);
  RUNTIME.epoch = nextSafeInteger(RUNTIME.epoch);
  if (deferredWrites) finishDeferredWrites();
  RUNTIME.recentMasks[RUNTIME.epoch & 31] = node.inputMask;

  const revision = node.revision;
  if (revision) {
    // The first write after a tracked read invalidates every reader of
    // this revision. Further writes have no new readers until revisionOf.
    RUNTIME.lastInputWrite[node.id & 15] = RUNTIME.epoch;
    revision.changedAt = RUNTIME.epoch;
    if (revision.owner) endOwner(revision.owner, false);
    if (revision.linear) endOwner(revision.linear, false);
    node.revision = undefined;
  }

  if (
    node.state !== ATOM_STATE_ALIVE ||
    node.observerRefs === undefined ||
    node.observerRefs.items.length === 0 ||
    (RUNTIME.batchLock > 0 &&
      (node.observerRefs === RUNTIME.scheduledGroup ||
        node.observerRefs === RUNTIME.secondGroup ||
        node.observerRefs === RUNTIME.latestGroup))
  ) {
    if (node.state === ATOM_STATE_PREDESTROY && revision)
      invalidateTeardownReads(node, revision);
    return;
  }

  propagateAtomChanges(node, revision);
}

// Two sole-reader paths can meet either at one of the two readers or
// at a third computation. In both cases there is one path to effects.
function invalidateJoinedBranches(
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
    // One reader also depends on the other. Mark both in attachment order.
    const downstream = join === right ? right : left;
    const epoch = RUNTIME.epoch;
    invalidate(left, epoch);
    invalidate(right, epoch);
    return downstream;
  }
  if (
    join !== peer ||
    join.type !== NODE_TYPE_COMPUTED ||
    join.status === COMPUTED_STATUS_STALE
  ) {
    return;
  }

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
  direct: EffectNode<any>,
  branch: ComputedNode<any>,
): boolean {
  const readers = branch.observerRefs;
  if (readers?.items.length !== 1) return false;
  const derived = readers.items[0]!.node;
  if (derived.type !== NODE_TYPE_EFFECT) return false;

  if (branch.status !== COMPUTED_STATUS_STALE) {
    invalidate(branch, RUNTIME.epoch);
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
const RESAMPLE_INTERVAL = 32;
const MISS_LIMIT = 8;
type PrefixSample = { versions: number[]; remaining: number };
type Traversal = {
  // Nonnegative checkpoint, -1 inactive, below -1 counts down to resampling.
  cut: number;
  // During a pause a chain keeps only the terminal version.
  probe: PrefixSample | number | undefined;
  // Every nonzero value requires revalidation. An interrupted attempt
  // (-1) gives us no evidence about the value, unlike a confirmed miss.
  misses: number;
  eager: ComputedNode<any>[] | undefined;

  linear: boolean;
  nodes: ComputedNode<any>[];
  effects: EffectNode<any>[];
};
let traversals: WeakMap<AtomNode, Traversal | number> | undefined;
let availableSlots = 0;
let nextTraversalEpoch = 0;

// One suspended traversal. An explicit read or graph edit restores
// ordinary invalidation before observing any value. No additional worklist.
let pendingStop: Traversal | undefined;
let checkingStop: Traversal | undefined;

// Normally this same computation runs under the first reader. A dynamic
// branch reading an ancestor on that stack is a cycle, even when the
// ancestor is still LIVE because we have suspended invalidation.
function checkStopCycle(route: Traversal, node: ComputedNode<any>): void {
  let parent = route.effects[0].source;
  while (parent && parent !== route.nodes[route.cut] && !('state' in parent)) {
    if (node === parent) {
      excludeStop(node);
      throw new Error('Detected cycle in computations');
    }
    parent = parent.dependencies[0]?.source;
  }
}
let failedStop: ComputedNode<any> | undefined;

// Opaque reads are uncommon. Remember these nodes weakly without
// changing the allocation or shape of ordinary computations.
let opaque: WeakSet<ComputedNode<any>> | undefined;

function excludeStop(node: ComputedNode<any>): void {
  if (opaque?.has(node)) return;
  (opaque ??= new WeakSet()).add(node);
  if (traversals && node.observerRefs?.live)
    forgetTraversals(node.observerRefs);
}

function scalar(value: unknown): boolean {
  return (
    value === null || (typeof value !== 'object' && typeof value !== 'function')
  );
}

// Take a bounded sample only when UtilPos builds a reusable traversal.
// Node versions are relative to their own prior values, never to a parent.
function samplePrefix(
  first: Observers,
  nodes: ComputedNode<any>[],
  effects: EffectNode<any>[],
): PrefixSample | undefined {
  if (nodes.length < 2 || first.live !== 1 || !effects.length) return;
  const scheduler = effects[0].scheduler;
  for (const effect of effects) if (effect.scheduler !== scheduler) return;
  const versions: number[] = [];
  for (let i = 0; i < 32 && i < nodes.length - 1; i++) {
    const node = nodes[i];
    const list = node.observerRefs!;
    if (list.effects || !list.live || node.reads !== 1 || node.equal) break;
    versions.push(node.version);
    if (list.live !== 1) break;
  }
  return versions.length ? { versions, remaining: 4 } : undefined;
}

// A miss can change the output type, reveal a new dependency or replace
// an entire branch. Check the shape again before the next attempted skip.
function eligible(route: Traversal, cut: number): boolean {
  const { nodes } = route;
  route.eager = undefined;
  const gate = nodes[cut];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (
      node.status !== COMPUTED_STATUS_LIVE ||
      node.valueState !== COMPUTED_VALUE_SET ||
      node.equal ||
      opaque?.has(node) ||
      node.inputMask === -1 ||
      !scalar(node.value)
    )
      return false;
    if (i > cut && node.reads > 1) {
      // A terminal reader of the checkpoint plus external atoms must run
      // even on equality. It cannot have any computed descendants.
      const list = node.observerRefs!;
      if (list.live !== list.effects || node.reads !== node.dependencies.length)
        return false;
      let usesGate = false;
      for (const ref of node.dependencies) {
        if (ref.retired) return false;
        if (ref.source === gate) usesGate = true;
        else if (!('state' in ref.source)) return false;
      }
      if (!usesGate) return false;
      (route.eager ??= []).push(node);
      continue;
    }

    if (
      node.reads !== 1 ||
      node.dependencies.length !== 1 ||
      node.dependencies[0].retired
    )
      return false;
  }
  if (route.eager?.length === nodes.length - cut - 1) return false;

  return true;
}

function pauseSampling(route: Traversal): void {
  route.cut = -1 - RESAMPLE_INTERVAL;
  route.probe = route.linear
    ? route.nodes[route.nodes.length - 1].version
    : undefined;
}

function observePrefix(route: Traversal): void {
  const probe = route.probe;
  if (typeof probe !== 'object') return;
  const { versions } = probe;
  for (let i = 0; i < versions.length; i++) {
    const node = route.nodes[i];
    if (node.status !== COMPUTED_STATUS_LIVE) {
      route.probe = undefined;
      return;
    }
    if (versions[i] === node.version) {
      route.probe = undefined;
      route.misses = 0;
      if (eligible(route, i)) route.cut = i;
      return;
    }
    versions[i] = node.version;
  }
  if (--probe.remaining === 0) pauseSampling(route);
}

// Mark the prefix and mixed leaves. Other descendants keep live caches.
// Going through the normal scheduler preserves batch, cancellation and FIFO.
function beginStop(route: Traversal): boolean {
  const { nodes, effects, cut } = route;
  if (pendingStop) return false;
  if (route.misses && !eligible(route, cut)) {
    route.cut = -1;
    return false;
  }
  if (
    nodes[0].status !== COMPUTED_STATUS_LIVE ||
    RUNTIME.activeObserver ||
    RUNTIME.hasOuterComputation
  )
    return false;
  // Claim only clean effects. A previously queued sibling retains its place.
  for (let i = 0; i < effects.length; i++) {
    const effect = effects[i];
    if (effect.dirty || effect.isDestroyed) {
      while (i > 0) effects[--i].dirty = false;
      return false;
    }
    effect.dirty = true;
  }
  // The prefix and mixed leaves must refresh their revisions. Move
  // directly to HELD without an intermediate write of STALE.
  for (let i = 0; i <= cut; i++) {
    const node = nodes[i];
    if (node.revision) {
      node.revision.changedAt = RUNTIME.epoch;
      if (node.revision.owner?.parents) endOwner(node.revision.owner, false);
    }
    node.status = COMPUTED_STATUS_HELD;
  }
  for (let i = cut + 1; i < nodes.length; i++)
    nodes[i].status = COMPUTED_STATUS_HELD;
  if (route.eager) {
    for (const node of route.eager)
      if (node.revision) {
        node.revision.changedAt = RUNTIME.epoch;
        if (node.revision.owner?.parents) endOwner(node.revision.owner, false);
      }
  }
  pendingStop = route;
  if (effects.length === 1) scheduleEffect(effects[0]);
  else if (
    !route.eager &&
    !RUNTIME.batchLock &&
    effects[0].scheduler === RUNTIME.syncScheduler
  )
    deliverStop(route);
  else deliverMarked(effects);
  return true;
}

// Only an immediate first read on an unmixed route can make the
// remaining deliveries redundant. Never remove anything from a queue.
function deliverStop(route: Traversal): void {
  const effects = route.effects;
  const first = effects[0];
  const epoch = RUNTIME.epoch;
  let i = 0;
  try {
    scheduleEffect(first);
    i = 1;
    if (
      !first.dirty &&
      !pendingStop &&
      !route.misses &&
      RUNTIME.epoch === epoch
    ) {
      for (; i < effects.length; i++) {
        const effect = effects[i];
        const source = effect.source;
        if (
          !source ||
          'state' in source ||
          source.status !== COMPUTED_STATUS_LIVE ||
          effect.lastValueVersion !== source.version
        )
          break;
        effect.dirty = false;
      }
    }
    for (; i < effects.length; i++) scheduleEffect(effects[i]);
  } catch (error) {
    finishNotifications(effects, i + 1, error);
  }
}

// The scheduler clears dirty immediately before reading the source.
// An explicit read before that point must expose intermediate values.
function readHeld<T>(node: ComputedNode<T>): T {
  const route = pendingStop!;
  const effect = route.effects[0];
  if (checkingStop) checkStopCycle(checkingStop, node);
  if (
    !checkingStop &&
    !effect.dirty &&
    effect.source === node &&
    !RUNTIME.activeObserver &&
    !RUNTIME.hasOuterComputation
  ) {
    // Every mixed first reader must run anyway, in its own input order.
    if (route.eager && node.dependencies.length > 1)
      return readMixedFirst(node, route);
    // A confirmed plain hit has already restored this LIVE scalar.
    if (resolveStop(route) && node.status === COMPUTED_STATUS_LIVE)
      return node.value;
    try {
      return (getComputedValue<T>).call(node);
    } finally {
      failedStop = undefined;
    }
  }
  if (pendingStop) resumePropagation();
  return (getComputedValue<T>).call(node);
}

// An earlier input can make this reader drop the checkpoint in a batch.
// Let the actual reader choose the branch. Its normal COMPUTING status
// protects real cycles. Keep siblings suspended until the result is known.
function readMixedFirst<T>(node: ComputedNode<T>, route: Traversal): T {
  const gate = route.nodes[route.cut];
  const version = gate.version;
  for (let i = 0; i <= route.cut; i++)
    route.nodes[i].status = COMPUTED_STATUS_STALE;
  node.status = COMPUTED_STATUS_STALE;
  try {
    return (getComputedValue<T>).call(node);
  } finally {
    if (pendingStop === route) {
      if (gate.status === COMPUTED_STATUS_LIVE && gate.version === version) {
        pendingStop = undefined;
        route.misses = 0;
        for (let i = route.cut + 1; i < route.nodes.length; i++) {
          const other = route.nodes[i];
          if (other.status === COMPUTED_STATUS_HELD)
            other.status = COMPUTED_STATUS_LIVE;
        }
        for (const other of route.eager!)
          if (other !== node) other.status = COMPUTED_STATUS_STALE;
      } else if (gate.status === COMPUTED_STATUS_LIVE) {
        recordMiss(route);
      } else {
        resumePropagation();
      }
    }
  }
}

function resumePropagation(): void {
  const route = pendingStop!;
  pendingStop = undefined;
  route.misses = -1;
  for (const node of route.nodes) {
    if (node.status !== COMPUTED_STATUS_HELD) continue;
    node.status = COMPUTED_STATUS_STALE;
    if (node.revision) {
      node.revision.changedAt = RUNTIME.epoch;
      if (node.revision.owner?.parents) endOwner(node.revision.owner, false);
    }
  }
}

// readHeld has already checked the active observer and first effect.
function resolveStop(route: Traversal): boolean {
  for (let i = 0; i <= route.cut; i++)
    route.nodes[i].status = COMPUTED_STATUS_STALE;
  const gate = route.nodes[route.cut];
  const version = gate.version;
  checkingStop = route;
  try {
    getComputedValue.call(gate);
  } catch {
    // The first real reader must see this failure exactly once, including
    // when its computation catches the error and returns a fallback.
    if (gate.valueState === COMPUTED_VALUE_ERROR) failedStop = gate;
  } finally {
    checkingStop = undefined;
  }
  if (pendingStop !== route) return false;
  if (gate.status === COMPUTED_STATUS_LIVE && gate.version === version) {
    pendingStop = undefined;
    route.misses = 0;
    for (let i = route.cut + 1; i < route.nodes.length; i++)
      route.nodes[i].status = COMPUTED_STATUS_LIVE;
    if (route.eager)
      for (const node of route.eager) node.status = COMPUTED_STATUS_STALE;
    return true;
  }
  if (gate.status === COMPUTED_STATUS_LIVE) recordMiss(route);
  else resumePropagation();
  return false;
}

function recordMiss(route: Traversal): void {
  // An isolated change still lets the next equal result stop immediately.
  // A run of changes retires this checkpoint until the next sample window.
  const misses = route.misses > 0 ? route.misses + 1 : 1;
  resumePropagation();
  route.misses = misses;
  if (misses === MISS_LIMIT) {
    pauseSampling(route);
    route.eager = undefined;
  }
}

// Normally index only small caches. If edits repeatedly discard a
// warmup spanning many writes, try a complete index from the start
// of the next table. Never promote a partially indexed table.
let interruptedWarmups = 0;
const INDEXED_SLOTS = 1024;
// Undefined during warmup, null when the table needs global invalidation.
let cachedLists: WeakSet<Observers> | undefined | null;

// Callers exclude a missing table before entering this invalidation path.
function forgetTraversals(list: Observers | undefined): void {
  if (pendingStop) resumePropagation();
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
    if (!list) return;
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
  return {
    nodes,
    effects,
    linear: linear && effects.length === 1,
    cut: -1,
    probe: samplePrefix(first, nodes, effects),
    misses: 0,
    eager: undefined,
  };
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
  const cached = typeof route === 'object';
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
  if (route.cut < -1) {
    if (++route.cut === -1) {
      // When the chain output kept changing, avoid rebuilding a prefix
      // sample. This hint only delays sampling, never a computation.
      if (
        typeof route.probe === 'number' &&
        nodes[nodes.length - 1].version - route.probe >= RESAMPLE_INTERVAL
      )
        pauseSampling(route);
      else route.probe = samplePrefix(source.observerRefs!, nodes, effects);
    }
  } else if (cached && route.probe) observePrefix(route);
  if (route.cut >= 0) {
    if (beginStop(route)) return true;
    route.misses = -1;
  }
  // In a chain a stale node has already invalidated the remaining path.
  if (route.linear) {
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
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.status > COMPUTED_STATUS_STABLE) return false;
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
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    node.status = COMPUTED_STATUS_STALE;
    if (node.revision) {
      node.revision.changedAt = RUNTIME.epoch;
      if (node.revision.owner?.parents) endOwner(node.revision.owner, false);
    }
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
    replayTraversal(sourceNode)
  )
    return;
  // Avoid queues while propagation has only one path to effects.
  let list = sourceNode.observerRefs;
  while (list) {
    if (list.items.length !== 1) {
      if (list.items.length === 2 && list.live === 2) {
        const first = list.items[0]!.node;
        const second = list.items[1]!.node;
        if (first.type === NODE_TYPE_COMPUTED) {
          if (second.type === NODE_TYPE_COMPUTED) {
            const join = invalidateJoinedBranches(first, second);
            if (join) {
              list = join.observerRefs;
              continue;
            }
          } else if (notifyMixedPair(second, first)) {
            return;
          }
        } else if (
          second.type === NODE_TYPE_COMPUTED &&
          notifyMixedPair(first, second)
        ) {
          return;
        }
      }
      propagateBranches(
        list,
        RUNTIME.batchLock > 0 && list === sourceNode.observerRefs,
      );
      return;
    }
    const node: ObserverNode = list.items[0]!.node;
    if (node.type === NODE_TYPE_EFFECT) {
      notifyEffect(node);
      return;
    }
    if (node.status === COMPUTED_STATUS_STALE) return;
    invalidate(node, RUNTIME.epoch);
    list = node.observerRefs;
  }
}

// Collect effects when their parent is discovered. Thus adjacent parents at
// the same depth contribute in FIFO order even when only some have children.
function collectEffects(list: Observers, queue: EffectNode<any>[]): void {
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
      if (list.effects === 1) return;
    }
  }
}

function propagateBranches(first: Observers, batchRoot: boolean): void {
  const terminal = first.effects === first.live;
  if (batchRoot && terminal) {
    // Paused schedulers keep the entire group dirty. Removal leaves a
    // subset of that group. Attaching a reader clears the cached group.
    if (first === RUNTIME.scheduledGroup) return;
    const items = first.items;
    for (let i = 0; i < items.length; i++) {
      const ref = items[i];
      // Effect edges are the effects themselves. Sparse slots are empty.
      if (ref) notifyEffect(ref as EffectRef);
    }
    if (!RUNTIME.scheduledGroup) RUNTIME.scheduledGroup = first;
    else if (!RUNTIME.secondGroup) RUNTIME.secondGroup = first;
    else RUNTIME.latestGroup = first;
    return;
  }

  if (terminal && first.live === 2 && first.items.length === 2) {
    const left = first.items[0]! as EffectRef;
    const right = first.items[1]! as EffectRef;
    if (
      !left.dirty &&
      !left.isDestroyed &&
      !right.dirty &&
      !right.isDestroyed
    ) {
      left.dirty = right.dirty = true;
      try {
        scheduleEffect(left);
      } catch (error) {
        finishNotifications([right], 0, error);
      }
      scheduleEffect(right);
      return;
    }
  }

  // Keep an independent delivery snapshot: callbacks can destroy a sibling,
  // compact the live list, or start another traversal.
  const queue: EffectNode<any>[] = [];
  if (!batchRoot && first.effects) collectEffects(first, queue);
  if (!terminal) markBranches(first, queue, batchRoot);
  if (queue.length) deliverMarked(queue);
}

// A direct effect at the batch root enters the paused scheduler here.
// Other effects have already been collected when the parent was marked.
function markMixedList(
  list: Observers,
  tail: Observers,
  queue: EffectNode<any>[],
  direct: boolean,
): Observers {
  const items = list.items;
  let pending = direct ? items.length : list.live - list.effects;
  for (let j = 0; j < items.length && pending > 0; ++j) {
    const node = items[j]?.node;
    if (!node) continue;
    if (node.type !== NODE_TYPE_COMPUTED) {
      if (direct) notifyEffect(node);
      continue;
    }
    pending--;
    if (node.status === COMPUTED_STATUS_STALE) continue;
    invalidate(node, RUNTIME.epoch);
    const next = node.observerRefs;
    if (!next) continue;
    if (next.effects) {
      collectEffects(next, queue);
      if (next.effects === next.live) continue;
    }
    tail.nextList = next;
    tail = next;
  }
  return tail;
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
      const items = list.items;
      if (list.effects || items.length !== list.live) {
        tail = markMixedList(list, tail, queue, direct && list === first);
      } else {
        for (let j = 0; j < items.length; j++) {
          // Every slot is occupied and the list has no effect edges.
          const node = items[j]!.node as ComputedNode<any>;
          if (node.status === COMPUTED_STATUS_STALE) continue;
          invalidate(node, RUNTIME.epoch);
          const next = node.observerRefs;
          if (!next) continue;
          if (next.effects) {
            // A single live effect owns the only slot after compaction.
            if (next.live === 1) {
              const effect = next.items[0]! as EffectRef;
              if (!effect.dirty && !effect.isDestroyed) {
                effect.dirty = true;
                queue.push(effect);
              }
              continue;
            }
            collectEffects(next, queue);
            if (next.effects === next.live) continue;
          }
          tail.nextList = next;
          tail = next;
        }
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
    equal: options?.equal,
    id: RUNTIME.nextId++,
    label: options?.label,
    status: COMPUTED_STATUS_STALE,
    type: NODE_TYPE_COMPUTED,
    cache: undefined,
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
function invalidate(
  node: ComputedNode<any>,
  epoch: number,
  lazy = false,
): void {
  // A second write before demand is already covered by this suspension.
  if (node.status === COMPUTED_STATUS_HELD) return;
  node.status = COMPUTED_STATUS_STALE;
  if (node.revision) {
    node.revision.changedAt = epoch;
    const owner = node.revision.owner;
    // A lazy read on the retry path must leave its descendants
    // reachable until the fallback expires. An unrelated checkpoint
    // can still suppress a write and keep its result past this epoch.
    if (owner?.parents && (!lazy || owner.retryAt !== epoch))
      endOwner(owner, false, lazy);
  }
}

// Ownership is separate from delivery. No table owns its cache entry key.
// A chain of keys requires the getter and every contributing revision.
type Owner = {
  recent?: OwnerLink | undefined;
  link?: OwnerLink | undefined;
  nextSweep?: number;
  values?: WeakMap<Entry, unknown> | undefined;
  comparisons?: WeakMap<Entry, unknown> | undefined;
  parents?: Owner[] | undefined;
  children?: OwnerLinks | undefined;
  ended?: boolean;
  priorWrite?: boolean;
  retryAt?: number;
  resetOnly?: boolean;
  resetChildren?: OwnerLinks | undefined;
  nextResetSweep?: number;
  teardown?: boolean;
};
type Entry = { owner: Owner; last: boolean };

// A live getter owns each entry and the parents needed for invalidation.
// Reverse links only locate groups. One handle is shared across every
// parent and the last-group shortcut, including when a guard reconnects.
type OwnerLink = { deref(): Owner | undefined };
type OwnerLinks = OwnerLink | Set<OwnerLink>;
const WeakOwner = (globalThis as { WeakRef?: new (target: Owner) => OwnerLink })
  .WeakRef;

function connectOwner(parent: Owner, child: Owner): void {
  const link = (child.link ??= WeakOwner
    ? new WeakOwner(child)
    : { deref: () => child });
  const children = child.resetOnly ? parent.resetChildren : parent.children;
  if (children === link) return;
  // Keep the first handle inline. Promote only on a second distinct
  // handle, then reuse that set across removals and reattachments.
  if (!(children instanceof Set)) {
    const links = children
      ? new Set<OwnerLink>().add(children).add(link)
      : link;
    if (child.resetOnly) parent.resetChildren = links;
    else parent.children = links;
    return;
  }
  const threshold = child.resetOnly ? parent.nextResetSweep : parent.nextSweep;
  // A scan costs at most one pass over the preceding peak. Refill at
  // least half the new capacity before scanning this same list again.
  if (WeakOwner && children.size >= (threshold ?? 32)) {
    for (const entry of children) if (!entry.deref()) children.delete(entry);
    const next = Math.max(32, children.size * 2);
    if (child.resetOnly) parent.nextResetSweep = next;
    else parent.nextSweep = next;
  }
  children.add(link);
}

function disconnectOwner(parent: Owner, child: Owner): void {
  const link = child.link;
  if (!link) return;
  if (parent.recent === link) parent.recent = undefined;
  const children = child.resetOnly ? parent.resetChildren : parent.children;
  if (children === link) {
    if (child.resetOnly) parent.resetChildren = undefined;
    else parent.children = undefined;
  } else if (children instanceof Set) children.delete(link);
}

function enqueueChild(
  link: OwnerLink,
  reset: boolean,
  pending: Owner[] | undefined,
): Owner[] | undefined {
  const next = link.deref();
  if (!next) return pending;
  if (next.teardown && teardownDepth && (reset || pendingOwners?.has(next))) {
    (pendingOwners ??= new Set()).add(next);
    return pending;
  }
  if (!reset) next.priorWrite = true;
  (pending ??= []).push(next);
  return pending;
}

function enqueueChildren(
  links: OwnerLinks,
  reset: boolean,
  pending: Owner[] | undefined,
): Owner[] | undefined {
  if (!(links instanceof Set)) return enqueueChild(links, reset, pending);
  for (const link of links) pending = enqueueChild(link, reset, pending);
  return pending;
}

// After a successful retry, a reader checked in the same epoch can
// still use its fallback. Keep the links until that epoch ends. A
// reader that becomes live in the meantime leaves this path in attach.
// Use the usual weak child index so dropped graphs can be collected
// even if many retries succeed before the next write.
let deferredWrites: Owner | undefined;

function deferRetry(root: Owner): void {
  if (root.ended) return;
  connectOwner((deferredWrites ??= {}), root);
  // Only ordinary paths carry the write. Mark shared descendants once
  // so an intervening read cannot disconnect the rest of a deep chain.
  let pending: Owner[] | undefined;
  let owner: Owner | undefined = root;
  while (owner) {
    if (!owner.ended && owner.retryAt !== RUNTIME.epoch) {
      owner.retryAt = RUNTIME.epoch;
      if (owner.children)
        pending = enqueueChildren(owner.children, false, pending);
    }
    owner = pending?.pop();
  }
}

function finishDeferredWrites(): void {
  endOwner(deferredWrites!, false);
  deferredWrites = undefined;
}

// A parent observes only the first event at a derived input. A later
// destruction can still reset the input itself without resetting that parent.
function endOwner(root: Owner, reset: boolean, preserve = false): void {
  let pending: Owner[] | undefined;
  let resetPath = reset;
  let owner: Owner | undefined = root;
  while (owner) {
    if (!owner.ended) {
      owner.ended = true;
      if (!preserve) owner.values = undefined;
      resetPath = reset && !owner.priorWrite;
      if (resetPath) owner.comparisons = undefined;
      if (owner.parents) {
        for (const parent of owner.parents) {
          disconnectOwner(parent, owner);
        }
        owner.parents = undefined;
      }
      // A write never visits comparison-only links, including on a
      // source with ordinary readers. A reset revokes both indexes.
      if (owner.resetChildren) {
        if (resetPath)
          pending = enqueueChildren(owner.resetChildren, true, pending);
        owner.resetChildren = undefined;
      }
      if (owner.children) {
        pending = enqueueChildren(owner.children, resetPath, pending);
        owner.children = undefined;
      }
    }
    owner = pending?.pop();
  }
}

// Iterative postorder for previously unguarded scalar subgraphs. Each
// intermediate marker can later become live and unlink its own parents.
function ownerFor(ref: ObserverRef): Owner | undefined {
  const revision = ref.revision;
  if (!revision || revision.changedAt || ref.source.revision !== revision)
    return;
  if (revision.owner) return revision.owner;
  if (
    'dependencies' in ref.source &&
    (ref.source.observerRefs?.live ||
      (resetFrames.length && awaitsReset(ref.source)))
  )
    return (revision.owner = { parents: [] });
  if ('state' in ref.source) return (revision.owner = {});
  const stack = [ref];
  const seen = new Set<Revision>();
  while (stack.length) {
    const top = stack[stack.length - 1];
    const marker = top.revision!;
    const child = top.source as ComputedNode<any>;
    if (
      child.observerRefs?.live ||
      (resetFrames.length && awaitsReset(child))
    ) {
      marker.owner ??= { parents: [] };
      stack.pop();
      continue;
    }
    if (!seen.has(marker)) {
      seen.add(marker);
      for (let i = 0; i < child.reads; i++) {
        const edge = child.dependencies[i];
        const input = edge.revision;
        if (
          !input ||
          input.changedAt ||
          edge.source.revision !== input ||
          input.owner ||
          seen.has(input)
        )
          continue;
        if ('state' in edge.source) input.owner = {};
        else stack.push(edge);
      }
      continue;
    }
    stack.pop();
    if (marker.owner) continue;
    let first: Owner | undefined;
    let parents: Owner[] | undefined;
    for (let i = 0; i < child.reads; i++) {
      const edge = child.dependencies[i];
      const source = edge.revision;
      if (
        !source ||
        source.changedAt ||
        edge.source.revision !== source ||
        !source.owner ||
        source.owner.ended
      )
        continue;
      if (!first) first = source.owner;
      else if (source.owner !== first) (parents ??= [first]).push(source.owner);
    }
    parents ??= first ? [first] : [];
    const group: Owner = { parents };
    if (marker.teardownErrorVersion) group.teardown = true;
    for (const parent of parents) connectOwner(parent, group);
    marker.owner = group;
  }
  return revision.owner;
}

// A live checkpoint may suppress a change. Use actual delivery for
// observed revisions and resume routing when their final observer leaves.
function reconnectOwner(node: ComputedNode<any>, guard: Owner): void {
  if (resetFrames.length && awaitsReset(node)) return;
  if (!guard.parents || guard.ended) return;
  guard.priorWrite = false;
  if (node.revision?.teardownErrorVersion) guard.teardown = true;
  for (const source of guard.parents) disconnectOwner(source, guard);
  guard.parents = [];
  for (let i = 0; i < node.reads; i++) {
    const ref = node.dependencies[i];
    let input = ownerFor(ref);
    // An active checkpoint can keep the old dependency marker through
    // a suppressed write. Its next reset still follows that earlier write.
    if (
      !input &&
      ref.revision?.changedAt &&
      'dependencies' in ref.source &&
      ref.source.status <= COMPUTED_STATUS_STABLE
    ) {
      guard.priorWrite = true;
      const marker = revisionOf(ref.source);
      input = marker.owner ??= { parents: [] };
    }
    if (input && !input.ended && input !== guard) {
      guard.parents.push(input);
      connectOwner(input, guard);
    }
  }
}
// A default comparison has no baseline to save after a real write.
// A shared input group lets even a wide cache hit use just one table.
// Reuse only identical ordered groups without retaining prior generations.
function groupFor(node: ComputedNode<any>): Owner | undefined {
  let first: Owner | undefined;
  let parents: Owner[] | undefined;
  for (let i = 0; i < node.reads; i++) {
    const input = ownerFor(node.dependencies[i]);
    if (!input || input.ended) continue;
    if (!first) first = input;
    else if (input !== first) (parents ??= [first]).push(input);
  }
  if (!first || !parents) return first;
  const recent = first.recent?.deref();
  if (recent?.parents && recent.parents.length === parents.length) {
    let i = 0;
    while (i < parents.length && recent.parents[i] === parents[i]) i++;
    if (i === parents.length) return recent;
  }
  const group: Owner = { parents };
  for (const parent of parents) connectOwner(parent, group);
  first.recent = group.link;
  return group;
}
// This table never owns a comparator or an intermediate event marker.
// Such markers must see the reset before any nested sibling write.
function linearOwner(ref: ObserverRef): Owner | undefined {
  // An unobserved, unconditional linear path has just one origin.
  // Use its revocable table directly. Stop at an active node, a retry,
  // a teardown read, a stale input or a branch. No extra traversal stack.
  let cursor = ref;
  for (let i = 0; i < 64; i++) {
    const child = cursor.source;
    const marker = cursor.revision;
    if (!marker || marker.changedAt || child.revision !== marker) break;
    if ('state' in child) return (marker.linear ??= {});
    if (
      child.observerRefs?.live ||
      (resetFrames.length && awaitsReset(child)) ||
      marker.owner ||
      marker.teardownErrorVersion ||
      child.reads !== 1 ||
      child.dependencies.length !== 1 ||
      child.valueState !== COMPUTED_VALUE_SET ||
      child.status !== COMPUTED_STATUS_STABLE
    )
      break;
    cursor = child.dependencies[0];
  }
  return ownerFor(ref);
}

// One private table per multi-input comparator. An input write retires
// only that input's link. A reset on any still-current input revokes the
// whole table. The owner never holds the getter's entry key strongly.
function parkComparison(node: ComputedNode<any>, previous?: Entry): void {
  const entry: Entry =
    previous?.owner.resetOnly && !previous.owner.ended
      ? previous
      : { owner: { resetOnly: true, parents: [] }, last: true };
  const group = entry.owner;
  const old = group.parents!;
  const parents: Owner[] = [];
  let rebuild = false;
  for (let i = 0; i < node.reads; i++) {
    const parent = ownerFor(node.dependencies[i]);
    if (!parent || parent.ended) continue;
    const prior = old[parents.length];
    if (prior && prior !== parent && !prior.ended) rebuild = true;
    parents.push(parent);
  }
  // Remove previous links first when input order or membership changed.
  // Otherwise a later removal could cancel an earlier add to the same Set.
  if (old.length > parents.length) rebuild = true;
  if (rebuild) for (const parent of old) disconnectOwner(parent, group);
  for (let i = 0; i < parents.length; i++)
    if (rebuild || old[i] !== parents[i]) connectOwner(parents[i], group);
  group.parents = parents;
  if (!parents.length) return;
  (group.comparisons ??= new WeakMap()).set(entry, node.value);
  node.cache = entry;
  node.value = undefined;
}

// Discarding an ordinary stale result must preserve the validation
// of a prior reset on its next read, even from inside teardown.
const DISCARDED = Symbol();
function discardStale(node: ComputedNode<any>): void {
  if (node.valueState === COMPUTED_VALUE_UNSET) return;
  const validate = node.valueState === COMPUTED_VALUE_SET;
  clearComputedCache(node);
  if (validate) node.value = DISCARDED;
}

function park(node: ComputedNode<any>, previous?: Entry): void {
  if (resetFrames.length && awaitsReset(node)) return;
  if (
    node.cache ||
    node.valueState === COMPUTED_VALUE_UNSET ||
    node.status > COMPUTED_STATUS_STALE
  )
    return;
  let value: unknown = node.value;
  if (value == null || typeof value === 'boolean' || typeof value === 'number')
    return;
  if (node.status === COMPUTED_STATUS_STALE) {
    // A queued delivery can publish a write while an earlier teardown is
    // still visiting siblings. Do not rewrite that marker during detach.
    if (
      !node.equal ||
      node.valueState === COMPUTED_VALUE_ERROR ||
      (node.checkedAt < lastDestruction &&
        node.dependencies.some((ref) => ref.revision?.cleared))
    ) {
      discardStale(node);
      return;
    }
  }
  // A final observer can leave after a queued teardown write, even
  // when the dying atom was the only input.
  if (!node.reads) return;
  const comparison = node.equal && node.valueState === COMPUTED_VALUE_SET;
  if (!comparison || node.reads === 1) {
    const owner =
      node.reads === 1
        ? !comparison && 'dependencies' in node.dependencies[0].source
          ? linearOwner(node.dependencies[0])
          : ownerFor(node.dependencies[0])
        : groupFor(node);
    if (!owner || owner.ended) return;
    const entry: Entry = { owner, last: true };
    const table = comparison
      ? (owner.comparisons ??= new WeakMap())
      : (owner.values ??= new WeakMap());
    table.set(entry, value);
    node.cache = entry;
    node.value = undefined;
    return;
  }
  if (WeakOwner) return parkComparison(node, previous);
  // With no weak reverse links, intersect current inputs through keys.
  let first: Entry | undefined;
  for (let i = 0; i < node.reads; i++) {
    const owner = ownerFor(node.dependencies[i]);
    if (!owner || owner.ended) continue;
    const table = comparison
      ? (owner.comparisons ??= new WeakMap())
      : (owner.values ??= new WeakMap());
    const link: Entry = { owner, last: !first };
    table.set(link, value);
    value = first = link;
  }
  if (first) {
    node.cache = first;
    node.value = undefined;
  }
}

function cached(node: ComputedNode<any>, restore = false): any {
  let link = node.cache;
  if (!link) return node.value;
  if (restore) node.cache = undefined;
  const comparison = node.equal && node.valueState === COMPUTED_VALUE_SET;
  for (;;) {
    const table = comparison ? link.owner.comparisons : link.owner.values;
    if (!table) {
      if (restore) node.valueState = COMPUTED_VALUE_UNSET;
      return undefined;
    }
    const value = table.get(link);
    if (link.last) return value;
    link = value as Entry;
  }
}

function clearComputedCache(node: ComputedNode<any>): void {
  if (node.cache?.owner.resetOnly) endOwner(node.cache.owner, true);
  node.cache = undefined;
  node.value = undefined;
  node.valueState = COMPUTED_VALUE_UNSET;
}

function resetComputed<T>(node: ComputedNode<T>): void {
  beginReset();
  if (node.revision?.owner?.parents) endOwner(node.revision.owner, true);
  invalidate(node, RUNTIME.epoch);
  if (node.revision) node.revision.cleared = true;
  clearComputedCache(node);

  // onDestroy may immediately resubscribe to this same computation.
  for (const ref of node.dependencies) disconnect(ref);
  node.dependencies = NO_INPUTS;
  node.reads = 0;
  node.bySource = undefined;
}

// Cache the check for linear chains between infrequent reads.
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
    if (current.dependencies.length !== 1) return false;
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
      invalidate(current, epoch, true);
      while (validationPath.length) {
        invalidate(validationPath.pop()!, epoch, true);
      }
      return true;
    }

    // A later input may have been destroyed even if an earlier one changed.
    // In that case the old result must not participate in equality checks.
    current.status = COMPUTED_STATUS_STALE;
    const marker = current.revision;
    // For a detached computation inputs are visited in read order. Only
    // the first event in time reached its readers before they detached.
    // A reset starts an epoch. A retry can subsequently succeed in
    // that same epoch, so the reset wins a tie in either input order.
    if (
      marker &&
      (!marker.changedAt ||
        change.changedAt < marker.changedAt ||
        (change.changedAt === marker.changedAt && change.cleared))
    ) {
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
      invalidate(node, epoch, true);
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
      invalidate(node, epoch, true);
      return true;
    }
  }
  if (node.status <= COMPUTED_STATUS_STABLE) node.checkedAt = epoch;
  return node.status === COMPUTED_STATUS_STALE;
}

function refreshDetached(node: ComputedNode<any>): boolean {
  // A detached ancestor may trust the revision of a still-held live
  // dependency without calling its getter. Expose that write first.
  if (pendingStop) resumePropagation();
  // The first write to a direct atom is conclusive only after the last
  // check. Earlier writes can occur inside an untracked callback, and a
  // reset requires examining later inputs even if the first one changed.
  // During equal(), the previous input list can still have an unread tail.
  const deps = node.dependencies;
  if (
    node.reads > 0 &&
    'state' in deps[0].source &&
    node.checkedAt >= lastDestruction
  ) {
    const changedAt = deps[0].revision!.changedAt;
    if (changedAt && changedAt > node.checkedAt) {
      invalidate(node, RUNTIME.epoch, true);
      return true;
    }
  }
  return validateHistory(node);
}

function validateHistory(node: ComputedNode<any>): boolean {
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
  if (node.status === COMPUTED_STATUS_LIVE) {
    if (reader === undefined) return node.value;
  } else {
    if (node.status === COMPUTED_STATUS_STABLE) {
      if (node.valueState === COMPUTED_VALUE_ERROR)
        return retryFailed(node, reader);
      if (node.checkedAt !== RUNTIME.epoch) {
        // A cache populated before subscription can now have live inputs.
        if (!node.observerRefs?.live) refreshDetached(node);
        else if (reader === undefined) node.status = COMPUTED_STATUS_LIVE;
      } else if (reader === undefined) {
        // A tracked hit still needs to register the input below.
        return node.cache ? cached(node) : node.value;
      }
    } else if (node.status !== COMPUTED_STATUS_STALE) {
      if (node.status === COMPUTED_STATUS_HELD) return readHeld(node);
      if (reader?.type === NODE_TYPE_COMPUTED) excludeStop(reader);
      throw new Error('Detected cycle in computations');
    } else if (
      node.checkedAt < lastDestruction &&
      (node.valueState === COMPUTED_VALUE_SET || node.value === DISCARDED) &&
      !node.observerRefs?.live
    ) {
      // An input may have been destroyed after the last reader left and
      // before a queued update. Check whether equality is still meaningful.
      needsRefresh(node);
    }

    if (node.status === COMPUTED_STATUS_STALE) {
      // A new input or a caught cycle can resume propagation inside the
      // checkpoint. Its caller is still on the logical evaluation stack
      // even though its temporary HELD status has already been removed.
      // After resumption an intermediate caller can also be STALE.
      // While suspended, the unchanged suffix still has its read guard.
      if (
        checkingStop &&
        (!pendingStop || node === checkingStop.effects[0].source)
      )
        checkStopCycle(checkingStop, node);
      RUNTIME.activeObserver = node;
      node.status = COMPUTED_STATUS_COMPUTING;
      node.revision = undefined;
      node.reads = 0;
      node.inputMask = 0;
      try {
        commitComputedValue(node, node.computation(), reader);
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
  if (reader === undefined) return node.cache ? cached(node) : node.value;
  if (reader.type === NODE_TYPE_COMPUTED) {
    const pos = reader.reads;
    const inputs = reader.dependencies;
    // The chosen branch is already registered, even when its displaced
    // predecessor still occupies the next slot. Errors took the path above.
    if (pos === 2 && inputs[1].source === node)
      return node.cache ? cached(node) : node.value;
    if (pos < inputs.length && inputs[pos].source === node) {
      const ref = inputs[pos];
      // Only a plain atom can be a retired input.
      reader.reads = pos + 1;
      reader.inputMask |= node.inputMask;
      ref.revision = node.revision ?? revisionOf(node);
      return node.cache ? cached(node) : node.value;
    }
    // A wide computation can reread a few common inputs for each row.
    // The prefix already belongs to this evaluation. Compare identities
    // only after missing the next expected dependency.
    if (
      pos >= 4 &&
      (inputs[0].source === node ||
        inputs[1].source === node ||
        inputs[2].source === node ||
        inputs[3].source === node)
    ) {
      return node.cache ? cached(node) : node.value;
    }
    if (pos >= 8 && pos <= 16 && inputs[pos >>> 1].source === node)
      return node.cache ? cached(node) : node.value;
    // Keep index lookup outside this recursive getter.
    if (pos > 4 && reader.bySource) {
      registerComputedIndex(node, reader, pos);
      return node.cache ? cached(node) : node.value;
    }
  }
  return finishComputedRead(node, reader);
}

function registerComputedIndex(
  source: ComputedNode<any>,
  reader: ComputedNode<any>,
  pos: number,
): void {
  const inputs = reader.dependencies;
  if (inputs[pos - 1].source === source || inputs[pos - 2].source === source)
    return;
  const known = reader.bySource!.get(source);
  if (known && known.slot! < pos) return;
  const ref = placeInput(reader, source, inputs[pos], pos, known);
  readInput(source, reader, ref, pos);
}

function commitComputedValue<T>(
  node: ComputedNode<T>,
  value: T,
  reader: ObserverNode | undefined,
): void {
  // Active inputs already propagate writes. The last detach restores
  // lazy checks, and a throwing comparator goes through failComputedValue.
  node.status = node.observerRefs?.live
    ? COMPUTED_STATUS_LIVE
    : COMPUTED_STATUS_STABLE;
  const previous = node.cache;
  // A numeric result needs no detached table. A saved result or custom
  // comparator still goes through restoration and the full equality path.
  if (!previous && typeof value === 'number' && node.equal === undefined) {
    if (
      node.valueState !== COMPUTED_VALUE_SET ||
      !defaultEquals(node.value, value)
    ) {
      node.value = value;
      node.valueState = COMPUTED_VALUE_SET;
      node.version = nextSafeInteger(node.version);
    }
    return;
  }
  if (previous) node.value = cached(node, true);
  try {
    const equal = node.equal ?? defaultEquals;
    if (node.valueState !== COMPUTED_VALUE_SET || !equal(node.value, value)) {
      node.value = value;
      node.valueState = COMPUTED_VALUE_SET;
      node.version = nextSafeInteger(node.version);
    }
    if (
      node.status === COMPUTED_STATUS_STABLE &&
      (reader?.type !== NODE_TYPE_EFFECT || reader.isDestroyed || reader.source)
    )
      park(node, previous);
  } finally {
    if (previous?.owner.resetOnly && previous !== node.cache)
      endOwner(previous.owner, true);
  }
}

function failComputedValue(node: ComputedNode<any>, error: unknown): void {
  excludeStop(node);
  node.status = COMPUTED_STATUS_STABLE;
  node.inputMask = -1;
  if (node.cache?.owner.resetOnly) endOwner(node.cache.owner, true);
  node.cache = undefined;
  node.value = error;
  node.valueState = COMPUTED_VALUE_ERROR;
  node.version = nextSafeInteger(node.version);
  if (!node.observerRefs?.live) park(node);
}

// Retrying can replace a revision without a write. When the retry also
// fails, preserve the previous marker for readers with a cached fallback.
function retryFailed<T>(
  node: ComputedNode<T>,
  reader: ObserverNode | undefined,
): T {
  if (failedStop === node) {
    failedStop = undefined;
    return finishComputedRead(node, reader);
  }
  if (preserveFailedPath(node)) throw node.cache ? cached(node) : node.value;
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
    if (previous) {
      previous.changedAt = RUNTIME.epoch || -1;
      if (previous.owner) deferRetry(previous.owner);
    }
    commitComputedValue(node, value, reader);
  } catch (error) {
    if (retry) {
      const transient: Revision | undefined = node.revision as
        | Revision
        | undefined;
      if (previous && transient?.teardownErrorVersion) {
        previous.teardownErrorVersion = transient.teardownErrorVersion;
        if (previous.owner) previous.owner.teardown = true;
      }
      node.revision = previous;
    }
    failComputedValue(node, error);
    const guard = previous?.owner;
    if (guard?.parents && !node.observerRefs?.live) reconnectOwner(node, guard);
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
        if (pos === inputs.length) appendFresh(node, observer, pos);
        else registerInput(node, observer, next, pos);
      }
    } else {
      registerEffect(node, observer);
    }
  }

  if (node.valueState === COMPUTED_VALUE_ERROR) {
    if (observer?.type === NODE_TYPE_COMPUTED) excludeStop(observer);
    throw node.cache ? cached(node) : node.value;
  }

  return node.cache ? cached(node) : node.value;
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
      last.retired = true;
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
  if (node.bySource && node.reads <= 4 && !node.observerRefs?.live) {
    let cursor = node.reads;
    while (cursor < inputs.length && inputs[cursor].index < 0) cursor++;
    if (cursor === inputs.length) {
      inputs.length = node.reads;
      node.bySource = undefined;
      return;
    }
  }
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
      if (ref.index >= 0) disconnect(ref);
      node.bySource?.delete(ref.source);
    }
  }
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

// Only delayed subscriptions need a closure over the original callback.
function afterInitial<T>(callback: EffectCallback<T>): EffectCallback<T> {
  let skipFirst = true;
  return (value) => {
    if (skipFirst) skipFirst = false;
    else callback(value);
  };
}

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

  const fxCallback = options?.waitChanges ? afterInitial(callback) : callback;

  const node: EffectNode<T> = {
    action: fxCallback,
    dirty: true,
    id: RUNTIME.nextId++,
    isDestroyed: false,
    label: options?.label,
    lastValueVersion: undefined,
    onDestroy: options?.onDestroy,
    onError: options?.onError,
    node: undefined,
    source: undefined,
    index: -1,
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
  if (node.source) {
    removeEffect(node as EffectRef);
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
  node.scheduler?.schedule(node);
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
  const ref = RUNTIME.activeObserver === undefined ? node.source : undefined;
  try {
    if (ref) {
      sourceValue = node.sourceAtom();
    } else {
      sourceValue = RUNTIME.runWithObserver(node, node.sourceAtom);
    }
  } catch (error) {
    isResultError = true;
    resultError = error;
  }
  if (node.isDestroyed) return;

  try {
    const sourceVersion =
      node.source?.version ?? getAtomNode(node.sourceAtom).version;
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
