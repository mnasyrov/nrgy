<script setup>
import { heatmap, useLabels } from './metrics.mjs';

const { t } = useLabels();
const labels = [
  t('Lowest', 'Минимум'),
  t('≤ 1.25×', '≤ 1,25×'),
  '≤ 2×',
  '≤ 4×',
  '≤ 8×',
  '> 8×',
];
</script>

<template>
  <div class="scale">
    <span v-for="(label, i) in labels" :key="i" :class="{ best: !i }"
      :style="{ backgroundColor: heatmap.colors[i] }">{{ label }}</span>
  </div>
</template>
