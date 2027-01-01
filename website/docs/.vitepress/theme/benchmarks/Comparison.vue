<script setup>
import { computed, ref } from 'vue';
import HeatCell from './HeatCell.vue';
import HeatLegend from './HeatLegend.vue';
import { builds, current, groups, matrixOrder, useLabels } from './metrics.mjs';

const props = defineProps({ run: Object, memory: Boolean, full: Boolean });
const { t, ms, mib } = useLabels();
const emit = defineEmits(['view']);
const sort = ref(0);
const columns = computed(() =>
  props.memory ? props.run.rss : props.run.times,
);
const ranking = computed(() => {
  const scores = columns.value[sort.value].values;
  return [...matrixOrder].sort((i, j) => scores[i] - scores[j]);
});
function name(i) {
  const b = builds[i];
  const label =
    b.package === '@nrgyjs/core' ? b.name + ' ' + b.version : b.name;
  return label + (props.run.mode === 'explicit' && !b.explicit ? ' *' : '');
}
function column(suite) {
  if (suite === 'max') return t('Peak', 'Пик');
  if (suite === 'all') return t('Overall', 'Итог');
  return groups[suite];
}
</script>

<template>
  <div class="table-head">
    <h2>{{ memory ? t('Peak RSS', 'Пиковая RSS') + ', ' + mib : t('Elapsed time', 'Время выполнения') + ', ' + ms }}</h2>
    <div v-if="!memory" class="switch" role="group" :aria-label="t('View', 'Вид таблицы')">
      <button :aria-pressed="!full" @click="emit('view', false)">{{ t('By group', 'По группам') }}</button>
      <button :aria-pressed="full" @click="emit('view', true)">{{ t('All 34 tasks', 'Все 34 сценария') }}</button>
    </div>
  </div>
  <p class="note" v-if="run.mode === 'explicit'">
    {{ t('* The adapter uses its regular effect. Group S has the same workload in both modes.',
      '* Адаптер использует обычный effect. В группе S нагрузка одинакова в обоих режимах.') }}
  </p>
  <div class="scale-row">
    <HeatLegend />
    <small>{{ full ? t('Compare across each row →', 'Сравнивайте по строкам →')
      : t('Compare down each column ↓', 'Сравнивайте по столбцам ↓') }}</small>
  </div>

  <div v-if="!full" class="scroll" tabindex="0" role="region" :aria-label="t('By group', 'По группам')">
    <table class="ranking">
      <thead>
        <tr>
          <th scope="col">{{ t('Library', 'Библиотека') }}</th>
          <th v-for="({ suite }, col) in columns" :key="suite" scope="col"
            :aria-sort="sort === col ? 'ascending' : 'none'">
            <button @click="sort = col" :title="t('Sort by ', 'Сортировать по ') + column(suite)">
              {{ column(suite) }} <span aria-hidden="true">{{ sort === col ? '↓' : '↕︎' }}</span>
            </button>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(i, rank) in ranking" :key="i" :class="{ current: i === current }">
          <th scope="row" :title="builds[i].package + '@' + builds[i].version">
            <span class="place">{{ rank + 1 }}</span>{{ name(i) }}
            <small v-if="builds[i].package !== '@nrgyjs/core'">{{ builds[i].version }}</small>
          </th>
          <HeatCell v-for="row in columns" :key="row.suite" :values="row.values"
            :index="i" :digits="memory ? 2 : undefined" />
        </tr>
      </tbody>
    </table>
  </div>

  <div v-else class="scroll matrix" tabindex="0" role="region" :aria-label="t('All tasks', 'Все сценарии')">
    <table>
      <thead>
        <tr>
          <th scope="col">{{ t('Task', 'Сценарий') }}</th>
          <th scope="col" v-for="i in matrixOrder" :key="i">
            {{ name(i) }}<small v-if="builds[i].package !== '@nrgyjs/core'">{{ builds[i].version }}</small>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr class="overall">
          <th scope="row">{{ t('Geometric mean', 'Среднее геометрическое') }}</th>
          <HeatCell v-for="i in matrixOrder" :key="i" :values="run.times[0].values" :index="i" />
        </tr>
        <tr v-for="row in run.tasks" :key="row.name">
          <th scope="row"><small>{{ groups[row.suite] }}</small>{{ row.name }}</th>
          <HeatCell v-for="i in matrixOrder" :key="i" :values="row.values" :index="i" />
        </tr>
      </tbody>
    </table>
  </div>
  <p class="note" v-if="full">
    {{ t('Scroll horizontally for all 18 builds. Task times are medians of three samples in milliseconds.',
    'Прокрутите таблицу вправо, чтобы увидеть все 18 сборок. Для каждого сценария указана медиана трёх замеров в миллисекундах.') }}
  </p>
  <p class="note" v-else-if="memory">
    {{ t('Peak is the largest of the five process peaks. Select a column heading to sort.',
      'В столбце «Пик» указан максимум из пяти пиков процессов. Нажмите заголовок столбца для сортировки.') }}
  </p>
  <p class="note" v-else>
    {{ t('Overall is the geometric mean of 34 task medians. Select a column heading to sort.',
      'Итог — среднее геометрическое медиан 34 сценариев. Нажмите заголовок столбца для сортировки.') }}
  </p>
</template>
