<script setup>
import { computed } from 'vue';
import { band, heatmap, useLabels } from './metrics.mjs';

const props = defineProps({
  values: Array,
  index: Number,
  digits: Number,
  divisor: { type: Number, default: 1 },
});
const { number } = useLabels();
const value = computed(() => props.values[props.index]);
const shade = computed(() => band(props.values, value.value));
</script>

<template>
  <td :class="{ best: shade === 0 }" :style="{ backgroundColor: heatmap.colors[shade] }"
    :title="String(value / divisor)" :data-value="value">
    {{ number(value / divisor, digits ?? (value < 1 ? 5 : 3)) }}
  </td>
</template>
