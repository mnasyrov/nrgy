// Run with npm test in website after building VitePress.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import examples from '../docs/.vitepress/theme/home/examples.data.mjs';

const dist = 'docs/.vitepress/dist';
const read = (file) => readFileSync(join(dist, file), 'utf8');
const origin = 'https://nrgy.js.org';

test('the published core produces the results shown in both examples', () => {
  const samples = examples.load();
  for (const [name, expected] of [
    ['counter', '0\n2\n4'],
    ['batch', '20\n45'],
  ]) {
    const output = execFileSync(process.execPath, ['--input-type=module'], {
      input: samples[name],
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(output.trim(), expected);
  }
});

test('both locales offer search and an editable Quick Start example', () => {
  const chunks = readdirSync(join(dist, 'assets/chunks'));
  for (const [locale, dir, label] of [
    ['root', '', 'Search'],
    ['ru', 'ru/', 'Поиск'],
  ]) {
    assert.ok(
      chunks.some((name) =>
        name.startsWith('@localSearchIndex' + locale + '.'),
      ),
    );
    for (const file of ['index.html', 'content/docs/quick-start.html']) {
      const html = read(dir + file);
      assert.ok(html.includes('id="local-search"'));
      assert.ok(html.includes('aria-label="' + label + '"'));
      assert.match(html, /<textarea\b/);
      assert.match(html, /syncEffect/);
    }
  }
});

test('each indexed page advertises its public URL, translations and preview', () => {
  const urls = new Set(
    [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (match) => match[1],
    ),
  );
  assert.ok(urls.has(origin + '/') && urls.has(origin + '/ru/'));
  for (const url of urls) {
    const { pathname } = new URL(url);
    const html = read(
      pathname.endsWith('/') ? pathname + 'index.html' : pathname + '.html',
    );
    const head = html.split('</head>')[0];
    const route = pathname.replace(/^\/ru\//, '/');
    assert.ok(head.includes('rel="canonical" href="' + url + '"'), url);
    assert.ok(head.includes('property="og:url" content="' + url + '"'), url);
    assert.ok(
      head.includes(
        'property="og:image" content="' + origin + '/assets/og-image.png"',
      ),
    );
    assert.match(head, /name="description" content="[^"]+"/);
    for (const [lang, prefix] of [
      ['en', ''],
      ['ru', '/ru'],
      ['x-default', ''],
    ]) {
      const target = origin + prefix + route;
      assert.ok(urls.has(target), target);
      assert.ok(
        head.includes('hreflang="' + lang + '" href="' + target + '"'),
        url,
      );
    }
  }
});
