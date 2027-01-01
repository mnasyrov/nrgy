<script setup>
import { version } from '@nrgyjs/core/package.json';
import { useData } from 'vitepress';
import { onBeforeUnmount, ref } from 'vue';
import CodePlayground from './CodePlayground.vue';

const { lang, frontmatter: page } = useData();
const ru = lang.value.startsWith('ru');
const prefix = ru ? '/ru/content/' : '/content/';
const docs = prefix + 'docs/';
const command = 'npm install @nrgyjs/core';
const copied = ref(false);
let timer;
async function copyCommand() {
  try {
    await navigator.clipboard.writeText(command);
    copied.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      copied.value = false;
    }, 1600);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('.install code'));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <main class="home">
    <div class="hero">
      <div class="intro">
        <div class="release">
          <a href="https://www.npmjs.com/package/@nrgyjs/core" target="_blank" rel="noopener noreferrer">
            <svg viewBox="0 0 18 18" aria-hidden="true"><path d="M8 1h7l-5 6h5L4 18l3-8H3z" /></svg>
            npm · v{{ version }} ↗
          </a>
          <a :href="prefix + 'project/CHANGELOG'">{{ page.release }} →</a>
        </div>
        <h1><span class="visually-hidden">Nrgy.js</span>{{ page.headline }}<br/><span class="accent">{{ page.accent }}</span></h1>
        <p>{{ page.intro }}</p>
        <div class="actions">
          <a :href="docs + 'quick-start'">{{ page.start }} <span aria-hidden="true">→</span></a>
          <a :href="docs + 'benchmarks/README'">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 16V9m6 7V4m6 12V7" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" /></svg>
            Benchmarks
          </a>
        </div>
        <button class="install" @click="copyCommand"
          :aria-label="ru ? 'Скопировать команду установки' : 'Copy install command'">
          <span aria-hidden="true">$</span><code>{{ command }}</code>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path v-if="copied" d="m5 12 4 4 10-10"/>
            <g v-else><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M5 16H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h10a1 1 0 0 1 1 1v1"/></g>
          </svg>
        </button>
      </div>
      <div class="sample">
        <CodePlayground />
        <p>{{ page.hint }}</p>
      </div>
    </div>
    <section>
      <div class="heading">
        <h2>{{ page.learn }}</h2>
        <a :href="docs + 'README'">{{ page.all }} →</a>
      </div>
      <div class="areas">
        <a v-for="(area, i) in page.areas" :key="area.link" :href="docs + area.link">
          <div class="icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <g v-if="i === 0"><circle cx="5" cy="12" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M7.3 10.9 15.7 6.2M7.3 13.1l8.4 4.7"/></g>
              <path v-else-if="i === 1" d="m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5"/>
              <path v-else d="M9 14a5 5 0 0 0 7.1 0l4-4a5 5 0 0 0-7.1-7l-2 2m4 5a5 5 0 0 0-7.1 0l-4 4a5 5 0 0 0 7.1 7l2-2"/>
            </svg>
          </div>
          <h3>{{ area.title }}</h3>
          <span class="arrow" aria-hidden="true">→</span>
          <p>{{ area.text }}</p>
        </a>
      </div>
      <nav :aria-label="page.all">
        <a v-for="[label, path] in page.guides" :key="path" :href="docs + path">{{ label }}</a>
      </nav>
    </section>
  </main>
</template>

<style scoped>
.home {
  max-width: 1280px;
  padding: 0 44px 46px;
  margin: auto;
  --action: #4054c9;
}
.hero {
  display: grid;
  grid-template-columns: minmax(0, 0.91fr) minmax(0, 1.09fr);
  gap: clamp(32px, 4vw, 64px);
  padding: 74px 0 68px;
  align-items: center;
}
.release, .actions, .install, .release a, .actions a, .heading, nav {
  display: flex;
  align-items: center;
}
.release {
  gap: 15px;
  font-size: 13px;
  font-weight: 550;
  color: var(--vp-c-text-2);
}
.release a:first-child {
  gap: 5px;
  padding: 2px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  color: var(--vp-c-text-1);
}
.release svg { width: 14px; fill: #f2ae0b; }
.release a:hover, nav a:hover, .heading a { color: var(--vp-c-brand-1); }
h1 {
  margin: 24px 0 20px;
  font-size: clamp(38px, 4.07vw, 55px);
  line-height: 1.08;
  font-weight: 690;
  letter-spacing: -.039em;
}
.visually-hidden {
  position: absolute;
  height: 1px;
  width: 1px;
  clip-path: inset(50%);
  overflow: hidden;
}
.accent { color: var(--vp-c-brand-1); }
.intro p {
  font-size: 18px;
  color: var(--vp-c-text-2);
  max-width: 475px;
  line-height: 1.58;
}
.actions { gap: 12px; flex-wrap: wrap; margin: 26px 0 16px; }
.actions a {
  padding: 11px 18px;
  gap: 9px;
  line-height: 22px;
  font-size: 14px;
  font-weight: 600;
  border-radius: 10px;
  border: 1px solid var(--vp-c-divider);
}
.actions a:first-child { background: var(--action); color: #fff; border-color: var(--action); }
.actions a:first-child:hover { background: #3548ba; }
.actions a:nth-child(2):hover, .install:hover, .areas a:hover { border-color: var(--vp-c-brand-1); }
.actions svg { width: 18px; height: 18px; }
.install {
  border-radius: 9px;
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  gap: 10px;
  padding: 10px 15px;
  font-size: 14px;
  color: var(--vp-c-text-1);
  max-width: 100%;
}
.install span {color: var(--vp-c-text-2);}
.install svg, .icon svg {
  margin-left: 20px;
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.sample { position: relative; min-width: 0; }
.sample::before {
  content: '';
  position: absolute;
  inset: -40px -20px;
  border-radius: 50%;
  filter: blur(24px);
  pointer-events: none;
  background: radial-gradient(ellipse at 72% 37%, rgba(132,148,255,.27), transparent 68%),
    radial-gradient(ellipse at 27% 74%, rgba(255,205,85,.16), transparent 66%);
}
.sample .play { position: relative; box-shadow: 0 15px 36px -20px #12192766; }
.sample p { position: relative; margin-top: 16px; color: var(--vp-c-text-2); font-size: 13px; text-align: center; }
section { border-top: 1px solid var(--vp-c-divider); padding-top: 38px; }
.heading { justify-content: space-between; flex-wrap: wrap; gap: 14px; margin-bottom: 22px; }
h2 { font-size: 26px; font-weight: 650; letter-spacing: -.035em; line-height: 1.3; }
.heading a { font-size: 14px; font-weight: 550; }
.areas { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
.areas a {
  position: relative;
  border: 1px solid var(--vp-c-divider);
  padding: 23px;
  border-radius: 14px;
  transition: border-color .18s;
}
.icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}
.icon svg { margin: 0; width: 22px; height: 22px; }
.arrow { position: absolute; top: 26px; right: 24px; font-size: 20px; color: var(--vp-c-text-3); }
.areas a:hover .arrow { color: var(--vp-c-brand-1); }
h3 { margin: 16px 0 8px; font-size: 18px; font-weight: 650; letter-spacing: -.02em; }
.areas p { font-size: 15px; line-height: 1.55; color: var(--vp-c-text-2); }
nav { flex-wrap: wrap; gap: 8px 26px; margin-top: 26px; font-size: 14px; font-weight: 500; color: var(--vp-c-text-2); }
@media(max-width: 1000px) {
  .hero { grid-template-columns: 1fr; gap: 38px; padding-block: 45px; }
  .home { max-width: 780px; }
  .intro p { max-width: 590px; }
  .areas { grid-template-columns: 1fr; gap: 11px; }
}
@media(max-width: 640px) {
  .home { padding: 0 21px 30px; }
  .hero { padding: 30px 0 32px; gap: 30px; }
  .sample::before { inset: -20px -14px; }
  .actions a { font-size: 13px; gap: 6px; padding: 10px 13px; }
  .actions { gap: 8px; margin-top: 20px; }
  h1 { font-size: clamp(28px, 9.1vw, 40px); margin: 18px 0 14px; }
  .intro p { font-size: 16px; }
  .install { font-size: 13px; }
  .install svg { margin-left: 8px; }
  .heading { gap: 8px; }
  h2 { font-size: 23px; }
}
</style>
