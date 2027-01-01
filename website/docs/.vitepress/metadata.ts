import type MarkdownIt from 'markdown-it';
import type { HeadConfig, UserConfig } from 'vitepress';

export const siteUrl = 'https://nrgy.js.org/';

// Prefer the author's front matter. Otherwise reuse the first prose paragraph
// without Markdown links, badges, formatting tokens or heading anchors.
export const describePage: MarkdownIt.Core.RuleCore = ({ tokens, env }) => {
  const frontmatter = (env.frontmatter ??= {});
  if (frontmatter.description) return;
  if (env.relativePath?.endsWith('/project/CHANGELOG.md')) {
    const ru = env.relativePath.startsWith('ru/');
    frontmatter.title = ru ? 'История изменений' : 'Changelog';
    frontmatter.description = ru
      ? 'История версий Nrgy.js. Новые возможности, исправления и ссылки на изменения исходного кода для каждого выпуска.'
      : 'Explore Nrgy.js releases, new features, bug fixes and source changes for each version.';
    return;
  }
  for (const [i, token] of tokens.entries()) {
    if (
      token.type !== 'inline' ||
      token.level !== 1 ||
      tokens[i - 1]?.type !== 'paragraph_open'
    )
      continue;
    const text = token.children
      ?.map((child) => {
        if (child.type === 'softbreak' || child.type === 'hardbreak')
          return ' ';
        return ['text', 'code_inline'].includes(child.type)
          ? child.content
          : '';
      })
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text || text.length < 36) continue;
    frontmatter.description =
      text.length <= 165
        ? text
        : text
            .slice(0, 160)
            .replace(/\s+\S*$/, '')
            .replace(/[,;:.]$/, '') + '…';
    return;
  }
};

// Store page-specific tags in front matter so they also change on SPA navigation.
export const pageMetadata: NonNullable<UserConfig['transformPageData']> = (
  page,
) => {
  const ru = page.relativePath.startsWith('ru/');
  const path = page.relativePath
    .replace(/^ru\//, '')
    .replace(/(^|\/)index\.md$/, '$1')
    .replace(/\.md$/, '');
  const enUrl = siteUrl + path;
  const ruUrl = siteUrl + 'ru/' + path;
  const url = ru ? ruUrl : enUrl;
  const title =
    page.title && page.title !== 'Nrgy.js'
      ? page.title + ' | Nrgy.js'
      : 'Nrgy.js';
  const description =
    page.description ||
    (ru
      ? 'Документация Nrgy.js для разработчиков. ' + page.title
      : 'Nrgy.js developer documentation. ' + page.title);
  const image = siteUrl + 'assets/og-image.png';
  const head: HeadConfig[] = [
    ['link', { rel: 'canonical', href: url }],
    ['link', { rel: 'alternate', hreflang: 'en', href: enUrl }],
    ['link', { rel: 'alternate', hreflang: 'ru', href: ruUrl }],
    ['link', { rel: 'alternate', hreflang: 'x-default', href: enUrl }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'Nrgy.js' }],
    ['meta', { property: 'og:locale', content: ru ? 'ru_RU' : 'en_US' }],
    ['meta', { property: 'og:title', content: title }],
    ['meta', { property: 'og:description', content: description }],
    ['meta', { property: 'og:url', content: url }],
    ['meta', { property: 'og:image', content: image }],
    ['meta', { property: 'og:image:width', content: '1280' }],
    ['meta', { property: 'og:image:height', content: '640' }],
    ['meta', { property: 'og:image:alt', content: 'Nrgy.js' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:image', content: image }],
  ];
  return {
    description,
    frontmatter: {
      ...page.frontmatter,
      head: [...(page.frontmatter.head ?? []), ...head],
    },
  };
};
