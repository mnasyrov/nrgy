import assert from 'node:assert/strict';
import { median, pairs, setup } from './runner.mjs';

const { builds, report, full } = await setup(true);
const seed = 42;
const warmups = 8;
const rounds = 16;

const quick = [
  { name: 'diamond' },
  { name: 'dag-pull', width: 16, layers: 4, stride: 4, pull: true },
  { name: 'dag-push', width: 16, layers: 4, stride: 4 },
  { name: 'fan-out' },
];
const extended = [
  { name: 'deep', steps: 512 },
  { name: 'wide', steps: 128 },
  { name: 'fan-in', width: 256, steps: 512 },
  { name: 'repeated-reads' },
  { name: 'stable-output' },
  {
    name: 'branched-pull',
    width: 33,
    layers: 6,
    stride: 4,
    steps: 128,
    pull: true,
  },
  { name: 'branched-push', width: 33, layers: 6, stride: 4, steps: 128 },
  { name: 'large-push', width: 256, layers: 8, stride: 1, steps: 256 },
  {
    name: 'sparse-pull',
    width: 256,
    layers: 8,
    stride: 16,
    pull: true,
    period: 32,
  },
];

function writesFor({ steps = 2048, width = 1, period = 1 }) {
  let state = seed;
  const current = Array.from({ length: width }, (_, i) => i);
  return Array.from({ length: steps }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const target = Math.floor((state / 2 ** 32) * width);
    if (i % period === 0) current[target] = i + Math.max(width, 16);
    return [target, current[target]];
  });
}

function graph({ name, layers, stride }, inputs, derive) {
  const root = inputs[0];
  switch (name) {
    case 'diamond': {
      const left = derive(() => root() * 2);
      const right = derive(() => root() + 1);
      return [derive(() => left() + right())];
    }
    case 'fan-out':
      return Array(64).fill(derive(() => root() + 1));
    case 'wide':
      return Array.from({ length: 512 }, (_, i) => derive(() => root() + i));
    case 'fan-in':
      return [derive(() => inputs.reduce((sum, read) => sum + read(), 0))];
    case 'branched-pull':
    case 'branched-push': {
      // Switch between five and six distinct inputs from the previous layer.
      assert(inputs.length >= 6);
      let state = seed;
      let row = inputs;
      for (let depth = 0; depth < layers; depth++) {
        const prev = row;
        row = prev.map((_, i) => {
          const links = new Set();
          while (links.size < 6) {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            links.add(prev[state % prev.length]);
          }
          const sources = [...links];
          return derive(() => {
            const first = sources[0]();
            const skip = i % 4 && first % 2 ? 1 + (first % 5) : -1;
            let value = first;
            for (let j = 1; j < sources.length; j++) {
              if (j !== skip) value += (j + 1) * sources[j]();
            }
            return value % 65521;
          });
        });
      }
      return row.filter((_, i) => i % stride === 0);
    }
    case 'deep': {
      let last = root;
      for (let depth = 0; depth < 256; depth++) {
        const parent = last;
        last = derive(() => parent() + 1);
      }
      return [last];
    }
    case 'repeated-reads':
      return [
        derive(() => {
          let sum = 0;
          for (let i = 0; i < 32; i++) sum += root();
          return sum;
        }),
      ];
    case 'stable-output': {
      const stable = derive(() => root() > 0);
      return [derive(() => (stable() ? 1 : 0))];
    }
    default: {
      assert(layers > 0 && stride > 0, 'Unknown scenario ' + name);
      let row = inputs;
      for (let depth = 0; depth < layers; depth++) {
        const prev = row;
        row = prev.map((read, i) =>
          derive(() => {
            const value = read();
            return value + prev[(i + 1 + (value & 1)) % prev.length]();
          }),
        );
      }
      return row.filter((_, i) => i % stride === 0);
    }
  }
}

// Independent oracle: always recompute every node in construction order.
function reference(scenario, writes) {
  const values = Array.from({ length: scenario.width ?? 1 }, (_, i) => i);
  const inputs = values.map((_, i) => () => values[i]);
  const recalculate = [];
  const leaves = graph(scenario, inputs, (fn) => {
    let value = fn();
    recalculate.push(() => {
      value = fn();
    });
    return () => value;
  });
  const initial = leaves.map((read) => read());
  let last = initial;
  let callbacks = 0;
  let checksum = 0;
  const history = writes.map(([index, value]) => {
    values[index] = value;
    for (const update of recalculate) update();
    const next = leaves.map((read) => read());
    for (let i = 0; i < next.length; i++) {
      if (scenario.pull || last[i] !== next[i]) {
        checksum += next[i];
        if (!scenario.pull) callbacks++;
      }
    }
    last = next;
    return next;
  });
  return { initial, history, callbacks, checksum };
}

function run(api, scenario, writes, expected, validate) {
  const inputs = Array.from({ length: scenario.width ?? 1 }, (_, i) =>
    api.atom(i),
  );
  let computes = 0;
  let callbacks = 0;
  let checksum = 0;
  const leaves = graph(scenario, inputs, (fn) =>
    api.compute(() => {
      computes++;
      return fn();
    }),
  );
  const latest = leaves.map((read) => read());
  const effects = scenario.pull
    ? []
    : leaves.map((leaf, i) =>
        api.syncEffect(leaf, (value) => {
          callbacks++;
          latest[i] = value;
          checksum += value;
        }),
      );
  try {
    assert.equal(callbacks, effects.length, scenario.name);
    assert.deepEqual(latest, expected.initial, scenario.name);
    computes = callbacks = checksum = 0;
    let step = 0;
    const start = performance.now();
    for (const [index, value] of writes) {
      inputs[index].set(value);
      if (scenario.pull) {
        for (let i = 0; i < leaves.length; i++) {
          latest[i] = leaves[i]();
          checksum += latest[i];
        }
      }
      if (validate)
        assert.deepEqual(latest, expected.history[step++], scenario.name);
    }
    const ms = performance.now() - start;
    assert.equal(callbacks, expected.callbacks, scenario.name);
    assert.equal(checksum, expected.checksum, scenario.name);
    return { ms, computes };
  } finally {
    for (const effect of effects) effect.destroy();
  }
}

function compare(scenario) {
  const writes = writesFor(scenario);
  const expected = reference(scenario, writes);
  const samplesMs = { baseline: [], candidate: [] };
  const computes = {};
  for (const { name, first, timed } of pairs(warmups, rounds)) {
    const sample = run(builds[name], scenario, writes, expected, first);
    computes[name] ??= sample.computes;
    assert.equal(sample.computes, computes[name], scenario.name);
    if (timed) samplesMs[name].push(sample.ms);
  }
  const baselineMs = median(samplesMs.baseline);
  const candidateMs = median(samplesMs.candidate);
  return {
    scenario: scenario.name,
    steps: writes.length,
    checksum: expected.checksum,
    callbacks: expected.callbacks,
    baselineComputes: computes.baseline,
    candidateComputes: computes.candidate,
    baselineMs,
    candidateMs,
    ratio: candidateMs / baselineMs,
    samplesMs,
  };
}

const results = (full ? [...quick, ...extended] : quick).map(compare);
report(
  { seed, warmups, rounds, results },
  results.map(
    ({ samplesMs, checksum, baselineMs, candidateMs, ratio, ...rest }) => ({
      ...rest,
      baselineMs: baselineMs.toFixed(3),
      candidateMs: candidateMs.toFixed(3),
      ratio: ratio.toFixed(2),
    }),
  ),
);
