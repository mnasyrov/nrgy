import { nrgyQueueMicrotask } from '../internals/queueMicrotask';

import {
  fastRingBuffer,
  isEmptyFastRingBuffer,
  pushFastRingBuffer,
  shiftFastRingBuffer,
} from './fastArray';

/**
 * Task scheduler interface
 */
export type TaskScheduler<Task> = Readonly<{
  /** Check if the execution queue is empty */
  isEmpty(): boolean;

  /** Schedule a task */
  schedule(task: Task): void;

  /** Execute the queue */
  execute(): void;

  /** Pause the queue */
  pause(): void;

  /** Resume the queue */
  resume(): void;
}>;

/**
 * Creates a microtask scheduler
 */
export function createMicrotaskScheduler<Task>(
  taskExecutor: (task: Task) => void,
): TaskScheduler<Task> {
  return createScheduler(taskExecutor, true);
}

/**
 * Creates a synchronous task scheduler
 */
export function createSyncTaskScheduler<Task>(
  taskExecutor: (task: Task) => void,
): TaskScheduler<Task> {
  return createScheduler(taskExecutor, false);
}

function createScheduler<Task>(
  taskExecutor: (task: Task) => void,
  deferred: boolean,
): TaskScheduler<Task> {
  const queue = fastRingBuffer<Task>();
  let isPlanned = false;
  let isActive = false;
  let isPaused = false;

  // Keep FIFO order, including tasks added by a failing task. A pause
  // still takes effect immediately. Even undefined is a valid exception.
  const drain = (failure?: { error: unknown }) => {
    while (!isPaused && !isEmptyFastRingBuffer(queue)) {
      const task = shiftFastRingBuffer(queue)!;
      try {
        taskExecutor(task);
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure) throw failure.error;
  };

  const execute = () => {
    if (isActive) return;
    isPlanned = false;
    isActive = true;
    try {
      drain();
    } finally {
      isActive = false;
    }
  };

  const plan = () => {
    if (!isPlanned && !isActive) {
      isPlanned = true;
      nrgyQueueMicrotask(execute);
    }
  };

  const scheduleAsync = (entry: Task) => {
    pushFastRingBuffer(queue, entry);
    plan();
  };

  const scheduleSync = (entry: Task) => {
    // Avoid a ring-buffer round trip when no older work is pending.
    if (isActive || isPaused || !isEmptyFastRingBuffer(queue)) {
      pushFastRingBuffer(queue, entry);
      if (!isActive && !isPaused) execute();
      return;
    }

    isActive = true;
    try {
      taskExecutor(entry);
    } catch (error) {
      drain({ error });
    } finally {
      isActive = false;
    }
    if (!isEmptyFastRingBuffer(queue)) execute();
  };

  return {
    isEmpty: () => isEmptyFastRingBuffer(queue),
    schedule: deferred ? scheduleAsync : scheduleSync,
    execute,
    pause: () => {
      isPaused = true;
    },
    resume: () => {
      isPaused = false;
      if (isEmptyFastRingBuffer(queue)) return;
      if (deferred) plan();
      else execute();
    },
  };
}
