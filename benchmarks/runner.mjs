import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

function baselineRoot() {
  const require = createRequire(import.meta.url);
  try {
    return dirname(require.resolve('nrgy-baseline/package.json'));
  } catch (cause) {
    throw new Error(
      'Install the baseline with npm ci --prefix benchmarks or pass --baseline <path>.',
      { cause },
    );
  }
}

function entry(path, cjs) {
  const target = resolve(path);
  if (!statSync(target).isDirectory()) return target;
  const file = cjs ? 'index.cjs' : 'index.js';
  const dist = join(target, 'dist', file);
  return existsSync(dist) ? dist : join(target, file);
}

export async function setup(allowFull = false) {
  const { values } = parseArgs({
    options: {
      baseline: { type: 'string' },
      candidate: { type: 'string' },
      cjs: { type: 'boolean' },
      json: { type: 'boolean' },
      ...(allowFull && { full: { type: 'boolean' } }),
    },
  });
  const paths = {
    baseline: values.baseline ?? baselineRoot(),
    candidate:
      values.candidate ??
      fileURLToPath(new URL('../packages/core/dist/', import.meta.url)),
  };
  const metadata = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    builds: {},
  };
  const builds = {};
  for (const [name, input] of Object.entries(paths)) {
    const path = entry(input, values.cjs);
    assert(
      path.endsWith('.cjs') === !!values.cjs,
      'Compare matching formats. Use --cjs for .cjs files.',
    );
    const sha256 = createHash('sha256')
      .update(readFileSync(path))
      .digest('hex');
    const module = await import(pathToFileURL(path).href);
    builds[name] = module.atom ? module : module.default;
    metadata.builds[name] = { path, sha256 };
  }

  function report(details, rows) {
    if (values.json) {
      console.log(JSON.stringify({ ...metadata, ...details }, null, 2));
    } else {
      console.log(metadata.node, metadata.platform, metadata.arch);
      for (const [name, build] of Object.entries(metadata.builds)) {
        console.log(name, build.path, build.sha256);
      }
      console.table(rows);
    }
  }
  return { builds, report, full: values.full, json: values.json };
}

export function* pairs(warmups, rounds) {
  for (let i = -warmups; i < rounds; i++) {
    const order = i % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
    for (const name of order)
      yield { name, first: i === -warmups, timed: i >= 0 };
  }
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}
