import { describe, expect, it, vi } from 'vitest';

import { flushMicrotasks } from '../internals/test/flushMicrotasks';

import {
  createMicrotaskScheduler,
  createSyncTaskScheduler,
} from './schedulers';

vi.mock('../internals/reportError', async () => {
  (globalThis as any).reportError = (error: any) => {
    (globalThis as any)?.onerror?.(error);
  };

  const originalModule = await vi.importActual<any>('../internals/reportError');

  return {
    __esModule: true,
    ...originalModule,
  };
});

type ScheduledCallback = () => void;
const callbackExecutor = (callback: ScheduledCallback) => callback();

describe('MicrotaskScheduler', () => {
  describe('runnableAction argument', () => {
    it('should be used to for execution of tasks', async () => {
      const scheduler =
        createMicrotaskScheduler<ScheduledCallback>(callbackExecutor);
      const task = vi.fn();

      scheduler.schedule(task);
      await flushMicrotasks();

      expect(task).toBeCalledTimes(1);
    });
  });

  describe('isEmpty()', () => {
    it('should return true if execution queue is empty', async () => {
      const scheduler =
        createMicrotaskScheduler<ScheduledCallback>(callbackExecutor);
      expect(scheduler.isEmpty()).toBe(true);

      scheduler.schedule(vi.fn());
      expect(scheduler.isEmpty()).toBe(false);

      await flushMicrotasks();

      expect(scheduler.isEmpty()).toBe(true);
    });
  });

  describe('schedule()', () => {
    it('should schedule microtasks', async () => {
      const task1 = vi.fn();
      const task2 = vi.fn();
      const task3 = vi.fn();
      const tasks = [task1, task2, task3];

      const scheduler =
        createMicrotaskScheduler<ScheduledCallback>(callbackExecutor);

      tasks.forEach(scheduler.schedule);
      tasks.forEach((task) => expect(task).toBeCalledTimes(0));

      await flushMicrotasks();

      tasks.forEach((task) => expect(task).toBeCalledTimes(1));
    });
  });

  describe('execute()', () => {
    it('should execute the queue', async () => {
      const scheduler =
        createMicrotaskScheduler<ScheduledCallback>(callbackExecutor);

      scheduler.schedule(vi.fn());
      scheduler.schedule(vi.fn());
      expect(scheduler.isEmpty()).toBe(false);

      scheduler.execute();
      expect(scheduler.isEmpty()).toBe(true);
    });

    it('should do nothing if execute() is called multiple times by the scheduled task', async () => {
      const scheduler =
        createMicrotaskScheduler<ScheduledCallback>(callbackExecutor);

      const task2 = vi.fn();

      const task1 = vi.fn(() => {
        scheduler.schedule(task2);
        expect(scheduler.isEmpty()).toBe(false);

        scheduler.execute();
        scheduler.execute();
        expect(scheduler.isEmpty()).toBe(false);
      });

      scheduler.schedule(task1);

      await flushMicrotasks();

      expect(scheduler.isEmpty()).toBe(true);
      expect(task1).toBeCalledTimes(1);
    });
  });

  describe('resume()', () => {
    it('should schedule execution when resuming with non-empty queue', async () => {
      const scheduler =
        createMicrotaskScheduler<ScheduledCallback>(callbackExecutor);

      // Pause and enqueue tasks while paused
      scheduler.pause();
      const task = vi.fn();
      scheduler.schedule(task);

      // Let the internal planned execute() run while paused — it
      // resets isPlanned=false and exits without draining.
      await flushMicrotasks();

      expect(task).toHaveBeenCalledTimes(0);

      // Resume: must re-schedule a microtask to drain the queue.
      scheduler.resume();
      expect(task).toHaveBeenCalledTimes(0);

      await flushMicrotasks();

      expect(task).toHaveBeenCalledTimes(1);
      expect(scheduler.isEmpty()).toBe(true);
    });
  });
});

describe('SyncTaskScheduler', () => {
  it('drains nested tasks after the current task and respects a pause', () => {
    const log: number[] = [];
    const queue = createSyncTaskScheduler<ScheduledCallback>(callbackExecutor);
    queue.schedule(() => {
      log.push(1);
      queue.schedule(() => {
        log.push(3);
        queue.pause();
        queue.schedule(() => log.push(5));
      });
      log.push(2);
      queue.schedule(() => log.push(4));
    });
    expect(log).toEqual([1, 2, 3]);
    queue.schedule(() => log.push(6));
    queue.resume();
    expect(log).toEqual([1, 2, 3, 4, 5, 6]);
    expect(queue.isEmpty()).toBe(true);
  });

  describe('runnableAction argument', () => {
    it('should be used to for execution of tasks', async () => {
      const scheduler =
        createSyncTaskScheduler<ScheduledCallback>(callbackExecutor);
      const task = vi.fn();

      scheduler.schedule(task);

      expect(task).toBeCalledTimes(1);
    });
  });

  describe('isEmpty()', () => {
    it('should return true if execution queue is empty', async () => {
      const scheduler =
        createSyncTaskScheduler<ScheduledCallback>(callbackExecutor);
      expect(scheduler.isEmpty()).toBe(true);

      // Task is executed during scheduling
      scheduler.schedule(vi.fn());
      expect(scheduler.isEmpty()).toBe(true);

      // Check isEmpty() during execution of a task
      scheduler.schedule(() => {
        scheduler.schedule(vi.fn());
        expect(scheduler.isEmpty()).toBe(false);
      });

      // Finally, it should be empty
      expect(scheduler.isEmpty()).toBe(true);
    });
  });

  describe('schedule()', () => {
    it('should schedule tasks', async () => {
      const task = vi.fn();

      const scheduler =
        createSyncTaskScheduler<ScheduledCallback>(callbackExecutor);
      scheduler.schedule(task);
      scheduler.schedule(task);
      scheduler.schedule(task);

      expect(task).toBeCalledTimes(3);
    });
  });

  describe('execute()', () => {
    it('should execute the queue', async () => {
      const scheduler =
        createSyncTaskScheduler<ScheduledCallback>(callbackExecutor);

      scheduler.schedule(vi.fn());
      scheduler.schedule(vi.fn());
      expect(scheduler.isEmpty()).toBe(true);
    });

    it('should do nothing if execute() is called multiple times by the scheduled task', () => {
      const scheduler =
        createSyncTaskScheduler<ScheduledCallback>(callbackExecutor);

      const task2 = vi.fn();

      const task1 = vi.fn(() => {
        scheduler.schedule(task2);
        expect(scheduler.isEmpty()).toBe(false);

        scheduler.execute();
        scheduler.execute();
        expect(scheduler.isEmpty()).toBe(false);
      });

      scheduler.schedule(task1);

      expect(scheduler.isEmpty()).toBe(true);
      expect(task1).toBeCalledTimes(1);
    });
  });
});
