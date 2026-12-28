# `runAsUntracked.ts`

## Purpose

Use `runAsUntracked()` to read a value without adding it to the current
observer's dependencies.

## Overview

Inside `compute()`, use this helper when a value should be sampled only
when another dependency triggers a new evaluation. Writes to live atoms
still throw `AtomUpdateError`, even inside nested `runAsUntracked()` calls.
Outside a computation, writes are allowed.

## Conceptual Architecture

The runtime suspends tracking for the current observer during the synchronous
call. A nested computation still tracks its own dependencies. The runtime
restores the previous observer even if the callback throws.

## Public API Description

### `runAsUntracked<T>(action: () => T): T`

Calls `action` once and returns its result. Exceptions propagate to the caller.

## Usage Examples

Changing the locale alone leaves the current request unchanged. The next
request reads the latest locale.

```ts
import { atom, compute, runAsUntracked } from '@nrgyjs/core';

const requestId = atom(1);
const locale = atom('ru');
const request = compute(() => ({
  id: requestId(),
  locale: runAsUntracked(locale),
}));

request(); // { id: 1, locale: 'ru' }
locale.set('en');
request(); // { id: 1, locale: 'ru' }
requestId.set(2);
request(); // { id: 2, locale: 'en' }
```
