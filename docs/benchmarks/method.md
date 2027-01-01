---
description: Review the benchmark setup, download the measurements and reproduce the calculations and memory checks for Nrgy 2.1 and 2.0.
aside: false
---

# Method and data

[Download the full PDF in Russian](/assets/benchmarks/js-reactivity-benchmark.pdf) · [Results CSV](/assets/benchmarks/results.csv) · <a href="/assets/benchmarks/measurements.json" download>Measurements JSON</a> · <a href="/assets/benchmarks/calculate.mjs" download>Calculation script</a>

## What was measured

On 31 December 2026 (UTC+3), the same production ESM bundles ran on
macOS (Apple M2 Pro, arm64) and Fedora 44 (Intel Core i5-8259U, x64).
Both machines used Node.js 26.13.0 with V8 14.6.202.34-node.40.

Nrgy 2.0.0 came from npm. The 2.1.0 measurements used the
[pre-release revision](https://github.com/mnasyrov/nrgy/commit/e73145b6ba5069e91075e07e6d45a7094bd3d395).
The SHA-256 hashes of both `@nrgyjs/core` runtime files, `index.js` and
`index.cjs`, match [the final release](https://github.com/mnasyrov/nrgy/tree/v2.1.0).
The JSON lists these hashes and all package versions.

The [upstream benchmark](https://github.com/transitive-bullshit/js-reactivity-benchmark/tree/b79242895c35307da995dd271d6f1b570472a826)
was pinned to `b7924289` with its lockfile and pnpm 12.21.0. We used the
standard observed workload. Each combination of library, group and mode
ran in a fresh Node.js process. There were five groups with 34 tasks in
total — Kairo (8), Mol (1), S (17), Dynamic (5) and CellX (3).

## Stock and Explicit

Stock tracks dependencies while the effect runs. Explicit passes a known
source directly to the adapter when possible. In Nrgy the two paths use
the following calls, with cleanup and error handling omitted here.

```ts
// Stock
const observer = syncEffect(compute(fn), () => {});

// Explicit
const direct = syncEffect(source.read, callback);
```

The 17 tasks outside S include eligible subscriptions. Dynamic dependencies
still use the normal effect. Nrgy, Preact Signals, MobX, Reactive Engine,
Tansu, Vue and SolidJS support the direct path in these adapters. An asterisk
marks the other ten libraries in Explicit. Setup counts only where the
upstream timer includes it.

## Recalculate the results

Save `measurements.json` and `calculate.mjs` together. Run this command
with Node.js 26.13.0. It uses the saved samples and requires no dependencies.

```sh
node calculate.mjs > results.csv
```

- `samplesMs` contains three observations per task and build in the order of
  `cases` and `builds`. The 7,344 observations give 2,448 medians.
- A time is the duration of one benchmark task in milliseconds. The overall
  score is `exp(mean(log(task median)))` over 34 tasks. Each group uses the
  same formula over its own tasks. The change is `(time₂.₁ / time₂.₀ − 1) × 100%`.
- The scale compares unrounded values with the minimum of all 18 entries,
  even on the two-version page. Ratios below 1.00000001 count as ties.
  The next bands end at 1.25×, 2×, 4× and 8× inclusive.
- `peakMiB` holds the five process peaks from `ru_maxrss` in suite order,
  converted to MiB. The overall peak is their maximum.
- Three observations give limited precision. Short CellX tasks are
  particularly noisy. These tests cover reactive graphs in Node.js.
  Browser rendering needs separate measurements.

## Reproduce the buffer check

Save <a href="/assets/benchmarks/retention.mjs" download>retention.mjs</a> in an empty
directory. Run the following for each version, changing the package version
to `2.0.0` for the second run.

```sh
npm install --save-exact @nrgyjs/core@2.1.0
node --expose-gc retention.mjs read
node --expose-gc retention.mjs pending
node --expose-gc retention.mjs cancel
```

Each case keeps 128 readers alive. `read` destroys the scope after a read.
`pending` writes before destroying the scope. `cancel` writes, destroys the
source and cancels the subscription inside one batch. We record the change
in `arrayBuffers` after five GCs, before any new read.

The other lifecycle rows in the JSON are ESM medians for the two Nrgy versions.
Times come from three pairs of processes. Each chain run uses 44 graphs per
pass, 36 warm-up passes and 38 timed passes. Heap estimates use two pairs of
processes and the change in `heapUsed` after three GCs, divided by 540 graphs
or 10,000 atoms. Each of the 12 computations in the chain returns the same
object. The extra-reader case keeps a subscription at node six.
