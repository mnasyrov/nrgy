import { describe, expect, it } from 'vitest';
import { summarize, toCSV } from '../../docs/assets/benchmarks/calculate.mjs';
import measurements from '../../docs/assets/benchmarks/measurements.json';

describe('published benchmark data', () => {
  const report = summarize(measurements);

  it('includes the two releases and all sixteen peers in every run', () => {
    expect(report.builds).toHaveLength(18);
    expect(
      report.builds
        .filter((b) => b.package === '@nrgyjs/core')
        .map((b) => b.version),
    ).toEqual(['2.1.0', '2.0.0']);
    expect(report.builds.filter((b) => !b.explicit)).toHaveLength(10);
    expect(report.series).toHaveLength(4);
    for (const { tasks, times, rss } of report.series) {
      expect(tasks).toHaveLength(34);
      expect(times).toHaveLength(6);
      expect(rss).toHaveLength(6);
      for (const row of [...tasks, ...times, ...rss]) {
        expect(row.values).toHaveLength(18);
      }
    }
  });

  it.each([
    ['mac', 'stock', 25.314065, 28.565849, 209.609375, 223.8125],
    ['mac', 'explicit', 24.196264, 26.272716, 208.4375, 226.078125],
    ['fedora', 'stock', 52.536699, 52.666578, 204.7734375, 262.40625],
    ['fedora', 'explicit', 48.844337, 51.207411, 205.453125, 277.6484375],
  ])('matches the reference mean and peak on %s in %s', (host, mode, next, previous, rssNext, rssPrevious) => {
    const run = report.series.find((r) => r.host === host && r.mode === mode);
    expect(run.times[0].values[0]).toBeCloseTo(next, 6);
    expect(run.times[0].values[1]).toBeCloseTo(previous, 6);
    expect(run.rss[0].values.slice(0, 2)).toEqual([rssNext, rssPrevious]);
  });

  it('exports one column per build, leaving unrelated lifecycle cells empty', () => {
    const rows = toCSV(report).trim().split('\n');
    expect(rows).toHaveLength(1 + 4 * (34 + 6 + 6) + 2 * 18);
    expect(rows[0]).toContain('"@nrgyjs/core@2.1.0","@nrgyjs/core@2.0.0"');
    const pending = rows.find((row) => row.includes('"pending"'));
    expect(pending).toMatch(/"B",0,8388608(,""){16}$/);
  });
});
