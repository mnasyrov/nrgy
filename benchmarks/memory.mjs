import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { median, pairs, setup } from './runner.mjs';

assert(global.gc, 'Run with node --expose-gc benchmarks/memory.mjs');
const { builds, report, json } = await setup();
const count = 10_000;
const warmups = 2;
const rounds = 6;

async function heapUsed() {
  for (let i = 0; i < 3; i++) {
    await tick();
    global.gc();
  }
  return process.memoryUsage().heapUsed;
}

// Support the 2.0.0 FastArray and the indexed list used by the candidate.
function inspect(atom) {
  const node = atom[Symbol.for('ngry.atom-1.0')];
  assert(node && 'observerRefs' in node, 'Unknown atom layout');
  const list = node.observerRefs;
  const items = list?.items ?? list ?? [];
  const size = list?.size ?? items.length;
  assert(
    Array.isArray(items) &&
      Number.isInteger(size) &&
      size >= 0 &&
      size <= items.length,
  );
  const live = items.slice(0, size).filter((ref) => ref?.node).length;
  const tail = items.slice(size).filter((ref) => ref?.node).length;
  if (list?.live !== undefined) assert.equal(live, list.live);
  return { size, length: items.length, live, tail };
}

function checkReleased(graph) {
  for (const [key, list] of Object.entries(graph)) {
    assert.equal(list.length, 0, 'Observer slots retained on ' + key);
  }
}

async function measure(api, mode, shape, candidate) {
  const source = api.atom(0);
  const shared = api.compute(() => source() % 2);
  const observe = mode === 'sync' ? api.syncEffect : api.effect;
  let calls = 0;
  function subscribe(listener) {
    const query = shape === 'inline' ? api.compute(() => source() % 2) : shared;
    const sub = observe(query, listener);
    return () => sub.destroy();
  }
  const before = await heapUsed();
  const handles = Array.from({ length: count }, () => subscribe(() => calls++));
  if (mode === 'deferred') api.runEffects();
  assert.equal(calls, count);
  const activeBytes = (await heapUsed()) - before;
  assert.equal(inspect(source).live, shape === 'inline' ? count : 1);
  assert.equal(inspect(shared).live, shape === 'inline' ? 0 : count);

  const start = performance.now();
  for (const destroy of handles) destroy();
  const destroyMs = performance.now() - start;
  handles.length = 0;
  const released = { source: inspect(source), shared: inspect(shared) };
  const releasedBytes = (await heapUsed()) - before;
  // Flushing only after 1 → 2 would restore the original parity and
  // could hide an effect still subscribed to this source.
  source.set(1);
  api.runEffects();
  assert.equal(calls, count, 'Notification on the first write after destroy');
  source.set(2);
  api.runEffects();
  const updatedBytes = (await heapUsed()) - before;
  // Both roots must remain reachable during the final collection.
  const updated = { source: inspect(source), shared: inspect(shared) };
  assert.equal(calls, count, 'Notification after destroy');
  if (candidate) {
    checkReleased(released);
    checkReleased(updated);
  }
  return {
    activeBytes,
    releasedBytes,
    updatedBytes,
    destroyMs,
    released,
    updated,
  };
}

// Keep WeakRef allocations and dereferences out of all timed and heap samples.
async function probe(api, shape) {
  const source = api.atom(0);
  const shared = api.compute(() => source() % 2);
  const refs = [];
  let calls = 0;
  function subscribe(listener) {
    const sub = api.syncEffect(
      shape === 'inline' ? api.compute(() => source() % 2) : shared,
      listener,
    );
    return () => sub.destroy();
  }
  function step() {
    const callback = () => calls++;
    refs.push(new WeakRef(callback));
    subscribe(callback)();
  }
  for (let i = 0; i < count; i++) step();
  const alive = () => refs.filter((ref) => ref.deref() !== undefined).length;
  await heapUsed();
  const released = alive();
  source.set(1);
  source.set(2);
  await heapUsed();
  const updated = alive();
  assert.equal(source(), 2);
  assert.equal(shared(), 0);
  assert.equal(calls, count);
  return { released, updated };
}

const results = [];
const rows = [];
for (const mode of ['sync', 'deferred']) {
  for (const shape of ['inline', 'shared']) {
    const samples = { baseline: [], candidate: [] };
    for (const { name, timed } of pairs(warmups, rounds)) {
      const sample = await measure(
        builds[name],
        mode,
        shape,
        name === 'candidate',
      );
      if (timed) samples[name].push(sample);
    }
    for (const [name, series] of Object.entries(samples)) {
      const { released, updated } = series[0];
      for (const sample of series) {
        assert.deepEqual(sample.released, released);
        assert.deepEqual(sample.updated, updated);
      }
      const metrics = series.map(({ released, updated, ...values }) => values);
      const medians = Object.fromEntries(
        Object.keys(metrics[0]).map((key) => [
          key,
          median(metrics.map((row) => row[key])),
        ]),
      );
      results.push({
        mode,
        shape,
        name,
        medians,
        released,
        updated,
        samples: metrics,
      });
      rows.push({
        mode,
        shape,
        name,
        ...medians,
        destroyMs: medians.destroyMs.toFixed(3),
        sourceLive: released.source.live,
        sharedSlots: released.shared.length,
        sourceTail: updated.source.tail,
      });
    }
  }
}

const weakRefs = [];
for (const shape of ['inline', 'shared']) {
  for (const [name, api] of Object.entries(builds)) {
    weakRefs.push({ shape, name, ...(await probe(api, shape)) });
  }
}
report({ count, warmups, rounds, results, weakRefs }, rows);
if (!json) {
  console.log('Reachable callbacks via WeakRef (sync, diagnostic only)');
  console.table(weakRefs);
}
