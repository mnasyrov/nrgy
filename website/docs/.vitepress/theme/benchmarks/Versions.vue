<script setup>
import HeatCell from './HeatCell.vue';
import HeatLegend from './HeatLegend.vue';
import {
  baseline,
  current,
  groups,
  hosts,
  modes,
  series,
  useLabels,
} from './metrics.mjs';

defineProps({ run: Object, summary: Boolean });
const { t, ms, signed, percent } = useLabels();

function counts(tasks) {
  const faster = tasks.filter(
    (r) => r.values[current] < r.values[baseline],
  ).length;
  const slower = tasks.filter(
    (r) => r.values[current] > r.values[baseline],
  ).length;
  return faster + ' / ' + slower;
}
</script>

<template>
  <h2 v-if="!summary">{{ t('Time per task', 'Время по сценариям') }}, {{ ms }}</h2>
  <div class="scale-row">
    <HeatLegend />
    <small>{{ t('Relative to the fastest of all 18 builds', 'Относительно лучшей из 18 сборок') }}</small>
  </div>
  <div class="scroll" tabindex="0" role="region" :aria-label="summary ? t('Overview', 'Обзор') : t('Task times', 'Время по сценариям')">
    <table class="versions">
      <thead>
        <tr>
          <th scope="col">{{ summary ? t('Run', 'Серия') : t('Task', 'Сценарий') }}</th>
          <th scope="col">2.0.0, {{ ms }}</th>
          <th scope="col">2.1.0, {{ ms }}</th>
          <th scope="col">Δ, {{ ms }}</th>
          <th scope="col">Δ, %</th>
          <th v-if="summary" scope="col">{{ t('Faster / slower', 'Быстрее / медленнее') }}</th>
        </tr>
      </thead>
      <tbody v-if="summary">
        <tr v-for="s in series" :key="s.host + s.mode">
          <th scope="row">{{ hosts[s.host] }} · {{ modes[s.mode] }}</th>
          <HeatCell :values="s.times[0].values" :index="baseline"/>
          <HeatCell :values="s.times[0].values" :index="current"/>
          <td>{{ signed(s.times[0].values[current] - s.times[0].values[baseline], 3) }}</td>
          <td>{{ percent(s.times[0].values[baseline], s.times[0].values[current]) }}</td>
          <td>{{ counts(s.tasks) }}</td>
        </tr>
      </tbody>
      <tbody v-else>
        <tr v-for="row in [...run.times, ...run.tasks]" :key="row.name || row.suite" :class="{ overall: !row.name }">
          <th scope="row">
            <small v-if="row.name">{{ groups[row.suite] }}</small>
            {{ row.name || groups[row.suite] || t('Overall', 'Итог') }}
          </th>
          <HeatCell :values="row.values" :index="baseline" />
          <HeatCell :values="row.values" :index="current" />
          <td>{{ signed(row.values[current] - row.values[baseline], row.suite === 'cellx' ? 5 : 3) }}</td>
          <td>{{ percent(row.values[baseline], row.values[current]) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <p class="note" v-if="summary">
    {{ t('Negative Δ means less time in 2.1. Faster / slower counts individual tasks against 2.0.',
       'Отрицательная Δ означает, что 2.1 тратит меньше времени. Последний столбец показывает, в скольких сценариях 2.1 быстрее и медленнее 2.0.') }}
  </p>
  <p class="note" v-else>
    {{ t('Each task uses three measurements. Differences of a few tenths of a percent can be noise.',
       'На сценарий приходится три замера. Различия в несколько десятых процента могут объясняться шумом.') }}
  </p>
</template>
