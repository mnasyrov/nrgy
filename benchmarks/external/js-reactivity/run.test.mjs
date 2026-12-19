import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { benchmarkArgs, getBaseline, options, verifyInputs } from './run.mjs';
import { artifacts, exportRevision, read, sha256 } from './upstream.mjs';

test('defaults to the Nrgy pair and lets upstream select its standard engines', () => {
  assert.deepEqual(benchmarkArgs(options([])), ['--framework', 'nrgy,dev']);
  assert.deepEqual(benchmarkArgs(options(['--all', '--smoke'])), ['--smoke']);
  const args = [
    '--framework',
    'dev,preact',
    '--suite',
    'dynamic',
    '--case',
    'dynamic component',
    '--repeats',
    '5',
    '--timeout',
    '90000',
    '--unobserved',
  ];
  assert.deepEqual(options(benchmarkArgs(options(args))), options(args));
  for (const invalid of [
    ['--framework', 'dev', '--all'],
    ['--framework='],
    ['--case', 'diamond'],
    ['--suite', 's,kairo', '--case', 'diamond'],
    ['--timeout', '0'],
    ['--repeats', '-1'],
    ['--output', 'where'],
  ]) {
    assert.throws(() => options(invalid));
  }
});

test('rejects a local build presented as the npm release with the same version', (t) => {
  mkdirSync(artifacts, { recursive: true });
  const dir = mkdtempSync(join(artifacts, 'baseline-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'dist'));
  const pkg = { name: '@nrgyjs/core', version: '2.0.0' };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(dir, 'dist/index.js'), 'export const local = true;');
  assert.throws(() => getBaseline(dir), /does not match the published ESM/);
});

test('requires one exact ESM input for each Nrgy package, even for equal version numbers', () => {
  const source = (name) => '../../node_modules/' + name + '/dist/index.js';
  const release = {
    sources: [source('@nrgyjs/core')],
    sourcesContent: ['release'],
  };
  const dev = { sources: [source('nrgy-dev')], sourcesContent: ['candidate'] };
  const hashes = {
    '@nrgyjs/core': sha256('release'),
    'nrgy-dev': sha256('candidate'),
  };
  verifyInputs([release, dev], hashes);
  assert.throws(() => verifyInputs([release], hashes), /Expected one/);
  assert.throws(
    () => verifyInputs([release, dev, dev], hashes),
    /Expected one/,
  );
  assert.throws(
    () =>
      verifyInputs([release, { ...dev, sourcesContent: ['release'] }], hashes),
    /Unexpected bundled/,
  );
});

test('exports only the pinned revision and can restore from cache without the source clone', (t) => {
  mkdirSync(artifacts, { recursive: true });
  const cache = mkdtempSync(join(artifacts, 'test-'));
  t.after(() => rmSync(cache, { force: true, recursive: true }));
  const source = join(cache, 'local repo');
  const work = join(cache, 'work');
  mkdirSync(source);
  mkdirSync(work);
  const git = (...args) => read(source, 'git', args);
  git('init', '-q');
  const file = join(source, 'config.txt');
  const exported = join(work, 'config.txt');
  writeFileSync(file, 'pinned');
  git('add', 'config.txt');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'fixture',
  );
  const revision = git('rev-parse', 'HEAD');
  writeFileSync(file, 'unsaved');
  exportRevision(cache, work, revision, source);
  assert.equal(readFileSync(file, 'utf8'), 'unsaved');
  assert.equal(readFileSync(exported, 'utf8'), 'pinned');
  writeFileSync(exported, 'patched');
  exportRevision(cache, work, revision, join(cache, 'not available'));
  assert.equal(readFileSync(exported, 'utf8'), 'pinned');
  assert.throws(
    () => exportRevision(cache, work, 'f'.repeat(40), source),
    /Unexpected cached revision/,
  );
});
