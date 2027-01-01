<script setup>
import { computed, onMounted, ref } from 'vue';
import Comparison from './Comparison.vue';
import Lifecycle from './Lifecycle.vue';
import {
  baseline,
  current,
  hosts,
  modes,
  series,
  useLabels,
} from './metrics.mjs';
import Versions from './Versions.vue';
import './style.css';

const props = defineProps({ view: String });
const { t, ms, mib, number, percent } = useLabels();
const host = ref('mac');
const mode = ref('stock');
const full = ref(false);
const memory = props.view === 'memory';
const run = computed(() =>
  series.find((s) => s.host === host.value && s.mode === mode.value),
);
const values = computed(() =>
  memory ? run.value.rss[0].values : run.value.times[0].values,
);
const unit = memory ? mib : ms;
const digits = memory ? 2 : 3;

onMounted(() => {
  const q = new URLSearchParams(location.search);
  if (q.get('host') === 'fedora') host.value = 'fedora';
  if (q.get('mode') === 'explicit') mode.value = 'explicit';
  full.value = props.view === 'libraries' && q.get('view') === 'tasks';
});

function select(system, adapter, tasks = full.value) {
  full.value = tasks;
  host.value = system;
  mode.value = adapter;
  const url = new URL(location.href);
  url.searchParams.set('host', system);
  url.searchParams.set('mode', adapter);
  if (tasks) url.searchParams.set('view', 'tasks');
  else url.searchParams.delete('view');
  history.replaceState(history.state, '', url);
}
</script>

<template>
  <div class="bench vp-raw">
    <Versions v-if="view === 'versions'" summary />
    <div class="controls">
      <div class="switch" role="group" :aria-label="t('System', 'Система')">
        <button v-for="(label, id) in hosts" :key="id" :aria-pressed="id === host"
          @click="select(id, mode)">{{ label }}</button>
      </div>
      <div class="switch" role="group" :aria-label="t('Adapter', 'Адаптер')">
        <button v-for="(label, id) in modes" :key="id" :aria-pressed="id === mode"
          @click="select(host, id)">{{ label }}</button>
      </div>
      <span class="hardware">{{ host === 'mac' ? 'Apple M2 Pro' : 'Intel Core i5-8259U' }} · Node.js 26.13.0</span>
    </div>
    <div class="highlight" aria-live="polite" aria-atomic="true" v-if="view !== 'versions'">
      <div class="metric">
        <span>Nrgy 2.1.0</span>
        <strong>{{ number(values[current], digits) }} <small>{{ unit }}</small></strong>
      </div>
      <div class="metric">
        <span>Nrgy 2.0.0</span>
        <strong>{{ number(values[baseline], digits) }} <small>{{ unit }}</small></strong>
      </div>
      <div class="metric">
        <span>{{ memory ? t('Change in peak RSS', 'Изменение пика RSS') : t('Change in time', 'Изменение времени') }}</span>
        <strong>{{ percent(values[baseline], values[current]) }}</strong>
      </div>
      <div class="context">
        <b>{{ hosts[host] }} · {{ modes[mode] }}</b>
        {{ memory ? t('Maximum of five processes', 'Максимум по пяти процессам')
          : t('Geometric mean of 34 tasks', 'Среднее геометрическое по 34 сценариям') }}
      </div>
    </div>

    <Versions v-if="view === 'versions'" :run="run" />
    <Comparison v-else :run="run" :memory="memory" :full="full" @view="select(host, mode, $event)" />

    <section v-if="memory" class="life">
      <h2>{{ t('Nrgy lifecycle', 'Жизненный цикл Nrgy') }} · {{ hosts[host] }}</h2>
      <p>{{ t('These separate ESM tests depend only on the selected system. Stock and Explicit apply to RSS above.',
        'Это отдельные тесты ESM. Здесь меняется только система. Режимы Stock и Explicit относятся к таблице RSS выше.') }}</p>
      <p>{{ t('128 computations each return a 64 KiB buffer. We keep the readers alive and measure how much of the original 8 MiB remains before reading again.',
        'Каждое из 128 вычислений возвращает буфер на 64 КиБ. Мы сохраняем ссылки на вычисления и до повторного чтения проверяем, сколько осталось из исходных 8 МиБ.') }}</p>
      <Lifecycle :host="host" />
    </section>
  </div>
</template>
