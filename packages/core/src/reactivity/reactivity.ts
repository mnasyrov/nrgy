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
  version: number;
  seen: number;
  retired: boolean;
  order: number;
};

type Source = AtomNode<any> | ComputedNode<any>;
type Observers = {
  items: (ObserverRef | undefined)[];
  live: number;
  lastOrder: number;
  unordered: boolean;
  lastRead: number;
  stable: boolean;
};

/** @internal */
export type BaseSourceNode = {
  id: number;
  label: string | undefined;
  observerRefs: Observers | undefined;
  inputMask: number;
  version: number;
};

/** @internal */
export type AtomNode<T> = BaseSourceNode & {
  equal: ValueEqualityFn<T> | undefined;
  onDestroy: (() => void) | undefined;
  state: AtomState;
  value: T;
};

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
  revision: number;
  equal: ValueEqualityFn<T> | undefined;
  value: any;
  valueState:
    | typeof COMPUTED_VALUE_UNSET
    | typeof COMPUTED_VALUE_SET
    | typeof COMPUTED_VALUE_ERROR;
  status:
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
  changedMask = 0;

  /** @readonly */
  activeObserver: ObserverNode | undefined;

  /** @readonly */
  batchLock: number = 0;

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
    try {
      this.batchLock++;

      if (this.batchLock === 1) {
        this.syncScheduler.pause();
        this.asyncScheduler.pause();
        this.microtaskScheduler.pause();
      }

      return fn();
    } finally {
      this.batchLock--;

      if (this.batchLock === 0) {
        this.syncScheduler.resume();
        this.asyncScheduler.resume();
        this.microtaskScheduler.resume();
      }
    }
  }

  runEffects(): void {
    this.syncScheduler.execute();
    this.asyncScheduler.execute();
    this.microtaskScheduler.execute();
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
  if (root) updateUpstream(root, true);
}

function disconnect(ref: ObserverRef): void {
  const root = detach(ref);
  if (root) updateUpstream(root, false);
}

// A long chain can have been cached one node at a time before subscription.
function updateUpstream(root: ComputedNode<any>, active: boolean): void {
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
    if (!active && current.reads < current.dependencies.length) {
      pruneDependencies(current);
    }
    current = next ?? pending?.pop();
  }
}

function attach(ref: ObserverRef): ComputedNode<any> | undefined {
  if (ref.index >= 0) return undefined;
  const source = ref.source;
  let list = source.observerRefs;
  if (!list) {
    ref.index = 0;
    list = {
      items: [ref],
      live: 1,
      lastOrder: ref.order,
      unordered: false,
      stable: false,
      lastRead: 0,
    };
    source.observerRefs = list;
  } else {
    if (list.live && ref.order < list.lastOrder) list.unordered = true;
    list.lastOrder = ref.order;
    list.stable = false;
    list.lastRead = ref.index = list.items.length;
    list.items.push(ref);
    list.live++;
  }
  return list.live === 1 && 'dependencies' in source ? source : undefined;
}

// Cold reads and later subscriptions need not occur in the same order.
// Defer sorting until traversal, and only for out-of-order reattachments.
function restoreOrder(list: Observers): void {
  // Small lists dominate branch switches. Insertion sort can compact
  // their holes and repair each moved index without a second pass.
  const items = list.items;
  if (items.length <= 8) {
    let write = 0;
    for (let k = 0; k < items.length; k++) {
      const item = items[k];
      if (!item) continue;
      let i = write++;
      while (i > 0 && items[i - 1]!.order > item.order) {
        const prev = items[i - 1]!;
        items[i] = prev;
        prev.index = i;
        i--;
      }
      item.index = i;
      items[i] = item;
    }
    items.length = write;
  } else {
    items.sort((a, b) => a!.order - b!.order);
    items.length = list.live;
    for (let i = 0; i < items.length; i++) items[i]!.index = i;
  }
  list.lastOrder = list.items[list.items.length - 1]?.order ?? 0;
  list.unordered = false;
}

function detach(ref: ObserverRef): ComputedNode<any> | undefined {
  const source = ref.source;
  const list = source.observerRefs;
  if (!list || ref.index < 0 || list.items[ref.index] !== ref) return undefined;

  if (ref.index === list.items.length - 1) {
    list.items.pop();
  } else {
    list.items[ref.index] = undefined;
  }
  ref.index = -1;
  list.live--;

  // Keep notification order. Compact only when at least half the slots
  // are free, so removing a large set of readers takes linear time.
  if (list.items.length && list.live * 2 <= list.items.length) {
    let write = 0;
    for (let i = 0; i < list.items.length; i++) {
      const entry = list.items[i];
      if (entry) {
        entry.index = write;
        list.items[write++] = entry;
      }
    }
    list.items.length = write;
  }

  return list.live === 0 && 'dependencies' in source ? source : undefined;
}

// A computation may return a mutated object with the same identity.
// Its dependents still need to re-read it, even if its effects are silent.
function revisionOf(source: Source): number {
  return 'revision' in source ? source.revision : source.version;
}

function createRef(source: Source, node: ObserverNode): ObserverRef {
  if (source.observerRefs) source.observerRefs.stable = false;
  return {
    node,
    source,
    index: -1,
    version: revisionOf(source),
    seen: 0,
    retired: false,
    order: RUNTIME.nextOrder++,
  };
}

// The original breadth-first pass rebuilt the list in read order.
// A read inside a batch can visit a later branch before an earlier one.
function recordRead(ref: ObserverRef): void {
  const list = ref.source.observerRefs;
  const index = ref.index;
  if (list) {
    // A contiguous prefix already has the right relative order.
    if (list.stable && index === list.lastRead + 1) {
      list.lastRead = index;
      return;
    }
    list.stable = false;
    if (index >= 0) {
      if (index < list.lastRead) list.unordered = true;
      list.lastRead = index;
      list.lastOrder = RUNTIME.nextOrder;
    }
  }
  ref.order = RUNTIME.nextOrder++;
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

function addInput(observer: ComputedNode<any>, source: Source) {
  const inputs = observer.dependencies;
  const ref = createRef(source, observer);
  ref.seen = observer.revision;
  observer.reads++;
  if (!inputs.length) {
    observer.dependencies = [ref];
  } else {
    // Linear lookup avoids allocating a Map for common two-input branches.
    if (inputs.length === 4 && !observer.bySource) {
      observer.bySource = new Map();
      for (const input of inputs) observer.bySource.set(input.source, input);
    }
    observer.bySource?.set(source, ref);
    inputs.push(ref);
  }
  if (observer.observerRefs?.live) connect(ref);
}

function appendObserverToNode(source: Source, observer: ObserverNode): void {
  if (observer.type === NODE_TYPE_COMPUTED) {
    observer.inputMask |= source.inputMask;
    const inputs = observer.dependencies;
    // A stable read sequence already identifies the next edge, even on wide inputs.
    const next = inputs[observer.reads];
    const ref = next?.source === source ? next : findInput(observer, source);
    if (ref) {
      if (ref.seen === observer.revision) return;
      ref.seen = observer.revision;
      observer.reads++;
      if (ref.retired) ref.retired = false;
      const revision = revisionOf(source);
      if (ref.version !== revision) {
        ref.version = revision;
        recordRead(ref);
      }
      return;
    }
    addInput(observer, source);
  } else if (!observer.isDestroyed) {
    if (observer.ref) {
      recordRead(observer.ref);
      return;
    }
    // Array inputs have already been combined into one source by effect().
    const ref = createRef(source, observer);
    observer.ref = ref;
    connect(ref);
  }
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
export function getAtomNode<T>(value: Atom<T>): AtomNode<T> {
  return (value as any)[ATOM_SYMBOL] as AtomNode<T>;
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
  const node: AtomNode<T> = {
    equal: options?.equal,
    id,
    inputMask: 1 << (id & 31),
    label: options?.label,
    observerRefs: undefined,
    onDestroy: options?.onDestroy,
    state: ATOM_STATE_ALIVE,
    value: initialValue,
    version: 0,
  };

  return createSourceAtom<T>(node);
};

function createSourceAtom<T>(node: AtomNode<T>): SourceAtom<T> {
  const source = (() => getAtomValue(node)) as SourceAtom<T>;
  source[ATOM_SYMBOL] = node;
  source.destroy = () => destroyAtom(node);
  source.set = (value: T) => setAtomValue(node, value);
  source.update = (updater: (value: T) => T) => updateAtomValue(node, updater);
  source.mutate = (mutator: (value: T) => void) =>
    mutateAtomValue(node, mutator);

  source.withUpdates = (updates: any) => {
    const clone = createSourceAtom(node);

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

function destroyObserverRefs(sourceNode: BaseSourceNode): void {
  const list = sourceNode.observerRefs;
  if (!list) {
    return;
  }

  // Detach the list before callbacks can remove siblings during teardown.
  sourceNode.observerRefs = undefined;
  if (list.unordered) restoreOrder(list);
  // Snapshot membership before the first onDestroy can update a sibling.
  for (let i = 0; i < list.items.length; i++) {
    const ref = list.items[i];
    if (!ref) continue;
    ref.index = -1;
    if (ref.retired && ref.node.type === NODE_TYPE_COMPUTED) {
      list.items[i] = undefined;
      pruneDependencies(ref.node);
    }
  }
  for (let i = 0; i < list.items.length; i++) {
    const node = list.items[i]?.node;
    if (!node) continue;
    if (node.type === NODE_TYPE_COMPUTED) {
      // Preserve the comparator's previous value until the pending read.
      if (node.status !== COMPUTED_STATUS_STALE) destroyComputed(node);
    } else {
      node.ref = undefined;
      // An already queued final value must still be delivered.
      if (!node.dirty) destroyEffect(node);
    }
  }

  list.items.length = 0;
  list.live = 0;
}

// A pending write and a source teardown have different equality semantics.
// Match the exact version of a destroyed atom, but remember the most recent
// cache reset across any number of intermediate recomputations.
const destroyedVersions = new WeakMap<AtomNode<any>, number>();
const clearedAt = new WeakMap<ComputedNode<any>, number>();
let lastDestruction = 0;

/** @internal */
function destroyAtom<T>(node: AtomNode<T>): void {
  if (node.state !== ATOM_STATE_ALIVE) {
    return;
  }
  destroyedVersions.set(node, node.version);
  node.state = ATOM_STATE_PREDESTROY;
  RUNTIME.changedMask = -1;
  RUNTIME.epoch = nextSafeInteger(RUNTIME.epoch);
  lastDestruction = RUNTIME.epoch;

  destroyObserverRefs(node);
  node.onDestroy?.();
  node.state = ATOM_STATE_DESTROYED;
}

function getAtomValue<T>(node: AtomNode<T>): T {
  if (node.state === ATOM_STATE_ALIVE && RUNTIME.activeObserver) {
    appendObserverToNode(node, RUNTIME.activeObserver);
  }

  return node.value;
}

function setAtomValue<T>(node: AtomNode<T>, newValue: T | undefined): void {
  if (node.state === ATOM_STATE_ALIVE && RUNTIME.activeObserver) {
    throw new AtomUpdateError(getSourceAtomNodeLabel(node));
  }

  if (node.state !== ATOM_STATE_DESTROYED) {
    const equal = node.equal ?? defaultEquals;
    const isChanged = !equal(node.value, newValue!);
    if (isChanged) {
      node.value = newValue!;
      commitAtomValue(node);
    }
  }
}

function mutateAtomValue<T>(
  node: AtomNode<T>,
  mutator: (value: T) => void,
): void {
  if (node.state === ATOM_STATE_ALIVE && RUNTIME.activeObserver) {
    throw new AtomUpdateError(getSourceAtomNodeLabel(node));
  }

  if (node.state !== ATOM_STATE_DESTROYED) {
    mutator(node.value);
    commitAtomValue(node);
  }
}

function updateAtomValue<T>(node: AtomNode<T>, updater: (value: T) => T): void {
  const nextValue = updater(node.value);
  setAtomValue(node, nextValue);
}

function commitAtomValue<T>(node: AtomNode<T>): void {
  RUNTIME.changedMask = node.inputMask;
  node.version = nextSafeInteger(node.version);
  RUNTIME.epoch = nextSafeInteger(RUNTIME.epoch);

  if (
    node.state !== ATOM_STATE_ALIVE ||
    node.observerRefs === undefined ||
    node.observerRefs.items.length === 0
  ) {
    return;
  }

  propagateAtomChanges(node);
}

// Collect one producer at a time. Worklist traversal and scanning a wide
// observer list have very different iteration counts.
function collectObservers(
  src: BaseSourceNode,
  propagationQueue: BaseSourceNode[],
  effectQueue: EffectNode<any>[],
): void {
  const observerRefs = src.observerRefs;
  if (!observerRefs) {
    return;
  }

  if (observerRefs.unordered) restoreOrder(observerRefs);
  observerRefs.lastRead = -1;
  observerRefs.stable = true;
  for (let j = 0; j < observerRefs.items.length; j++) {
    const node = observerRefs.items[j]?.node;
    if (!node) continue;

    if (node.type === NODE_TYPE_COMPUTED) {
      if (node.status !== COMPUTED_STATUS_STALE) {
        node.status = COMPUTED_STATUS_STALE;
        // Enqueue a computed node to propagate further to its own dependents
        propagationQueue.push(node);
      }
    } else {
      notifyEffect(node, effectQueue);
    }
  }
}

// Notify all observers of this producer that its value is changed
function propagateAtomChanges(sourceNode: AtomNode<any>): void {
  // Reentrant propagation is possible when effects update other atoms while
  // the current notification pass is still running, so each pass needs its own queues.
  const effectQueue: EffectNode<any>[] = [];
  const propagationQueue: BaseSourceNode[] = [sourceNode];

  // Breadth-first invalidation: traverse through computed nodes to reach effects
  for (let i = 0; i < propagationQueue.length; i++) {
    collectObservers(propagationQueue[i], propagationQueue, effectQueue);
  }

  // All effects are now dirty. Nested writes cannot enqueue pending siblings twice.
  for (let i = 0; i < effectQueue.length; i++) {
    const effect = effectQueue[i];
    effect.scheduler?.schedule(effect);
  }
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
    revision: 0,
    computation,
    dependencies: NO_INPUTS,
    reads: 0,
    bySource: undefined,
    equal: options?.equal,
    id: RUNTIME.nextId++,
    label: options?.label,
    observerRefs: undefined,
    status: COMPUTED_STATUS_STALE,
    type: NODE_TYPE_COMPUTED,
    value: undefined as any,
    valueState: COMPUTED_VALUE_UNSET,
    version: 0,
  };

  return createComputedAtom(node);
};

function createComputedAtom<T>(node: ComputedNode<T>): Atom<T> {
  const computed = (() => getComputedValue(node)) as Atom<T>;
  computed[ATOM_SYMBOL] = node;

  return computed;
}

function clearComputedCache(node: ComputedNode<any>): void {
  clearedAt.set(node, RUNTIME.epoch);
  node.value = undefined;
  node.valueState = COMPUTED_VALUE_UNSET;
}

/** @internal */
export function destroyComputed<T>(node: ComputedNode<T>): void {
  node.status = COMPUTED_STATUS_STALE;
  clearComputedCache(node);

  // onDestroy may immediately resubscribe to this same computation.
  for (const ref of node.dependencies) disconnect(ref);
  node.dependencies = NO_INPUTS;
  node.reads = 0;
  node.bySource = undefined;
  destroyObserverRefs(node);
}

// Each source contributes one bit to every computation that reads it,
// including indirect reads. After exactly one write, disjoint masks rule
// out a change. Collisions and multiple writes fall back to exact versions.
function unaffectedByLastWrite(
  node: ComputedNode<any>,
  epoch: number,
): boolean {
  return (
    node.checkedAt + 1 === epoch && (node.inputMask & RUNTIME.changedMask) === 0
  );
}

// Only internal data is inspected here. No computation or callback runs
// until every visited node has been popped, including on early invalidation.
const validationPath: ComputedNode<any>[] = [];
const resumeAt: number[] = [];

function needsRefresh(node: ComputedNode<any>): boolean {
  const epoch = RUNTIME.epoch;
  if (unaffectedByLastWrite(node, epoch)) {
    node.checkedAt = epoch;
    return false;
  }
  const checkResets = node.checkedAt < lastDestruction;
  let current = node;
  let index = 0;

  for (;;) {
    if (index === current.dependencies.length) {
      if (current.status === COMPUTED_STATUS_STABLE) current.checkedAt = epoch;
      if (!validationPath.length) return node.status === COMPUTED_STATUS_STALE;
      current = validationPath.pop()!;
      index = resumeAt[validationPath.length];
      continue;
    }

    const ref = current.dependencies[index++];
    const source = ref.source;
    if ('state' in source) {
      if (source.version === ref.version && source.state === ATOM_STATE_ALIVE) {
        continue;
      }
    } else if (
      source.revision === ref.version &&
      source.status === COMPUTED_STATUS_STABLE
    ) {
      if (source.checkedAt !== epoch && !source.observerRefs?.live) {
        if (unaffectedByLastWrite(source, epoch)) {
          source.checkedAt = epoch;
          continue;
        }
        resumeAt[validationPath.length] = index - 1;
        validationPath.push(current);
        current = source;
        index = 0;
      }
      continue;
    }

    current.status = COMPUTED_STATUS_STALE;
    if (!checkResets) {
      while (validationPath.length) {
        validationPath.pop()!.status = COMPUTED_STATUS_STALE;
      }
      return true;
    }

    // A later input may have been destroyed even if an earlier one changed.
    // In that case the old result must not participate in equality checks.
    if (
      'state' in source
        ? destroyedVersions.get(source) === ref.version
        : (clearedAt.get(source) ?? 0) > current.checkedAt
    ) {
      clearComputedCache(current);
    }
  }
}

function getComputedValue<T>(node: ComputedNode<T>): T {
  if (node.status === COMPUTED_STATUS_COMPUTING) {
    // Computation results in a cyclic read of itself.
    throw new Error('Detected cycle in computations');
  }

  if (
    node.status === COMPUTED_STATUS_STALE ||
    node.valueState === COMPUTED_VALUE_ERROR ||
    (node.checkedAt !== RUNTIME.epoch &&
      !node.observerRefs?.live &&
      needsRefresh(node))
  ) {
    recomputeValue(node);
  }

  if (RUNTIME.activeObserver) {
    appendObserverToNode(node, RUNTIME.activeObserver);
  }

  if (node.valueState === COMPUTED_VALUE_ERROR) {
    throw node.value;
  }

  return node.value;
}

/** @internal */
function recomputeValue<T>(node: ComputedNode<T>): boolean {
  const prevObserver = RUNTIME.activeObserver;
  RUNTIME.activeObserver = node;

  node.status = COMPUTED_STATUS_COMPUTING;
  node.revision = nextSafeInteger(node.revision);
  // Stamp each distinct input on first read. Stable graphs need no scans.
  node.reads = 0;
  node.inputMask = 0;

  try {
    const newValue: T = node.computation();

    node.status = COMPUTED_STATUS_STABLE;

    const equal = node.equal ?? defaultEquals;
    if (
      node.valueState !== COMPUTED_VALUE_SET ||
      !equal(node.value, newValue)
    ) {
      node.value = newValue;
      node.valueState = COMPUTED_VALUE_SET;
      node.version = nextSafeInteger(node.version);
      return true;
    }
  } catch (err) {
    node.status = COMPUTED_STATUS_STABLE;
    // Errors can be retried even without a write to a tracked input.
    node.inputMask = -1;
    node.value = err;
    node.valueState = COMPUTED_VALUE_ERROR;
    node.version = nextSafeInteger(node.version);
    return true;
  } finally {
    RUNTIME.activeObserver = prevObserver;
    node.checkedAt = RUNTIME.epoch;
    if (node.reads < node.dependencies.length) pruneDependencies(node);
  }

  return false;
}

// 2.0 allows one last invalidation from the previous branch. Retain at
// most the preceding set of plain atoms while observed. Older branches
// and computed inputs (which could introduce a cycle) must be released.
function pruneDependencies(node: ComputedNode<any>): void {
  const inputs = node.dependencies;
  let switched = false;
  if (node.observerRefs?.live) {
    for (const ref of inputs) {
      if (ref.seen !== node.revision && !ref.retired) {
        switched = true;
        break;
      }
    }
  }

  let write = 0;
  for (const ref of inputs) {
    if (ref.seen !== node.revision) {
      if (
        ref.index >= 0 &&
        'state' in ref.source &&
        ref.version === ref.source.version &&
        (!switched || !ref.retired)
      ) {
        ref.retired = true;
      } else {
        if (ref.index >= 0) disconnect(ref);
        node.bySource?.delete(ref.source);
        continue;
      }
    }
    inputs[write++] = ref;
  }
  if (write < inputs.length) inputs.length = write;
  if (write <= 2) node.bySource = undefined;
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
    scheduler,
    sourceAtom,
    type: NODE_TYPE_EFFECT,
  };

  scheduler.schedule(node);

  return createSubscription(node);
};

// Keep the handle outside the closure that captures callback for waitChanges.
function createSubscription(node: EffectNode<any>) {
  return {
    destroy: () => destroyEffect(node),
  };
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
    disconnect(node.ref);
    node.ref = undefined;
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
export function notifyEffect<T>(
  node: EffectNode<T>,
  queue?: EffectNode<any>[],
): void {
  if (node.isDestroyed || node.dirty) return;
  node.dirty = true;

  if (queue) queue.push(node);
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
  if (ref && !node.isDestroyed) recordRead(ref);

  try {
    if (node.isDestroyed) {
      return;
    }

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
