# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [2.1.0-rc.0](https://github.com/mnasyrov/nrgy/compare/v2.0.0...v2.1.0-rc.0) (2026-12-28)

### Features

* **core:** add get as a detached atom reader alongside callable reads ([19b22d5](https://github.com/mnasyrov/nrgy/commit/19b22d52bacb326dc06b6e29075d7dedd677f168))
* **core:** export standalone withUpdates and keep the source method ([f1d99a4](https://github.com/mnasyrov/nrgy/commit/f1d99a4cf3bad2a8a11a9cd85168b6abf76d114a))

### Performance Improvements

* **core:** integrate G17 reactivity and lifecycle fixes for 2.1 ([d531ae9](https://github.com/mnasyrov/nrgy/commit/d531ae92840032893ef4f0a47739350bf2d02954))

# [2.0.0](https://github.com/mnasyrov/nrgy/compare/v1.0.5...v2.0.0) (2026-09-18)

**Note:** Version bump only for package @nrgyjs/core

## [1.0.5](https://github.com/mnasyrov/nrgy/compare/v1.0.4...v1.0.5) (2026-08-07)

### Bug Fixes

* React hooks in extension providers under useController() ([#6](https://github.com/mnasyrov/nrgy/issues/6)) ([5306ffc](https://github.com/mnasyrov/nrgy/commit/5306ffc9a88e6cdb2d61929baf086e6fadd65f2d))

## [1.0.4](https://github.com/mnasyrov/nrgy/compare/v1.0.3...v1.0.4) (2026-05-28)

### Bug Fixes

* prevent lost scheduler tasks under wrapped ring buffer growth ([938d601](https://github.com/mnasyrov/nrgy/commit/938d60128acfda732d9424aa817ce0d1e859718d))

## [1.0.3](https://github.com/mnasyrov/nrgy/compare/v1.0.2...v1.0.3) (2026-04-08)

### Bug Fixes

* stabilize observe subscriptions during reentrant updates ([02ae5dd](https://github.com/mnasyrov/nrgy/commit/02ae5dda812a7a469451fcf116e0e9a2736af94d))

## [1.0.1](https://github.com/mnasyrov/nrgy/compare/v1.0.0...v1.0.1) (2026-03-02)

**Note:** Version bump only for package @nrgyjs/core

# [1.0.0](https://github.com/mnasyrov/nrgy/compare/v1.0.0-alpha.1...v1.0.0) (2026-03-02)

**Note:** Version bump only for package @nrgyjs/core

# [1.0.0-alpha.0](https://github.com/mnasyrov/nrgy/compare/v0.0.46...v1.0.0-alpha.0) (2026-02-24)

### Features

* add `withUpdates` method to SourceAtom for defining and applying pre-configured updates ([26161a6](https://github.com/mnasyrov/nrgy/commit/26161a68fce6581d5e21f6799c1c41b7ee57e9f2))
