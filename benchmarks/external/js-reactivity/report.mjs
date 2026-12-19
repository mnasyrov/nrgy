import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Workload counts at the pinned revision. A filtered run still needs a full
// rectangle of measurements across its selected engines and scenarios.
const counts = { kairo: 8, mol: 1, s: 17, dynamic: 5, cellx: 3 };

function describeEngines(packages, manifest) {
  const registry = Object.values(manifest.registry);
  const engines = Object.entries(packages).map(([pkg, version]) => {
    const name = registry.find(([, id]) => id === pkg)?.[0];
    assert(
      name && typeof version === 'string' && version.length,
      'Unknown package or version: ' + pkg,
    );
    if (pkg === 'nrgy-dev') {
      assert.equal(version, manifest.candidate);
      const revision =
        manifest.nrgyCommit.slice(0, 7) + (manifest.dirty ? ' + edits' : '');
      return { name, version: revision, label: 'Nrgy · ' + revision };
    }
    if (pkg === '@nrgyjs/core') {
      assert.equal(version, manifest.release);
      return { name, version, label: 'Nrgy ' + version + ' · npm' };
    }
    return { name, version, label: name + ' ' + version };
  });
  assert(
    engines.length &&
      new Set(engines.map((e) => e.name)).size === engines.length,
    'Invalid engine list',
  );
  return engines;
}

function summarize(samples, repeats) {
  assert(
    Array.isArray(samples) &&
      samples.length === repeats &&
      samples.every((x) => Number.isFinite(x) && x > 0),
    'Each sample must be a positive duration in milliseconds',
  );
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(repeats / 2);
  const ms =
    repeats % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { ms, min: sorted[0], max: sorted.at(-1), samples };
}

function prepare(snapshot, manifest) {
  const { profile, status, failures, results, repeats, suites, packages } =
    snapshot;
  assert.equal(profile, 'full', 'Smoke runs only check correctness');
  assert(
    status === 'passed' && failures.length === 0,
    'Only successful benchmarks can be compared',
  );
  assert.equal(
    manifest.bundledInputsVerified,
    true,
    'Unverified benchmark inputs',
  );
  assert(Number.isSafeInteger(repeats) && repeats > 0, 'Invalid repeat count');
  assert(
    suites.length &&
      new Set(suites).size === suites.length &&
      suites.every((s) => Object.hasOwn(counts, s)),
    'Invalid suite list',
  );
  if (snapshot.case) assert.equal(suites.length, 1);
  const engines = describeEngines(packages, manifest);
  const groups = new Map(suites.map((s) => [s, new Map()]));
  for (const { suite, test, framework, samplesMs } of results) {
    const group = groups.get(suite);
    const column = engines.findIndex((e) => e.name === framework);
    assert(
      group && column >= 0 && typeof test === 'string' && test.trim(),
      'Unexpected benchmark result',
    );
    if (!group.has(test))
      group.set(test, { suite, test, values: engines.map(() => null) });
    const { values } = group.get(test);
    assert.equal(
      values[column],
      null,
      'Duplicate result for ' + test + ' / ' + framework,
    );
    values[column] = summarize(samplesMs, repeats);
  }
  const rows = [];
  for (const [suite, tests] of groups) {
    assert.equal(
      tests.size,
      snapshot.case ? 1 : counts[suite],
      'Unexpected case count for ' + suite,
    );
    for (const row of tests.values()) {
      assert(row.values.every(Boolean), 'Missing result for ' + row.test);
      rows.push(row);
    }
  }
  return {
    engines,
    rows,
    suites,
    repeats,
    node: snapshot.node,
    cpu: snapshot.system.cpu,
    mode: snapshot.graphMode,
    stress: snapshot.stress,
    started: snapshot.startedAt,
    manifest,
  };
}

function matrixCsv({ engines, rows }) {
  const cells = [
    ['suite', 'case', ...engines.map((e) => e.label)],
    ...rows.map((r) => [
      r.suite,
      r.test,
      ...r.values.map((v) => Number(v.ms.toFixed(6))),
    ]),
  ];
  const quote = (s) => '"' + String(s).replaceAll('"', '""') + '"';
  return (
    '\uFEFF' +
    cells.map((row) => row.map(quote).join(',')).join('\r\n') +
    '\r\n'
  );
}

export function writeReport(dir) {
  const load = (file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const data = prepare(load('upstream.json'), load('manifest.json'));
  const asset = (file) => readFileSync(join(import.meta.dirname, file), 'utf8');
  // Inline all display assets. Do not allow a test label to close a script tag.
  const html = asset('template.html')
    .replace('/*STYLES*/', () => asset('style.css'))
    .replace('/*SCRIPT*/', () => asset('dashboard.js'))
    .replace('"__REPORT_DATA__"', () =>
      JSON.stringify(data).replaceAll('<', '\\u003c'),
    );
  writeFileSync(join(dir, 'matrix.csv'), matrixCsv(data));
  writeFileSync(join(dir, 'index.html'), html);
}

if (import.meta.main) {
  assert.equal(
    process.argv.length,
    3,
    'Usage: node report.mjs <report directory>',
  );
  const dir = resolve(process.argv[2]);
  writeReport(dir);
  console.log('Generated index.html and matrix.csv in', dir);
}
