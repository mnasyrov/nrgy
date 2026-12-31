# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [2.1.0](https://github.com/mnasyrov/nrgy/compare/v2.0.0...v2.1.0) (2026-12-31)

* Add `withUpdates(source, actions)` to `@nrgyjs/core`. The existing `source.withUpdates(actions)` method and `source()` reads continue to work. Both ways of defining actions share the source's value and lifetime.
* Reuse unchanged dependencies. Computations downstream of an unchanged intermediate result can skip work. Keep `compute` callbacks pure. A write to a live atom from `compute` raises `AtomUpdateError` even inside `runAsUntracked`.
* Fix stale reads when `onDestroy()` reads a computation and then writes to its atom. Pending notifications and cleanup continue after an error. Make ordering explicit when independent subscribers need to coordinate.
* Destroying an input or its scope releases obsolete cached results of unsubscribed computations, even while the application holds the getter. Recalculation stays lazy. A custom `equal` comparison can still require the previous value.
* Reduce the time and memory needed when the last subscriber leaves a linear chain of computations that return objects or functions. The chain can share cache storage on the source atom. Unsubscribing does not trigger recomputation.
* Align the React requirement of `@nrgyjs/ditox-react` with `@nrgyjs/react` at React 18 or later. Keep one copy of `@nrgyjs/core` per reactive graph.

# [2.1.0-rc.4](https://github.com/mnasyrov/nrgy/commit/e73145b6ba5069e91075e07e6d45a7094bd3d395) (2026-12-30)

### Computed chains

* Reduce the work and memory needed when the last subscriber leaves a linear chain of object or function results. Eligible computations share cache storage on the source atom. Detaching the chain does not run user computations.
* Skip unnecessary cache operations for numeric intermediate results. Keep the existing behavior for shared readers, pending changes, custom equality, errors and teardown.
* No public API changes or migration steps from RC3.

# [2.1.0-rc.3](https://github.com/mnasyrov/nrgy/commit/bc8d3938f44700cd53dc78a9c3d1a7b729214367) (2026-12-30)

### Detached computations

* Destroying an input or its scope releases obsolete cached objects and errors when a computation has no subscribers. Keeping the getter no longer requires reading it to release those entries. The computation stays lazy. Garbage collection determines when memory is reclaimed.
* A pending write can still make the old value relevant to `equal`. If a reset and a successful retry after an error share a timestamp, the reset takes precedence. A retry's old fallback expires on the next write or reset.
* Drop stale results after a write from `onDestroy()` even when the last subscription is cancelled inside `batch()`. Keep results belonging to other readers.
* Store ordinary numeric results directly while preserving `Object.is` semantics for signed zero and NaN.

### React compatibility

* Require React 18 or later in `@nrgyjs/ditox-react` to match its existing dependency on `@nrgyjs/react`. Install the Nrgy packages together when testing a release candidate.

# [2.1.0-rc.2](https://github.com/mnasyrov/nrgy/commit/7105660d6105e42825f7925cf0ededf307eb9fb5) (2026-12-29)

### Bug Fixes

* **core:** skip obsolete readers when a computation switches to a failing branch during teardown ([9cf8a87](https://github.com/mnasyrov/nrgy/commit/9cf8a87296f1246f76bc4796b9fc3164d1a509e9))
* **core:** reflect writes made in an atom’s `onDestroy()` on the next read of a cached computation ([1fb7780](https://github.com/mnasyrov/nrgy/commit/1fb7780ae1176f861defcabb1230ce7f0b696ad9))
* **core:** keep pending computations connected to live inputs during `batch` and cancel a write if its comparator destroys the atom ([fb6133b](https://github.com/mnasyrov/nrgy/commit/fb6133b23a3cc49f7a6a4d0762c2275133f01c12))
* **website:** fix links in the English and Russian documentation ([4d8adb9](https://github.com/mnasyrov/nrgy/commit/4d8adb946c1f50108a29f0ebf38dd7d6b4307c4b))

### Documentation

* Explain the 2.0 to 2.1 upgrade, independent subscriber order and reading a computation during teardown.

# [2.1.0-rc.1](https://github.com/mnasyrov/nrgy/commit/9a087107605d14cb5639e8e9aad9914fd100ee58) (2026-12-29)

### Atoms and named updates

* Read atoms with `source()`. RC1 removes the `.get()` introduced in RC0. Pass `source` itself when a callback needs to read the value.
* Keep the standalone `withUpdates(source, actions)` added in RC0 and the detachable `source.withUpdates(actions)` method from 2.0. Both views share the original value and lifetime.

### Reactive updates

* Reuse unchanged input positions during dependency tracking. On eligible paths the runtime can reuse downstream caches when a computed value stays equal. Pure computations may run fewer times.
* Avoid redundant synchronous deliveries when a sibling already observed the same version. Mixed readers still check their other inputs. Repeated changes switch the path back to ordinary invalidation.
* Preserve explicit reads inside `batch()` and cycle detection when a reader switches branches. Effects already queued keep their order.

### Upgrading from 2.0.0

* Writes during `compute()` are rejected even inside `runAsUntracked()`. Move writes into actions or effects. Updating a destroyed source skips the updater.
* When testing this prerelease, upgrade the Nrgy integrations together with core. Peer ranges in the 2.0.0 integrations exclude prerelease versions of core.
* Pending notifications and cleanup continue after errors. Avoid relying on the relative order of independent computed branches. A direct subscriber added inside a batch keeps its subscription position on subsequent writes.

# [2.1.0-rc.0](https://github.com/mnasyrov/nrgy/commit/b8a385bd750d6c411c47e5c8017918991334e4bb) (2026-12-28)

### Features

* **core:** add get as a detached atom reader alongside callable reads ([19b22d5](https://github.com/mnasyrov/nrgy/commit/19b22d52bacb326dc06b6e29075d7dedd677f168))
* **core:** export standalone withUpdates and keep the source method ([f1d99a4](https://github.com/mnasyrov/nrgy/commit/f1d99a4cf3bad2a8a11a9cd85168b6abf76d114a))

### Performance Improvements

* **core:** integrate G17 reactivity and lifecycle fixes for 2.1 ([d531ae9](https://github.com/mnasyrov/nrgy/commit/d531ae92840032893ef4f0a47739350bf2d02954))

# [2.0.0](https://github.com/mnasyrov/nrgy/compare/v1.0.5...v2.0.0) (2026-09-18)

### Features

* **react:** migrate useAtom() and useAtoms() to useSyncExternalStore ([f014da4](https://github.com/mnasyrov/nrgy/commit/f014da4d985b048d63a48219ccb91909d6941838))

### BREAKING CHANGES

* **react:** `@nrgyjs/react` requires React 18 or newer.

## [1.0.5](https://github.com/mnasyrov/nrgy/compare/v1.0.4...v1.0.5) (2026-08-07)

### Bug Fixes

* React hooks in extension providers under useController() ([#6](https://github.com/mnasyrov/nrgy/issues/6)) ([5306ffc](https://github.com/mnasyrov/nrgy/commit/5306ffc9a88e6cdb2d61929baf086e6fadd65f2d))

## [1.0.4](https://github.com/mnasyrov/nrgy/compare/v1.0.3...v1.0.4) (2026-05-28)

### Bug Fixes

* prevent lost scheduler tasks under wrapped ring buffer growth ([938d601](https://github.com/mnasyrov/nrgy/commit/938d60128acfda732d9424aa817ce0d1e859718d))

## [1.0.3](https://github.com/mnasyrov/nrgy/compare/v1.0.2...v1.0.3) (2026-04-08)

### Bug Fixes

* stabilize observe subscriptions during reentrant updates ([02ae5dd](https://github.com/mnasyrov/nrgy/commit/02ae5dda812a7a469451fcf116e0e9a2736af94d))

## [1.0.2](https://github.com/mnasyrov/nrgy/compare/v1.0.1...v1.0.2) (2026-03-04)

### Bug Fixes

* update type declaration to use `DestroyableAtom` from `@nrgyjs/core` ([f78e464](https://github.com/mnasyrov/nrgy/commit/f78e464457bacbd4d894b100420b12b638b057b3))

## [1.0.1](https://github.com/mnasyrov/nrgy/compare/v1.0.0...v1.0.1) (2026-03-02)

**Note:** Version bump only for package nrgy-root

# [1.0.0](https://github.com/mnasyrov/nrgy/compare/v1.0.0-alpha.1...v1.0.0) (2026-03-02)

**Note:** Version bump only for package nrgy-root

# [1.0.0-alpha.1](https://github.com/mnasyrov/nrgy/compare/v1.0.0-alpha.0...v1.0.0-alpha.1) (2026-02-25)

**Note:** Version bump only for package nrgy-root

# [1.0.0-alpha.0](https://github.com/mnasyrov/nrgy/compare/v0.0.46...v1.0.0-alpha.0) (2026-02-24)

### Bug Fixes

* empty observerRefs on destroy ([e52ed38](https://github.com/mnasyrov/nrgy/commit/e52ed38a17e3824f92b5ac5bf35790d96f0cc4d9))
* Fixed typing of `batch()` function ([a3af8ff](https://github.com/mnasyrov/nrgy/commit/a3af8ffcff740ca9e7cd59037dcb3dbfaad0b37b))
* Set VALUE_UNSET on destroying Computed ([ff6c0da](https://github.com/mnasyrov/nrgy/commit/ff6c0da7bf7c4685450cf0d1a285a359dbbfded6))

### Features

* add `withUpdates` method to SourceAtom for defining and applying pre-configured updates ([26161a6](https://github.com/mnasyrov/nrgy/commit/26161a68fce6581d5e21f6799c1c41b7ee57e9f2))
