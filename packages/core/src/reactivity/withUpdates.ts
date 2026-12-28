import type { SourceAtom, SourceAtomUpdates } from './types';

/**
 * Return a separate source sharing the state and lifetime of `source`.
 * Each named action forwards its arguments to the corresponding updater.
 */
export function withUpdates<
  T,
  U extends Record<string, (value: T, ...args: any[]) => T>,
>(
  source: SourceAtom<T>,
  updates: U,
): SourceAtom<T> & { readonly updates: SourceAtomUpdates<T, U> } {
  // In 2.x the detachable method already has private access to storage.
  // Delegation also works with sources created before this helper existed.
  return source.withUpdates(updates);
}
