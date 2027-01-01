import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const docs = fileURLToPath(new URL('../../../../../docs/', import.meta.url));

export default {
  watch: [resolve(docs, 'quick-start*.md')],
  load() {
    const counter = (locale) =>
      readFileSync(resolve(docs, 'quick-start' + locale + '.md'), 'utf8').match(
        /```js \[counter\.mjs\]\r?\n([\s\S]*?)\r?\n```/,
      )?.[1];

    const example = counter('');
    if (!example || example !== counter('.ru'))
      throw new Error('Quick Start samples must match');
    return {
      counter: example,
      batch: [
        "import { atom, batch, compute, syncEffect } from '@nrgyjs/core';",
        '',
        'const price = atom(10);',
        'const count = atom(2);',
        'const total = compute(() => price() * count());',
        'const sub = syncEffect(total, v => console.log(v));',
        '',
        'batch(() => {',
        '  price.set(15);',
        '  count.set(3);',
        '});',
        'sub.destroy();',
      ].join('\n'),
    };
  },
};
