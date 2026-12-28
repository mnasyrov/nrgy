import { RUNTIME } from '../reactivity/reactivity';

/**
 * Runs `action` synchronously without tracking its reads for the current observer.
 * Writes to live atoms inside `compute()` still throw `AtomUpdateError`.
 */
export function runAsUntracked<T>(action: () => T): T {
  return RUNTIME.runAsUntracked(action);
}
