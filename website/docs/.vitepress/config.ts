import { posix } from 'node:path';
import type MarkdownIt from 'markdown-it';
import { defineConfig } from 'vitepress';
import { describePage, pageMetadata, siteUrl } from './metadata';

const githubLink = 'https://github.com/mnasyrov/nrgy';

export default defineConfig({
  title: 'Nrgy.js',
  description:
    'Documentation website for Nrgy.js packages and developer guides.',
  cleanUrls: true,
  sitemap: { hostname: siteUrl },
  transformPageData: pageMetadata,
  themeConfig: {
    search: {
      provider: 'local',
      options: {
        locales: {
          ru: {
            translations: {
              button: { buttonText: 'Поиск', buttonAriaLabel: 'Поиск' },
              modal: {
                displayDetails: 'Показать подробности',
                noResultsText: 'Ничего не найдено по запросу',
                resetButtonTitle: 'Очистить запрос',
                backButtonTitle: 'Закрыть поиск',
                footer: {
                  selectText: 'выбрать',
                  selectKeyAriaLabel: 'Ввод',
                  navigateText: 'перейти',
                  navigateUpKeyAriaLabel: 'стрелка вверх',
                  navigateDownKeyAriaLabel: 'стрелка вниз',
                  closeText: 'закрыть',
                  closeKeyAriaLabel: 'Escape',
                },
              },
            },
          },
        },
      },
    },
  },
  lastUpdated: true,
  markdown: {
    config: configureMarkdown,
  },
  locales: {
    root: {
      label: 'English',
      lang: 'en-US',
      themeConfig: createThemeConfig('en'),
    },
    ru: {
      label: 'Русский',
      lang: 'ru-RU',
      link: '/ru/',
      themeConfig: createThemeConfig('ru'),
    },
  },
  head: [['link', { rel: 'icon', href: '/assets/favicon.svg' }]],
  transformHead() {
    const token = process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN?.trim();
    if (!token) return;

    return [
      [
        'script',
        {
          type: 'module',
          src: 'https://static.cloudflareinsights.com/beacon.min.js',
          'data-cf-beacon': JSON.stringify({ token }),
        },
      ],
    ];
  },
});

function createThemeConfig(locale: 'en' | 'ru') {
  const prefix = locale === 'ru' ? '/ru' : '';
  const labels =
    locale === 'ru'
      ? {
          home: 'Главная',
          docs: 'Документация',
          packages: 'Пакеты',
          overview: 'Обзор',
          project: 'Проект',
          documentation: 'Документация',
          contributing: 'Для разработчиков',
          repositoryOverview: 'Обзор репозитория',
          libraries: 'Сравнение библиотек',
          versions: 'Nrgy 2.0 и 2.1',
          memory: 'Память и жизненный цикл',
          method: 'Методика и данные',
          changelog: 'История изменений',
          introduction: 'Введение',
          quickStart: 'Быстрый старт',
          core: 'Core',
          architecture: 'Архитектура',
          mvvm: 'MVVM и Controllers',
          integrations: 'Интеграции',
          recipes: 'Рецепты',
          migration: 'Миграция',
          faq: 'FAQ',
          contributingOverview: 'Обзор для контрибьюторов',
          documentationRequirements: 'Требования к документации',
          documentationPrompt: 'Prompt для документации',
          codingStyle: 'Стиль кодирования',
          developmentWorkflow: 'Процесс разработки',
          agentGuide: 'Гайд для агентов',
          languageMenu: 'Язык',
          returnToTop: 'Наверх',
          outlineTitle: 'На странице',
          darkMode: 'Оформление',
          light: 'Светлая',
          dark: 'Тёмная',
          system: 'Системная',
          sidebarMenu: 'Меню',
        }
      : {
          home: 'Home',
          docs: 'Docs',
          packages: 'Packages',
          overview: 'Overview',
          project: 'Project',
          documentation: 'Documentation',
          contributing: 'Contributing',
          repositoryOverview: 'Repository Overview',
          libraries: 'Library comparison',
          versions: 'Nrgy 2.0 vs 2.1',
          memory: 'Memory and lifecycle',
          method: 'Method and data',
          changelog: 'Changelog',
          introduction: 'Introduction',
          quickStart: 'Quick Start',
          core: 'Core',
          architecture: 'Architecture',
          mvvm: 'MVVM and Controllers',
          integrations: 'Integrations',
          recipes: 'Recipes',
          migration: 'Migration',
          faq: 'FAQ',
          contributingOverview: 'Contributor Overview',
          documentationRequirements: 'Documentation Requirements',
          documentationPrompt: 'Documentation Prompt',
          codingStyle: 'Coding Style',
          developmentWorkflow: 'Development Workflow',
          agentGuide: 'Agent Guide',
          languageMenu: 'Languages',
          returnToTop: 'Return to top',
          outlineTitle: 'On this page',
          darkMode: 'Appearance',
          light: 'Light',
          dark: 'Dark',
          system: 'System',
          sidebarMenu: 'Menu',
        };

  return {
    logo: '/assets/logo.svg',
    nav: [
      { text: labels.home, link: withPrefix(prefix, '/') },
      { text: labels.docs, link: withPrefix(prefix, '/content/docs/README') },
      {
        text: labels.packages,
        link: withPrefix(prefix, '/content/packages/core/README'),
      },
      {
        text: 'Benchmarks',
        link: withPrefix(prefix, '/content/docs/benchmarks/README'),
        activeMatch: '^' + prefix + '/content/docs/benchmarks/',
      },
    ],
    sidebar: [
      {
        text: labels.documentation,
        items: [
          {
            text: labels.overview,
            link: withPrefix(prefix, '/content/docs/README'),
          },
          {
            text: labels.introduction,
            link: withPrefix(prefix, '/content/docs/introduction'),
          },
          {
            text: labels.quickStart,
            link: withPrefix(prefix, '/content/docs/quick-start'),
          },
          {
            text: labels.core,
            link: withPrefix(prefix, '/content/docs/core/README'),
          },
          {
            text: labels.architecture,
            link: withPrefix(prefix, '/content/docs/architecture/README'),
          },
          {
            text: labels.mvvm,
            link: withPrefix(prefix, '/content/docs/mvvm/README'),
          },
          {
            text: labels.integrations,
            link: withPrefix(prefix, '/content/docs/integrations/README'),
          },
          {
            text: labels.recipes,
            link: withPrefix(prefix, '/content/docs/recipes/README'),
          },
          {
            text: labels.migration,
            link: withPrefix(prefix, '/content/docs/migration/README'),
          },
          {
            text: labels.faq,
            link: withPrefix(prefix, '/content/docs/faq/README'),
          },
        ],
      },
      {
        text: 'Benchmarks',
        items: [
          {
            text: labels.libraries,
            link: withPrefix(prefix, '/content/docs/benchmarks/README'),
          },
          {
            text: labels.versions,
            link: withPrefix(prefix, '/content/docs/benchmarks/versions'),
          },
          {
            text: labels.memory,
            link: withPrefix(prefix, '/content/docs/benchmarks/memory'),
          },
          {
            text: labels.method,
            link: withPrefix(prefix, '/content/docs/benchmarks/method'),
          },
        ],
      },
      {
        text: labels.project,
        items: [
          {
            text: labels.repositoryOverview,
            link: withPrefix(prefix, '/content/project/README'),
          },
          {
            text: labels.changelog,
            link: withPrefix(prefix, '/content/project/CHANGELOG'),
          },
          {
            text: labels.contributing,
            link: withPrefix(prefix, '/content/docs/contributing/README'),
          },
        ],
      },
      {
        text: labels.packages,
        items: [
          {
            text: '@nrgyjs/core',
            link: withPrefix(prefix, '/content/packages/core/README'),
          },
          {
            text: '@nrgyjs/react',
            link: withPrefix(prefix, '/content/packages/react/README'),
          },
          {
            text: '@nrgyjs/ditox',
            link: withPrefix(prefix, '/content/packages/ditox/README'),
          },
          {
            text: '@nrgyjs/ditox-react',
            link: withPrefix(prefix, '/content/packages/ditox-react/README'),
          },
          {
            text: '@nrgyjs/rxjs',
            link: withPrefix(prefix, '/content/packages/rxjs/README'),
          },
          {
            text: '@nrgyjs/rx-effects',
            link: withPrefix(prefix, '/content/packages/rx-effects/README'),
          },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: githubLink }],
    outline: {
      level: [2, 3],
      label: labels.outlineTitle,
    },
    darkModeSwitchLabel: labels.darkMode,
    lightModeSwitchTitle: labels.light,
    darkModeSwitchTitle: labels.dark,
    sidebarMenuLabel: labels.sidebarMenu,
    returnToTopLabel: labels.returnToTop,
    langMenuLabel: labels.languageMenu,
  };
}

function withPrefix(prefix: string, route: string) {
  return `${prefix}${route}` || '/';
}

// The site places translated pages under ru/ and root documents under project/.
// Resolve links relative to their repository file before mapping to site routes.
function contentLink(page: string, href: string): string {
  // Repository links carry a source tag only when the reader leaves GitHub.
  if (
    href.startsWith(siteUrl) &&
    href.endsWith('?utm_source=github&utm_medium=readme')
  ) {
    return new URL(href).pathname;
  }
  const match = /^(ru\/)?content\/(.+)$/.exec(page);
  if (!match || /^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(href)) return href;

  const [, locale, file] = match;
  const source = file.replace(/^project\//, '');
  const [link] = href.split(/[?#]/, 1);
  const suffix = href.slice(link.length);
  const dest = posix.join(posix.dirname(source), link);
  if (dest.startsWith('../')) return href;

  if (dest === 'CHANGELOG.md') {
    return `/${locale || ''}content/project/${dest}${suffix}`;
  }
  if (
    /^(?:AGENTS(?:\.ru)?\.md|lerna\.json|package\.json|website\/)/.test(dest)
  ) {
    return `${githubLink}/blob/main/${dest}${suffix}`;
  }
  if (!dest.endsWith('.md')) return href;
  const prefix = dest.endsWith('.ru.md') ? '/ru/content/' : '/content/';
  const target = dest.replace(/\.ru\.md$/, '.md');
  return prefix + (target === 'README.md' ? 'project/' : '') + target + suffix;
}

function configureMarkdown(md: MarkdownIt) {
  md.core.ruler.push('nrgy-description', describePage);
  md.core.ruler.push('nrgy-content-links', ({ tokens, env }) => {
    for (const block of tokens) {
      for (const token of block.children ?? []) {
        if (token.type !== 'link_open') continue;
        const href = token.attrGet('href');
        if (href) {
          token.attrSet('href', contentLink(env.relativePath ?? '', href));
        }
      }
    }
  });
  const defaultFence = md.renderer.rules.fence?.bind(md.renderer.rules);

  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];

    if (
      token.info.trim() === 'js [counter.mjs]' &&
      env.relativePath?.endsWith('/docs/quick-start.md')
    ) {
      return '<CodePlayground single />\n';
    }

    if (token.info.trim() !== 'mermaid') {
      return defaultFence
        ? defaultFence(tokens, idx, options, env, self)
        : self.renderToken(tokens, idx, options);
    }

    const source = encodeURIComponent(token.content);

    return `<div class="mermaid" data-mermaid-source="${source}"></div>\n`;
  };
}
