# Nrgy core benchmarks

[По-русски](README.ru.md)

## External comparison

[Compare Nrgy with js-reactivity-benchmark](external/js-reactivity/README.md)
using a pinned revision, cached dependencies and interactive reports. After
the [first-run setup](external/js-reactivity/README.md#first-run), use
`npm run benchmark:external` for the current build and release, or
`npm run benchmark:external -- --all` to include other libraries.

## Run from the repository root

After installing the root dependencies, install the separate benchmark lockfile
once with `npm ci --prefix benchmarks`. The alias `nrgy-baseline` pins
`@nrgyjs/core@2.0.0`. Each of these commands builds the local core before
comparing it with the baseline.

```sh
npm run benchmark:compare
npm run benchmark:full
npm run benchmark:memory
```

The existing `npm run benchmark` runs the Tinybench suite in `index.mjs`.

For an existing build, use Node directly. This also keeps npm and build messages
out of JSON captured from stdout.

```sh
node benchmarks/compare.mjs --json
node benchmarks/compare.mjs --full --cjs
node --expose-gc benchmarks/memory.mjs --json
node benchmarks/compare.mjs --baseline ./old/dist --candidate ./packages/core/dist
```

Both scripts accept `--baseline` and `--candidate` as paths relative to the
current directory or absolute paths. Pass a package directory, a `dist`
directory or an entry file. An explicit baseline bypasses the npm alias.
ESM uses `index.js`. For CommonJS, use `--cjs` and `index.cjs` for both builds.
Reports include Node, platform, architecture, paths and SHA-256 hashes of the
entry files. JSON includes individual samples.

## Update performance

The quick suite uses 2,048 writes per case and seed 42. Each pair alternates
which build runs first. After eight warmups, the report gives the median of 16
timings per build in milliseconds. A candidate-to-baseline ratio below 1 means
the candidate ran faster. Each timed interval covers writes and reads or
synchronous notifications. Setup and teardown run outside that interval.

- `diamond` joins two branches and delivers one notification per write.
- `dag-pull` and `dag-push` vary one dependency by the parity of another.
  Four layers each contain 16 nodes. Four outputs are read directly or observed
  via synchronous effects.
- `fan-out` connects 64 effects to one computation.

`--full` adds a chain of 256 computations, 512 parallel computations, 256
inputs feeding one output, repeated reads of one input, a stable intermediate
result and two eight-layer graphs of width 256. The latter observe all outputs
or read one in 16 with a value change every 32 writes.

`branched-pull` and `branched-push` add 128 writes to six layers of 33
nodes with nine outputs. Each node selects six distinct inputs from the
previous layer. At three out of four positions an odd first input makes
the node skip one of the other five. This exercises changing input order
and membership beyond the two-input graphs.

An independent evaluator recomputes all nodes in order. During the first warmup
the suite checks the output sequence against that evaluator. Every sample also
checks the checksum, callback count and reproducibility of the computation
count within each build. Counts exclude initial reads and notifications.
Different implementations may perform different numbers of computations.
Compare repeated runs on the same idle machine before drawing conclusions
from small timing differences. Repeat the comparison in fresh processes
with the paths for `--baseline` and `--candidate` swapped equally often.
Group results by build hash to reduce the effect of load order.

## Memory after unsubscribe

`memory.mjs` creates 10,000 concurrent subscriptions with a private
computation per effect (`inline`) or a single shared computation (`shared`).
Both synchronous and deferred modes run, with `runEffects()` flushing deferred
work after each post-unsubscribe write. This catches a stray notification even
when the second write restores the initial value. Each build gets two warmups
and six samples per case.

`destroyMs` measures the full unsubscribe loop. The three byte columns show
median changes in V8 `heapUsed` since just before subscribing, while active,
after unsubscribe and after two writes. Explicit GC runs outside the timer.
Small negative deltas can arise from GC noise.

`sourceLive` and `sharedSlots` capture live source references and allocated
shared slots immediately after unsubscribe. `sourceTail` counts references
beyond the logical end after two writes. The candidate must release all
observer slots at both checkpoints. The suite checks both builds for unwanted
notifications. If the private node format changes, update `inspect` before
interpreting the results.

A separate synchronous probe performs 10,000 sequential subscribe/unsubscribe
cycles and reports callbacks reachable through `WeakRef` at both checkpoints.
GC determines their lifetime. Neither these counts nor heap or time deltas
serve as pass/fail thresholds.
