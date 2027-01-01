<script setup>
import HeatCell from './HeatCell.vue';
import HeatLegend from './HeatLegend.vue';
import { lifecycle, useLabels } from './metrics.mjs';

defineProps({ host: String });
const { t, mib } = useLabels();
const bytes = t('B', 'Б');
const tables = [
  {
    title: t(
      'Buffers retained after five GCs',
      'Осталось в буферах после пяти сборок мусора',
    ),
    unit: mib,
    divisor: 1048576,
    digits: 0,
    rows: {
      read: t('Read → destroy scope', 'Чтение → уничтожение области'),
      pending: t('Write → destroy scope', 'Запись → уничтожение области'),
      cancel: t(
        'Write → destroy source → unsubscribe in batch',
        'Запись → уничтожение источника → отписка в batch',
      ),
    },
  },
  {
    title: t('Chain of 12 computations', 'Цепочка из 12 вычислений'),
    unit: t('ns per graph', 'нс на граф'),
    rows: {
      chainbuild: t('Build and subscribe', 'Создание и подписка'),
      chainfirst: t('First unsubscribe', 'Первая отписка'),
      chainresub: t('Resubscribe', 'Повторная подписка'),
      chainrepeat: t('Second unsubscribe', 'Повторная отписка'),
      chainexpired: t('Destroy source', 'Уничтожение источника'),
      chaincycle: t('Full cycle', 'Полный цикл'),
      sharedfirst: t(
        'First unsubscribe with a reader at node 6',
        'Первая отписка при читателе на 6-м узле',
      ),
    },
  },
  {
    title: t('Heap per chain', 'Память на цепочку'),
    unit: bytes,
    rows: {
      chainactive: t('Subscribed', 'При подписке'),
      chaindetached: t('After unsubscribe', 'После отписки'),
      chainagain: t('Resubscribed', 'После повторной подписки'),
      chaindestroyed: t(
        'After source destruction',
        'После уничтожения источника',
      ),
    },
  },
  {
    title: t('Heap per numeric atom', 'Память на числовой атом'),
    unit: bytes,
    rows: {
      bare: t('New', 'После создания'),
      subscribed: t('One subscriber', 'С одним подписчиком'),
      unsubscribed: t('After unsubscribe', 'После отписки'),
      destroyed: t('After destruction', 'После уничтожения'),
    },
  },
];
</script>

<template>
  <section v-for="table in tables" :key="table.title">
    <h3>{{ table.title }}, {{ table.unit }}</h3>
    <HeatLegend />
    <div class="scroll" tabindex="0" role="region" :aria-label="table.title">
      <table>
        <thead>
          <tr>
            <th scope="col">{{ t('Stage', 'Этап') }}</th>
            <th scope="col">2.1.0</th><th scope="col">2.0.0</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(label, key) in table.rows" :key="key">
            <th scope="row">{{ label }}</th>
            <HeatCell v-for="(value, i) in lifecycle[host][key]" :key="i" :index="i"
              :values="lifecycle[host][key]" :divisor="table.divisor" :digits="table.digits ?? 1" />
          </tr>
        </tbody>
      </table>
    </div>
    <p class="note" v-if="table.divisor">
      {{ t('With a zero minimum, all zeros share the best color. Positive amounts use the last color.',
      'При нулевом минимуме все нули отмечены как лучший результат. Положительные значения получают последний цвет шкалы.') }}
    </p>
  </section>
</template>
