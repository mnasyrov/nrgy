import { afterEach, expect, test } from 'vitest';
import { dev, release } from './nrgy';
import { dispose } from './util/cleanup';

afterEach(dispose);
for (const api of [dev, release]) {
  test(api.name + ' | delivers inside withBuild and stops on cleanup', () => {
    const src = api.signal(0);
    const got: number[] = [];
    api.withBuild(() => {
      api.effect(() => {
        got.push(src.read());
      });
      api.withBatch(() => {
        src.write(1);
        src.write(2);
      });
      expect(got).toEqual([0, 2]);
    });
    dispose();
    src.write(3);
    expect(got).toEqual([0, 2]);
  });
  test(api.name + ' | exposes computation errors', () => {
    const source = api.signal(false);
    api.effect(() => {
      if (source.read()) throw new Error('probe');
    });
    expect(() => api.withBatch(() => source.write(true))).toThrow('probe');
  });
}
