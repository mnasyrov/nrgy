# Comparing Nrgy with js-reactivity-benchmark

[По-русски](README.ru.md) · [Core benchmarks](../../README.md)

Run the [pinned upstream suite][upstream] on production ESM builds in Node.js.
By default, `nrgy` is the published `@nrgyjs/core@2.0.0` and `dev` is the current
working tree. Use `--all` to include the 16 standard upstream engines.

## First run

Run these commands from the Nrgy repository root. Install Git, tar, npm and
pnpm first. The upstream `packageManager` field selects pnpm 12.21.0.
Node.js 26.13.0 was used for validation. On older Node.js releases, check the
[locked dependencies][lock]. Angular requires Node.js 22.22.3+ in the 22.x
line, 24.15.0+ in the 24.x line, or 26+.

```sh
npm ci
npm ci --prefix benchmarks
npm run benchmark:external:smoke
npm run benchmark:external
```

The first run fetches the pinned commit from GitHub and installs dependencies
from the frozen pnpm lockfile. Later runs reuse the local cache under
`artifacts/js-reactivity-benchmark/cache/`. To supply the commit from a local
Git clone, set `JSRB_REPO` on the first run. The runner uses the committed
files, leaving the clone and its uncommitted changes untouched. Installing
dependencies may still require network access.

```sh
JSRB_REPO="$HOME/dev/opensource/js-reactivity-benchmark" \
  npm run benchmark:external:smoke
```

The cache keeps Git objects and dependencies by revision. Every run extracts
fresh sources. If a run was interrupted and the runner reports a lock, check
the PID in the indicated `.running` file. Remove the stale lock only after
confirming that the process has stopped.

## Select workloads

```sh
npm run benchmark:external:smoke -- --all
npm run benchmark:external -- --all
npm run benchmark:external -- --framework nrgy,dev,alien,preact,vue --repeats 5
npm run benchmark:external -- --suite kairo --case diamond --repeats 7
npm run benchmark:external -- --suite dynamic --unobserved
npm run benchmark:external -- --suite cellx --stress --timeout 180000
npm run benchmark:external -- --help
```

Choose either `--all` or a comma-separated list of [engine IDs][registry]
with `--framework`. The standard list excludes experimental Legend State.
`--suite` accepts `kairo,mol,s,dynamic,cellx`. Select exactly one suite for
`--case`. The defaults are three samples and a 120,000 ms timeout per engine
and suite. Smoke runs check correctness on shorter workloads. Keep unobserved
Dynamic graphs and deep CellX stress runs separate from standard timings.

## Read a report

The runner prints the path to a new directory under
`artifacts/js-reactivity-benchmark/reports/`. Git ignores the reports and cache.

- `manifest.json` records revisions, build hashes and options. The two Nrgy
  packages can have identical version numbers. Use the ESM hashes to identify
  the exact builds.
- `upstream.json` contains the environment, versions and individual timings.
  The upstream CSV and Markdown files use the fastest sample.
- Successful timed runs also produce `matrix.csv` and a self-contained
  `index.html`. Both use median times in milliseconds. Open the HTML locally,
  select a baseline, click a scenario to compare engines or print to PDF
  using the browser's landscape A3 layout.

To regenerate the HTML and matrix from existing JSON, replace `RUN_ID` with
the directory name printed by the runner.

```sh
npm run benchmark:external:report -- artifacts/js-reactivity-benchmark/reports/RUN_ID
```

Each suite runs in a fresh process per engine. A ratio of 0.8 means 20% less
time than the selected baseline. Suite summaries use the geometric mean of
per-case ratios. The range spans the smallest and largest sample. Repeat in
fresh processes on the same idle machine before interpreting small differences.

Dynamic includes graph creation and reads inside batches. In the upstream
`dynamic component` case, even input values stop switching branches after
the first pass. Short CellX samples are sensitive to noise. Use the
[internal benchmarks](../../README.md) to investigate branch switching and
memory retention. Browser rendering requires separate measurements.

## Maintain the integration

The runner builds and packs the local core and uses the `nrgy-baseline`
alias from the benchmark lockfile for the release. It registers the same
adapter for both in an isolated copy, checks types and adapter tests, then
verifies the SHA-256 hashes of both ESM inputs against the Vite source map.
The adapter uses Nrgy `batch` for writes and runs graph setup immediately so
CellX notifications stay within the timed operation. It destroys effects on
cleanup and propagates computation errors.

Before fetching or building, the runner compares the installed release ESM
against `releaseSha256` in [run.mjs](run.mjs). When changing the baseline,
update its npm alias and lockfile first. Download the tarball listed in
`benchmarks/package-lock.json`, verify that its SHA-512 matches `integrity`,
then take the SHA-256 of `package/dist/index.js` from that tarball. Update the
pin, documented version and same-version substitution test together.

When updating the pin, review the upstream workloads, registry, dependency
versions and timers. Update the revision and lockfile checksum in
[upstream.mjs](upstream.mjs), the links below and any affected adapter or
report expectations together. Run the integration
tests, then check all engines with a fresh cache and repeat with a warm cache.
Start a separate series when workloads change.

```sh
npm run benchmark:external:test
npm run benchmark:external:smoke -- --all
npm run benchmark:external -- --all
```

[upstream]: https://github.com/transitive-bullshit/js-reactivity-benchmark/tree/b79242895c35307da995dd271d6f1b570472a826
[lock]: https://github.com/transitive-bullshit/js-reactivity-benchmark/blob/b79242895c35307da995dd271d6f1b570472a826/pnpm-lock.yaml
[registry]: https://github.com/transitive-bullshit/js-reactivity-benchmark/blob/b79242895c35307da995dd271d6f1b570472a826/src/registry.ts
