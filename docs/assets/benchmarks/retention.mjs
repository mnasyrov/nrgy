// Install one version of @nrgyjs/core. Run each case in a fresh Node process.
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { batch, compute, createScope, syncEffect } from '@nrgyjs/core';

const mode = process.argv[2];
assert(
  ['read', 'pending', 'cancel'].includes(mode),
  'Use read, pending or cancel',
);
assert(global.gc, 'Run Node.js with --expose-gc');

async function mark() {
  for (let i = 0; i < 5; i++) {
    await tick();
    global.gc();
  }
  return process.memoryUsage().arrayBuffers;
}

const graphs = Array(128).fill(null);
const before = await mark();
for (let i = 0; i < graphs.length; i++) {
  const scope = createScope();
  const source = scope.atom(1);
  const read = compute(() => {
    const bytes = new Uint8Array(65536);
    bytes[0] = source();
    return bytes;
  });
  const sub = mode === 'cancel' ? syncEffect(read, () => {}) : undefined;
  assert.equal(read()[0], 1);
  graphs[i] = { scope, source, read, sub };
}
const live = await mark();
for (const { source, scope, sub } of graphs) {
  if (sub) {
    batch(() => {
      source.set(2);
      source.destroy();
      sub.destroy();
    });
  } else {
    if (mode === 'pending') source.set(2);
    scope.destroy();
  }
}
const retained = await mark();
// Keep every reader reachable until after the measurement.
for (const { read } of graphs) assert.equal(read()[0], mode === 'read' ? 1 : 2);
console.log({
  mode,
  liveBytes: live - before,
  retainedBytes: retained - before,
});
