import { describe, expect, it } from 'vitest';
import { batch } from '../utils/batch';
import { runEffects } from '../utils/runEffects';
import { atom, effect } from './reactivity';

describe.each([true, false])('direct subscriptions (sync = %s)', (sync) => {
  it('preserves an earlier initial delivery only for the pending write', () => {
    const input = atom(0);
    const log: string[] = [];
    const first = effect(input, (v) => log.push(`x${v}`), { sync });
    runEffects();
    log.length = 0;

    const second = batch(() => {
      const handle = effect(input, (v) => log.push(`y${v}`), { sync });
      input.set(1);
      expect(log).toEqual([]);
      return handle;
    });
    runEffects();
    expect(log).toEqual(['y1', 'x1']);

    log.length = 0;
    input.set(2);
    runEffects();
    expect(log).toEqual(['x2', 'y2']);
    first.destroy();
    second.destroy();
  });

  it('keeps subscription order on the write after a nested update', () => {
    const input = atom(0);
    const log: string[] = [];
    const first = effect(
      input,
      (v) => {
        log.push(`x${v}`);
        if (v === 1) input.set(2);
        if (v === 3) second.destroy();
      },
      { sync },
    );
    const second = effect(input, (v) => log.push(`y${v}`), { sync });
    runEffects();
    log.length = 0;

    batch(() => input.set(1));
    runEffects();
    expect(log).toEqual(['x1', 'y2', 'x2']);

    log.length = 0;
    batch(() => input.set(3));
    runEffects();
    expect(log).toEqual(['x3']);
    first.destroy();
  });
});
