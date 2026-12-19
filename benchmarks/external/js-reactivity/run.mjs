import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { writeReport } from './report.mjs';
import {
  artifacts,
  commit,
  hashFile,
  json,
  lockSha256,
  read,
  repo,
  root,
  run,
  sha256,
  withWorkspace,
} from './upstream.mjs';

const help = `npm run benchmark:external -- [options]
  --all | --framework nrgy,dev,alien,preact,vue    Default: nrgy,dev
  --suite kairo,mol,s,dynamic,cellx                Default: all five
  --case diamond                                  Requires a single suite
  --repeats 3        --timeout 120000              Milliseconds per worker
  --smoke            --unobserved     --stress
Set JSRB_REPO to use a local Git repository for the first run.
Pinned upstream: ${commit}`;

export function options(args) {
  const { values } = parseArgs({
    args,
    options: {
      framework: { type: 'string' },
      suite: { type: 'string' },
      case: { type: 'string' },
      repeats: { type: 'string' },
      timeout: { type: 'string' },
      all: { type: 'boolean' },
      smoke: { type: 'boolean' },
      stress: { type: 'boolean' },
      unobserved: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  assert(!(values.all && values.framework), 'Choose --all or --framework');
  for (const name of ['suite', 'framework', 'case']) {
    if (values[name] !== undefined)
      assert(values[name].trim(), 'Empty --' + name);
  }
  if (values.case)
    assert(
      values.suite && !values.suite.includes(','),
      '--case requires exactly one --suite',
    );
  for (const name of ['timeout', 'repeats']) {
    if (values[name] !== undefined)
      assert(
        Number.isSafeInteger(Number(values[name])) && Number(values[name]) > 0,
        'Expected positive --' + name,
      );
  }
  return values;
}

export function benchmarkArgs(opt) {
  const args = [];
  if (!opt.all) args.push('--framework', opt.framework ?? 'nrgy,dev');
  for (const name of ['suite', 'case', 'timeout', 'repeats']) {
    if (opt[name]) args.push('--' + name, opt[name]);
  }
  for (const name of ['smoke', 'stress', 'unobserved']) {
    if (opt[name]) args.push('--' + name);
  }
  return args;
}

// SHA-256 of package/dist/index.js from the npm tarball whose SHA-512
// matches benchmarks/package-lock.json. Local builds can share its version.
const releaseSha256 =
  'bfa6a3cc066e3c088a8db5231c937a2ba5aba8d09a3d5c7eb1b787598b503d0a';

export function getBaseline(dir) {
  const setup = 'Install the release with npm ci --prefix benchmarks';
  assert(existsSync(join(dir, 'dist/index.js')), setup);
  const { name, version } = json(join(dir, 'package.json'));
  assert.equal(name, '@nrgyjs/core', setup);
  const expected = json(join(root, 'benchmarks/package-lock.json')).packages[
    'node_modules/nrgy-baseline'
  ];
  assert.equal(version, expected.version, setup);
  assert.equal(
    hashFile(join(dir, 'dist/index.js')),
    releaseSha256,
    'Installed nrgy-baseline does not match the published ESM. ' + setup,
  );
  return { dir, version };
}

function packageCore(work, out, base) {
  run(root, 'npm', ['run', 'benchmark:build']);
  const [pkg] = JSON.parse(
    read(root, 'npm', [
      'pack',
      '--workspace',
      '@nrgyjs/core',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      out,
    ]),
  );
  assert.equal(pkg.name, '@nrgyjs/core');
  const archive = join(out, pkg.filename);
  const release = join(work, 'node_modules/@nrgyjs/core');
  const local = join(work, 'node_modules/nrgy-dev');
  mkdirSync(local, { recursive: true });
  mkdirSync(release, { recursive: true });
  run(work, 'tar', [
    '-xzf',
    archive,
    '-C',
    local,
    '--strip-components=1',
    'package/package.json',
    'package/dist/index.js',
    'package/dist/index.cjs',
    'package/dist/index.d.ts',
    'package/dist/index.d.cts',
  ]);
  for (const p of ['package.json', 'dist'])
    cpSync(join(base.dir, p), join(release, p), { recursive: true });
  const hashes = {
    '@nrgyjs/core': releaseSha256,
    'nrgy-dev': hashFile(join(local, 'dist/index.js')),
  };
  assert.equal(
    hashes['nrgy-dev'],
    hashFile(join(root, 'packages/core/dist/index.js')),
  );
  return {
    hashes,
    release: base.version,
    candidate: pkg.version,
    tarSha256: hashFile(archive),
  };
}

// A version string alone cannot distinguish a development build from its release.
export function verifyInputs(maps, hashes) {
  for (const [name, expected] of Object.entries(hashes)) {
    const hits = maps.flatMap((map) =>
      map.sources.flatMap((path, i) =>
        path.endsWith('/node_modules/' + name + '/dist/index.js')
          ? [map.sourcesContent[i]]
          : [],
      ),
    );
    assert.equal(hits.length, 1, 'Expected one bundled ESM input for ' + name);
    assert.equal(
      sha256(hits[0]),
      expected,
      'Unexpected bundled input for ' + name,
    );
  }
}

function build(work, bin, hashes) {
  run(work, join(bin, 'tsc'), ['--noEmit']);
  run(work, join(bin, 'vitest'), ['run']);
  run(work, join(bin, 'vite'), ['build']);
  const assets = join(work, 'dist/assets');
  const files = readdirSync(assets);
  verifyInputs(
    files
      .filter((p) => p.endsWith('.js.map'))
      .map((p) => json(join(assets, p))),
    hashes,
  );
  return Object.fromEntries(
    files
      .filter((p) => p.endsWith('.js'))
      .map((p) => [p, hashFile(join(assets, p))]),
  );
}

function benchmark(opt) {
  const base = getBaseline(join(root, 'benchmarks/node_modules/nrgy-baseline'));
  withWorkspace((work, bin) => {
    const reports = join(artifacts, 'reports');
    mkdirSync(reports, { recursive: true });
    const id = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    const out = mkdtempSync(join(reports, id + '-'));
    console.log('Report directory:', out);
    const inputs = packageCore(work, out, base);
    const workers = build(work, bin, inputs.hashes);
    const args = benchmarkArgs(opt);
    const meta = {
      repo,
      commit,
      lockSha256,
      pnpm: json(join(work, 'package.json')).packageManager.split('@')[1],
      nrgyCommit: read(root, 'git', ['rev-parse', 'HEAD']),
      dirty: !!read(root, 'git', [
        'status',
        '--porcelain',
        '--',
        'packages/core',
        'tsdown.config.ts',
        'package-lock.json',
        'package.json',
        'benchmarks/external',
        'benchmarks/package-lock.json',
      ]),
      ...inputs,
      workers,
      bundledInputsVerified: true,
      adapterSha256: hashFile(join(work, 'src/nrgy.ts')),
      runnerSha256: hashFile(import.meta.filename),
      registry: JSON.parse(
        read(work, process.execPath, [
          '--input-type=module',
          '-e',
          'import {registry} from "./src/registry.ts"; console.log(JSON.stringify(registry))',
        ]),
      ),
      args,
    };
    writeFileSync(
      join(out, 'manifest.json'),
      JSON.stringify(meta, null, 2) + '\n',
    );
    // Upstream writes raw JSON, CSV and Markdown, including worker failures.
    run(
      work,
      process.execPath,
      [
        '--expose-gc',
        'dist/index.js',
        '--output',
        join(out, 'upstream'),
        ...args,
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    if (!opt.smoke) writeReport(out);
    console.log(
      opt.smoke ? 'Smoke passed:' : 'Open:',
      join(out, opt.smoke ? 'upstream.json' : 'index.html'),
    );
  });
}

if (import.meta.main) {
  const opt = options(process.argv.slice(2));
  if (opt.help) console.log(help);
  else benchmark(opt);
}
