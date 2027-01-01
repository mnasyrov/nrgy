import { summarize } from '../../../../../docs/assets/benchmarks/calculate.mjs';
import measurements from '../../../../../docs/assets/benchmarks/measurements.json';

// Precompute once for VitePress. The raw triples stay in the download.
export default {
  load() {
    return summarize(measurements);
  },
};
