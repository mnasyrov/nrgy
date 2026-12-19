import * as baseline from '@nrgyjs/core';
import * as candidate from 'nrgy-dev';
import { retain } from './util/cleanup';
import type { ReactiveFramework } from './util/reactiveFramework';

// Keep the workload and the adapter identical for both distributions.
function bridge(name: string, api: typeof baseline): ReactiveFramework {
  return {
    name,
    signal(value) {
      const a = api.atom(value);
      return { read: a, write: a.set };
    },
    computed(fn) {
      return { read: api.compute(fn) };
    },
    effect(fn) {
      const sub = api.syncEffect(api.compute(fn), () => {}, {
        onError(error) {
          throw error;
        },
      });
      retain(() => sub.destroy());
    },
    withBatch: api.batch,
    withBuild: (fn) => fn(),
  };
}
export const release = bridge('Nrgy npm', baseline);
export const dev = bridge('Nrgy local', candidate);
