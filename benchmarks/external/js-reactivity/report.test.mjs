import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeReport } from './report.mjs';
import { artifacts } from './upstream.mjs';

function fixture(t) {
  mkdirSync(artifacts, { recursive: true });
  const dir = mkdtempSync(join(artifacts, 'report-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = {
    bundledInputsVerified: true,
    nrgyCommit: '123abcd456',
    commit: 'abcdef9876',
    dirty: true,
    candidate: '2.0.0',
    release: '2.0.0',
    registry: {
      nrgy: ['Nrgy npm', '@nrgyjs/core'],
      dev: ['Nrgy local', 'nrgy-dev'],
    },
  };
  const snapshot = {
    profile: 'full',
    status: 'passed',
    failures: [],
    startedAt: '2026-01-15T11:29:00Z',
    node: 'v26',
    system: { cpu: 'CPU' },
    graphMode: 'observed',
    repeats: 4,
    suites: ['kairo'],
    case: 'diamond',
    packages: { '@nrgyjs/core': '2.0.0', 'nrgy-dev': '2.0.0' },
    results: [
      {
        framework: 'Nrgy local',
        suite: 'kairo',
        test: 'diamond',
        samplesMs: [5, 1, 2, 7],
      },
      {
        framework: 'Nrgy npm',
        suite: 'kairo',
        test: 'diamond',
        samplesMs: [3, 9, 1, 2],
      },
    ],
  };
  function run() {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'upstream.json'), JSON.stringify(snapshot));
    writeReport(dir);
  }
  const read = (file) => readFileSync(join(dir, file), 'utf8');
  return { dir, snapshot, manifest, run, read };
}

test('writes filtered medians in package order and embeds original sample order', (t) => {
  const { run, read } = fixture(t);
  run();
  assert.equal(
    read('matrix.csv'),
    '\uFEFF"suite","case","Nrgy 2.0.0 · npm","Nrgy · 123abcd + edits"\r\n"kairo","diamond","2.5","3.5"\r\n',
  );
  const html = read('index.html');
  assert(html.includes('"samples":[5,1,2,7]'));
  assert(!html.includes('__REPORT_DATA__'));
  assert.match(html, /A3 landscape/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
});

test('handles one engine, quotes, embedded tags and an odd sample count', (t) => {
  const { run, read, snapshot } = fixture(t);
  delete snapshot.packages['@nrgyjs/core'];
  snapshot.results.pop();
  snapshot.repeats = 3;
  snapshot.results[0].samplesMs.pop();
  snapshot.case = snapshot.results[0].test = 'A "case", </script><script>';
  run();
  assert(read('matrix.csv').includes('"A ""case"", </script><script>","2"'));
  assert(!read('index.html').includes('</script><script>'));
});

test('refuses smoke runs, failures and incomplete or invalid matrices', (t) => {
  for (const invalidate of [
    (s) => (s.profile = 'smoke'),
    (s) => (s.status = 'failed'),
    (s) => s.failures.push({ error: 'timeout' }),
    (_, m) => (m.bundledInputsVerified = false),
    (s) => s.results.pop(),
    (s) => s.results.push(s.results[0]),
    (s) => delete s.case,
    (s) => (s.results[0].test = 'some other case'),
    (s) => (s.results[0].samplesMs[0] = 0),
    (s) => s.results[0].samplesMs.pop(),
    (s) => (s.results[0].framework = 'other'),
  ]) {
    const { dir, manifest, snapshot, run } = fixture(t);
    invalidate(snapshot, manifest);
    assert.throws(run, assert.AssertionError);
    for (const file of ['matrix.csv', 'index.html'])
      assert(!existsSync(join(dir, file)));
  }
});
