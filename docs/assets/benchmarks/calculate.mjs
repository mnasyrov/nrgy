// With Node.js 26, run "node calculate.mjs > results.csv" next to measurements.json.
import { readFileSync } from 'node:fs';

function median(values) {
  if (
    values.length !== 3 ||
    values.some((v) => !Number.isFinite(v) || v <= 0)
  ) {
    throw new Error('Expected three positive times per task');
  }
  return [...values].sort((a, b) => a - b)[1];
}

// A group has equal weight per task. Never average the five group scores.
function geometricMean(rows) {
  if (rows.length === 1) return rows[0].values;
  return rows[0].values.map((_, i) =>
    Math.exp(rows.reduce((s, r) => s + Math.log(r.values[i]), 0) / rows.length),
  );
}

export function summarize({ builds, cases, suites, runs, lifecycle, heatmap }) {
  const series = runs.map(({ host, mode, samplesMs, peakMiB }) => {
    if (samplesMs.length !== cases.length || peakMiB.length !== suites.length) {
      throw new Error('Incomplete suite');
    }
    const tasks = cases.map(({ suite, name }, i) => {
      const row = samplesMs[i];
      if (row.length !== builds.length) throw new Error('Incomplete row');
      return { suite, name, values: row.map(median) };
    });
    const times = ['all', ...suites].map((suite) => {
      const subset = tasks.filter((t) => suite === 'all' || suite === t.suite);
      return { suite, values: geometricMean(subset) };
    });
    if (
      peakMiB.some(
        (row) =>
          row.length !== builds.length ||
          row.some((v) => !Number.isFinite(v) || v <= 0),
      )
    ) {
      throw new Error('Invalid process RSS');
    }
    const peak = builds.map((_, i) =>
      Math.max(...peakMiB.map((row) => row[i])),
    );
    const rss = [
      { suite: 'max', values: peak },
      ...suites.map((suite, i) => ({ suite, values: peakMiB[i] })),
    ];
    return { host, mode, times, tasks, rss };
  });
  return { builds, suites, series, lifecycle, heatmap };
}

export function toCSV({ builds, series, lifecycle }) {
  const ids = builds.map((b) => b.package + '@' + b.version);
  const rows = [['host', 'mode', 'suite', 'task', 'unit', ...ids]];
  for (const { host, mode, times, tasks, rss } of series) {
    for (const row of [...times, ...tasks]) {
      rows.push([
        host,
        mode,
        row.suite,
        row.name ?? 'geomean',
        'ms',
        ...row.values,
      ]);
    }
    for (const row of rss) {
      rows.push([host, mode, row.suite, 'peakRSS', 'MiB', ...row.values]);
    }
  }
  for (const [host, measurements] of Object.entries(lifecycle)) {
    for (const [task, values] of Object.entries(measurements)) {
      const unit = /(?:first|resub|repeat|expired|cycle|build)$/.test(task)
        ? 'ns'
        : 'B';
      rows.push([
        host,
        'esm',
        'lifecycle',
        task,
        unit,
        ...values,
        ...Array(ids.length - values.length).fill(''),
      ]);
    }
  }
  return (
    rows.map((row) => row.map((v) => JSON.stringify(v)).join(',')).join('\n') +
    '\n'
  );
}

if (import.meta.main) {
  const file = new URL('measurements.json', import.meta.url);
  process.stdout.write(
    toCSV(summarize(JSON.parse(readFileSync(file, 'utf8')))),
  );
}
