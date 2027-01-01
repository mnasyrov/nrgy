import { useData } from 'vitepress';
import { data } from './results.data.mjs';

export const { builds, heatmap, lifecycle, series } = data;
export const baseline = builds.findIndex((b) => b.id === 'nrgy20');
export const current = builds.findIndex((b) => b.id === 'nrgy21');
export const modes = { stock: 'Stock', explicit: 'Explicit' };
export const hosts = { mac: 'Mac', fedora: 'Fedora' };
export const groups = {
  kairo: 'Kairo',
  mol: 'Mol',
  s: 'S',
  dynamic: 'Dynamic',
  cellx: 'CellX',
};
export const matrixOrder = builds.map((_, i) => i);

export function useLabels() {
  const { lang } = useData();
  const t = (en, ru) => (lang.value.startsWith('ru') ? ru : en);
  const number = (value, digits = 3) =>
    value.toFixed(digits).replace('.', t('.', ','));
  const signed = (value, digits) =>
    (value < 0 ? '−' : value > 0 ? '+' : '') + number(Math.abs(value), digits);
  const percent = (a, b) => signed(100 * (b / a - 1), 2) + ' %';
  const ms = t('ms', 'мс');
  const mib = t('MiB', 'МиБ');
  return { t, number, signed, percent, ms, mib };
}

// Pass the entire comparison, including columns hidden by the current view.
export function band(values, value) {
  const min = Math.min(...values);
  if (value === min) return 0;
  const ratio = value / min;
  if (ratio < heatmap.minimumBelow) return 0;
  return (
    1 + heatmap.upperBounds.filter((threshold) => ratio > threshold).length
  );
}
