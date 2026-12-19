import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

export const repo =
  'https://github.com/transitive-bullshit/js-reactivity-benchmark.git';
export const commit = 'b79242895c35307da995dd271d6f1b570472a826';
export const lockSha256 =
  'd5e665ab5b190528969b1cfb7e0eaf633cf70058ebe203a44a958cb5c516399a';
export const root = resolve(import.meta.dirname, '../../..');
export const artifacts = join(root, 'artifacts/js-reactivity-benchmark');

export function run(cwd, cmd, args, options = {}) {
  return execFileSync(cmd, args, { cwd, stdio: 'inherit', ...options });
}

export function read(cwd, cmd, args) {
  return run(cwd, cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

export const sha256 = (content) =>
  createHash('sha256').update(content).digest('hex');
export const hashFile = (file) => sha256(readFileSync(file));
export const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

// Keep the exact Git object reachable across GC. Never check out or modify the
// user's working tree, even when it supplies an unpublished local snapshot.
export function exportRevision(cache, work, revision, source) {
  const mirror = join(cache, 'upstream.git');
  if (!existsSync(join(mirror, 'HEAD')))
    run(cache, 'git', ['init', '--quiet', '--bare', mirror]);
  const ref = 'refs/heads/pinned';
  const git = (...args) => read(mirror, 'git', args);
  if (!git('for-each-ref', '--format=%(objectname)', ref)) {
    run(mirror, 'git', [
      'fetch',
      '--no-tags',
      '--depth=1',
      source,
      revision + ':' + ref,
    ]);
  }
  assert.equal(
    git('rev-parse', ref + '^{commit}'),
    revision,
    'Unexpected cached revision',
  );
  const archive = run(mirror, 'git', ['archive', '--format=tar', revision], {
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 32 * 1024 * 1024,
  });
  run(work, 'tar', ['-xf', '-'], {
    input: archive,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}

function install(cache, work) {
  assert.equal(
    hashFile(join(work, 'pnpm-lock.yaml')),
    lockSha256,
    'Unexpected benchmark lockfile',
  );
  const manager = json(join(work, 'package.json')).packageManager;
  const stamp = join(cache, '.installed');
  const key = [
    manager,
    lockSha256,
    process.platform,
    process.arch,
    process.versions.modules,
  ].join('/');
  const bin = join(cache, 'node_modules/.bin');
  if (
    existsSync(stamp) &&
    readFileSync(stamp, 'utf8') === key &&
    ['vite', 'vitest', 'tsc'].every((tool) => existsSync(join(bin, tool)))
  )
    return bin;

  for (const name of [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ]) {
    copyFileSync(join(work, name), join(cache, name));
  }
  const version = read(cache, 'pnpm', ['--version']);
  assert.equal(
    'pnpm@' + version,
    manager,
    'Install ' + manager + ' or enable packageManager version selection',
  );
  run(cache, 'pnpm', ['install', '--frozen-lockfile', '--ignore-scripts']);
  writeFileSync(stamp, key);
  return bin;
}

export function patchSource(work) {
  cpSync(join(import.meta.dirname, 'adapter'), join(work, 'src'), {
    recursive: true,
  });
  function patch(file, marker, replacement) {
    const path = join(work, 'src', file);
    const text = readFileSync(path, 'utf8');
    assert.equal(
      text.split(marker).length,
      2,
      'Unexpected registration code in ' + file,
    );
    writeFileSync(path, text.replace(marker, replacement));
  }
  patch(
    'config.ts',
    'export const frameworkInfo: FrameworkInfo[] = [',
    'import {release, dev} from "./nrgy";\n$&\n  { framework: release, testPullCounts: true },\n  { framework: dev, testPullCounts: true },',
  );
  patch(
    'registry.ts',
    'export const registry = {',
    '$&\n  nrgy: ["Nrgy npm", "@nrgyjs/core"],\n  dev: ["Nrgy local", "nrgy-dev"],',
  );
  // The package name in the candidate tarball remains @nrgyjs/core.
  patch(
    'index.ts',
    'pkg.name === name',
    'pkg.name === (name === "nrgy-dev" ? "@nrgyjs/core" : name)',
  );
}

// Only dependencies and the pinned Git objects persist. Every invocation gets
// fresh sources, two private package directories and a fresh Vite output.
export function withWorkspace(callback) {
  const cache = join(artifacts, 'cache', commit);
  mkdirSync(cache, { recursive: true });
  const lock = join(cache, '.running');
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST')
      throw Error('Benchmark locked. Check the PID in ' + lock);
    throw error;
  }
  let work;
  try {
    work = mkdtempSync(join(cache, 'run-'));
    const source = process.env.JSRB_REPO
      ? resolve(process.env.JSRB_REPO)
      : repo;
    exportRevision(cache, work, commit, source);
    const bin = install(cache, work);
    patchSource(work);
    return callback(work, bin);
  } finally {
    unlinkSync(lock);
    if (work) rmSync(work, { recursive: true, force: true });
  }
}
