<script setup>
import core from '@nrgyjs/core?raw';
import { useData } from 'vitepress';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { data as examples } from './examples.data.mjs';
import { runExample } from './runExample.mjs';

defineProps({ single: Boolean });
const { lang } = useData();
const t = (en, ru) => (lang.value.startsWith('ru') ? ru : en);
const tabs = { counter: t('Counter', 'Счётчик'), batch: 'Batch' };
const selected = ref('counter');
const sources = ref({ ...examples });
const code = computed({
  get: () => sources.value[selected.value],
  set: (value) => {
    sources.value[selected.value] = value;
  },
});
const output = ref([]);
const error = ref('');
const busy = ref(false);
const lastRun = ref('');
const copied = ref(false);
const paint = ref();
const numbers = ref();
const editor = ref();
let stop;
let copyTimer;

// Paint text nodes behind a regular textarea. User input is never HTML.
const tokens = computed(() => {
  const pattern =
    /(\/\/[^\n]*|'[^'\n]*'|"[^"\n]*"|\b(?:const|let|import|from|return|function|await|new)\b|\b\d+(?:\.\d+)?\b|\b\w+(?=\())/g;
  return code.value.split(pattern).map((text, i) => {
    let color;
    if (i % 2) {
      if (text.startsWith('//')) color = 'comment';
      else if (/^['"]/.test(text)) color = 'string';
      else if (/^\d/.test(text)) color = 'num';
      else if (/^(const|let|import|from|return|function|await|new)$/.test(text))
        color = 'kw';
      else color = 'call';
    }
    return { text, color };
  });
});
function scroll({ target }) {
  paint.value.style.transform =
    'translate(' + -target.scrollLeft + 'px,' + -target.scrollTop + 'px)';
  numbers.value.style.transform = 'translateY(' + -target.scrollTop + 'px)';
}
function run() {
  stop?.();
  busy.value = true;
  error.value = '';
  output.value = [];
  lastRun.value = code.value;
  stop = runExample(core, code.value, (result) => {
    busy.value = false;
    error.value = result.timeout
      ? t('Time limit reached (2.5 s)', 'Время вышло (2,5 с)')
      : result.error;
    output.value = result.lines ?? [];
    stop = undefined;
  });
}
function select(tab) {
  selected.value = tab;
  editor.value.scrollTo(0, 0);
  run();
}
function reset() {
  code.value = examples[selected.value];
  select(selected.value);
}
async function copy() {
  try {
    await navigator.clipboard.writeText(code.value);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
    }, 1400);
  } catch {
    editor.value.focus();
    editor.value.select();
  }
}
onMounted(run);
onBeforeUnmount(() => {
  stop?.();
  clearTimeout(copyTimer);
});
</script>

<template>
  <div class="play vp-raw" :class="{ expanded: !single && selected === 'batch' }">
    <div class="bar">
      <div class="examples">
        <span v-if="single" class="filename">counter.mjs</span>
        <template v-else>
          <button v-for="(label, key) in tabs" :key="key" :aria-pressed="selected === key"
            @click="select(key)">{{ label }}</button>
        </template>
      </div>
      <div class="tools">
        <button @click="reset" :aria-label="t('Reset example', 'Сбросить пример')" :title="t('Reset example', 'Сбросить пример')">
          <svg viewBox="0 0 24 24"><path d="M3 4v6h6M4 10a8 8 0 1 1 1 7"/></svg>
        </button>
        <button @click="copy" :aria-label="t('Copy code', 'Скопировать код')" :title="t('Copy code', 'Скопировать код')">
          <svg viewBox="0 0 24 24">
            <path v-if="copied" d="m5 12 4 4 10-10"/>
            <g v-else><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M5 16H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h10a1 1 0 0 1 1 1v1"/></g>
          </svg>
        </button>
      </div>
    </div>
    <div class="editor">
      <div class="gutter" aria-hidden="true">
        <div ref="numbers"><div v-for="n in code.split('\n').length" :key="n">{{ n }}</div></div>
      </div>
      <div class="source">
        <div ref="paint" class="paint" aria-hidden="true"><span v-for="(token, i) in tokens" :key="i" :class="token.color">{{ token.text }}</span></div>
        <textarea ref="editor" v-model="code" spellcheck="false" autocorrect="off" autocapitalize="off"
          autocomplete="off" wrap="soft" maxlength="12000" :aria-label="t('Edit JavaScript', 'Изменить JavaScript')"
          @scroll="scroll" @keydown.ctrl.enter.prevent="run" @keydown.meta.enter.prevent="run" />
      </div>
    </div>
    <div class="console">
      <div class="result" aria-live="polite">
        <span class="caption">{{ t('Output', 'Вывод') }}</span>
        <span v-if="busy">{{ t('Running…', 'Выполняется…') }}</span>
        <span v-else-if="lastRun !== code" class="hint">{{ t('Run to update', 'Запустите код') }}</span>
        <span v-else-if="error" class="error">{{ error }}</span>
        <span v-else-if="!output.length" class="hint">{{ t('No output', 'Нет вывода') }}</span>
        <span v-else class="values">{{ output.join('  →  ') }}</span>
      </div>
      <button class="run" :disabled="busy" @click="run">
        <svg viewBox="0 0 16 16"><path d="M4 2.7a.6.6 0 0 1 .9-.5L14 7.5a.6.6 0 0 1 0 1L4.9 13.8a.6.6 0 0 1-.9-.5Z"/></svg>
        {{ t('Run', 'Запустить') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.play {
  --pad: 20px;
  --lh: 24px;
  background: #121927;
  color: #e2e7f3;
  font: 500 14px/1.5 var(--vp-font-family-base);
  border: 1px solid #293249;
  border-radius: 16px;
  overflow: hidden;
  text-align: left;
  min-width: 0;
  color-scheme: dark;
}
.bar, .console, .tools, .examples, .run {
  display: flex;
  align-items: center;
}
.bar, .console {
  justify-content: space-between;
  background: #1b2334;
  padding: 0 var(--pad);
}
.bar {
  height: 48px;
  border-bottom: 1px solid #31394a;
}
.play button {
  background: none;
  color: inherit;
  cursor: pointer;
  font: inherit;
}
.play button:focus-visible { outline: 2px solid #b0c5ff; outline-offset: -2px; }
.filename { color: #d0dbff; font: 13px var(--vp-font-family-mono); }
.examples { gap: 20px; height: 100%; }
.examples button {
  height: 100%;
  font-size: 13px;
  color: #a7b2ca;
  border-bottom: 2px solid transparent;
}
.examples button[aria-pressed="true"] { border-color: #ffc941; color: #fff; }
.examples button:hover, .tools button:hover { color: #fff; }
.tools {gap: 4px; margin-right: -6px;}
.tools button { color: #aab5c8; padding: 7px; border-radius: 5px; }
.tools svg { width: 17px; height: 17px; stroke: currentColor; fill: none; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
.editor {
  display: flex;
  height: calc(9 * var(--lh) + var(--pad) * 2);
  font: 13px/var(--lh) var(--vp-font-family-mono);
  font-variant-ligatures: none;
  tab-size: 2;
}
.expanded .editor { height: calc(12 * var(--lh) + var(--pad) * 2); }
.editor:focus-within { box-shadow: inset 3px 0 #94acfa; }
.gutter { width: 44px; flex-shrink: 0; color: #7987a2; text-align: right; padding: var(--pad) 13px 0 0; overflow: hidden; user-select: none; }
.source { position: relative; overflow: hidden; flex: 1; }
.paint, .play textarea {
  position: absolute;
  inset: 0;
  padding: var(--pad) var(--pad) var(--pad) 0;
  font: inherit;
  font-variant-ligatures: none;
  letter-spacing: 0;
  white-space: pre;
  border: 0;
}
.paint { width: max-content; pointer-events: none; }
.play textarea {
  resize: none;
  width: 100%;
  height: 100%;
  outline: none;
  background: transparent;
  color: transparent;
  caret-color: white;
  -webkit-text-fill-color: transparent;
}
.play textarea::selection { background: #647cb966; }
.kw { color: #c4a5ff; }
.call { color: #88caff; }
.string { color: #89e2bb; }
.num { color: #ffcf6a; }
.comment, .hint, .caption { color: #a7b3c8; }
.console { border-top: 1px solid #31394a; gap: 14px; min-height: 72px; padding-block: 14px; }
.result { display: flex; align-items: baseline; gap: 12px; min-width: 0; overflow-wrap: anywhere; max-height: 6em; overflow-y: auto; }
.caption { font-size: 12px; }
.values { font: 600 14px var(--vp-font-family-mono); white-space: pre-wrap; color: #a2eaca; }
.error { color: #ffabac; font-size: 13px; }
.play .run { font-weight: 650; font-size: 13px; gap: 7px; background: #ffcf53; color: #222534; padding: 9px 14px; border-radius: 8px; }
.play .run:hover { background: #ffda7b; }
.run svg { fill: currentColor; width: 14px; height: 14px; }
@media(max-width: 640px) {
  .play { --pad: 14px; --lh: 22px; }
  .gutter { display: none; }
  .editor { font-size: 12px; height: calc(11 * var(--lh) + var(--pad) * 2); }
  .expanded .editor { height: calc(14 * var(--lh) + var(--pad) * 2); }
  .paint, .play textarea {
    width: 100%;
    padding-inline: var(--pad);
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }
  .console { min-height: 60px; }
  .result { gap: 5px; flex-direction: column; }
}
@media(forced-colors: active) {
  .paint { display: none; }
  .play textarea { -webkit-text-fill-color: currentColor; }
}
</style>
