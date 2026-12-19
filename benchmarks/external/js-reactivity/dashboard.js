const byId = (id) => document.getElementById(id);
const data = JSON.parse(byId('data').textContent);
const { engines, suites, rows, manifest } = data;
const names = {
  kairo: 'Kairo',
  mol: '$mol',
  s: 'S.js',
  cellx: 'CellX',
  dynamic: 'Dynamic',
};
const date = data.started.slice(0, 10);
const environment = [
  data.cpu,
  'Node.js ' + data.node,
  data.mode,
  ...(data.stress ? ['stress'] : []),
  data.repeats + ' samples per case',
].join(' · ');

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

const time = (ms) => ms.toFixed(ms < 1 ? 4 : 2);
const relative = (ratio) => ratio.toFixed(2) + '×';
const effect = (ratio) => (ratio === 1 ? '' : ratio < 1 ? 'good' : 'bad');
const samples = (value) =>
  value.samples.map((n) => n.toFixed(4)).join(' / ') + ' ms';
const labels = engines.map((e) => e.label);
const indexes = engines.map((_, i) => i);

function drawGroups(candidate, base) {
  byId('summary').textContent =
    labels[candidate] + ' relative to ' + labels[base];
  const chart = byId('chart');
  chart.replaceChildren();
  const groups = suites.map((suite) => {
    const cases = rows.filter((row) => row.suite === suite);
    const logRatio =
      cases.reduce(
        (sum, { values }) =>
          sum + Math.log(values[candidate].ms / values[base].ms),
        0,
      ) / cases.length;
    return { suite, count: cases.length, logRatio };
  });
  const scale =
    48 /
    Math.max(Math.log(1.2), ...groups.map((group) => Math.abs(group.logRatio)));
  for (const { suite, count, logRatio } of groups) {
    const mark = node('div', '', 'mark');
    const track = node('div', '', 'track');
    const ratio = Math.exp(logRatio);
    const bar = node('div', '', 'bar ' + effect(ratio));
    bar.style.left = 50 + Math.min(0, logRatio) * scale + '%';
    bar.style.width = Math.abs(logRatio) * scale + '%';
    track.append(bar);
    mark.append(
      node('span', names[suite] + ' · ' + count),
      track,
      node('span', relative(ratio), 'val ' + effect(ratio)),
    );
    chart.append(mark);
  }
}

function drawCase(candidate, base) {
  const { values } = rows[byId('which').selectedIndex];
  const baseline = values[base].ms;
  const spread = values.flatMap((v) => [
    Math.abs(Math.log(v.min / baseline)),
    Math.abs(Math.log(v.max / baseline)),
  ]);
  const scale = 47 / Math.max(Math.log(1.2), ...spread);
  const position = (ms) => 50 + Math.log(ms / baseline) * scale;
  const chart = byId('profiles');
  chart.replaceChildren();
  byId('axis').textContent =
    'Center at 1× (' +
    labels[base] +
    '). Dots show medians and lines span the observed range on a logarithmic scale.';
  values.forEach((value, index) => {
    const ratio = value.ms / baseline;
    const mark = node('div', '', 'mark');
    const track = node('div', '', 'track ' + effect(ratio));
    const line = node('span', '', 'whisker');
    const dot = node('span', '', 'dot');
    line.style.left = position(value.min) + '%';
    line.style.width = position(value.max) - position(value.min) + '%';
    dot.style.left = position(value.ms) + '%';
    track.append(line, dot);
    const label = node('span', labels[index]);
    if (index === candidate || index === base) label.style.fontWeight = 750;
    mark.append(
      label,
      track,
      node('span', time(value.ms) + ' ms', 'val'),
      node('span', relative(ratio), 'val ' + effect(ratio)),
    );
    mark.title = samples(value);
    chart.append(mark);
  });
}

const shortNames = {
  '@pravosleva/reactive-engine': 'Reactive Engine',
  '@vue/reactivity': 'Vue reactivity',
  '@tldraw/state': 'tldraw state',
  '@amadeus-it-group/tansu': 'Tansu',
  'TC39 Signals Polyfill': 'TC39 polyfill',
  '@angular/signals': 'Angular',
  'Preact Signals': 'Preact',
  'Svelte v5': 'Svelte',
};

function drawTable(table, visible, columns, candidate, base, print) {
  table.replaceChildren();
  const header = table.createTHead().insertRow();
  header.append(node('th', 'Case'));
  for (const index of columns) {
    const { name, label, version } = engines[index];
    const heading = node(
      'th',
      print ? shortNames[name] || name : label,
      index === base ? 'base' : index === candidate ? 'focus' : '',
    );
    if (print) heading.append(node('small', version));
    header.append(heading);
  }
  const body = table.createTBody();
  let suite;
  const mode = print ? 'time' : byId('units').value;
  for (const row of visible) {
    if (suite !== row.suite) {
      suite = row.suite;
      const group = body.insertRow();
      group.className = print ? 'grp' : 'group';
      const title = node('th', names[suite]);
      group.append(title);
      if (print) title.colSpan = columns.length + 1;
      else group.insertCell().colSpan = columns.length;
    }
    const tr = body.insertRow();
    const heading = node('th');
    if (print) heading.textContent = row.test;
    else {
      const button = node('button', row.test, 'case');
      button.title = 'Compare all builds in this case';
      button.onclick = () => {
        byId('which').selectedIndex = rows.indexOf(row);
        drawCase(candidate, base);
        byId('percase').open = true;
        byId('percase').scrollIntoView({ block: 'start' });
        byId('which').focus({ preventScroll: true });
      };
      heading.append(button);
    }
    tr.append(heading);
    for (const index of columns) {
      const value = row.values[index];
      const ratio = value.ms / row.values[base].ms;
      const cell = node(
        'td',
        mode === 'ratio' ? relative(ratio) : time(value.ms),
      );
      if (mode === 'range')
        cell.append(node('small', time(value.min) + ' – ' + time(value.max)));
      cell.title = samples(value) + ' · ' + relative(ratio);
      const alpha = Math.min(0.35, Math.abs(Math.log2(ratio)) * 0.32);
      const rgb = ratio < 1 ? '24,179,150' : '237,141,67';
      cell.style.background =
        index === base ? '#e9f1f8' : 'rgba(' + rgb + ',' + alpha + ')';
      if (index === candidate) cell.style.fontWeight = 700;
      tr.append(cell);
    }
  }
  if (!visible.length) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = columns.length + 1;
    empty.textContent = 'No matching cases.';
  }
}

function printSheet(visible, columns, candidate, base) {
  const top = node('header');
  top.append(
    node('span', 'Nrgy.js / js-reactivity-benchmark'),
    node('span', 'Local run / ' + date),
  );
  const subtitle =
    'Median · ' +
    environment +
    ' · transitive-bullshit ' +
    manifest.commit.slice(0, 7);
  const table = node('table');
  drawTable(table, visible, columns, candidate, base, true);
  const footer = node('footer', 'Baseline · ' + labels[base] + ' / ');
  footer.append(
    node('strong', 'Less time', 'good'),
    node('span', ' / '),
    node('strong', 'More time', 'bad'),
  );
  footer.append(
    node(
      'p',
      'Work varies between cases. Compare times within a row. See the HTML and JSON files for measured ranges and raw samples.',
    ),
  );
  byId('printSheet').replaceChildren(
    top,
    node('h1', 'Execution time by case, ms'),
    node('p', subtitle),
    table,
    footer,
  );
}

function downloadCsv(visible, columns) {
  const matrix = [
    ['suite', 'case', ...columns.map((index) => labels[index])],
    ...visible.map((row) => [
      row.suite,
      row.test,
      ...columns.map((index) => Number(row.values[index].ms.toFixed(6))),
    ]),
  ];
  const quote = (value) => '"' + String(value).replaceAll('"', '""') + '"';
  const contents = matrix.map((line) => line.map(quote).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF', contents, '\r\n'], {
    type: 'text/csv;charset=utf-8',
  });
  const anchor = node('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = 'nrgy-ms.csv';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
}

function render() {
  const candidate = byId('first').selectedIndex;
  const base = byId('base').selectedIndex;
  const columns = [
    ...new Set([
      base,
      candidate,
      ...(byId('pair').value === 'all' ? indexes : []),
    ]),
  ];
  const suite = byId('scope').value;
  const query = byId('query').value.toLowerCase().trim();
  const visible = rows.filter(
    (row) =>
      (!suite || row.suite === suite) && row.test.toLowerCase().includes(query),
  );
  drawGroups(candidate, base);
  drawCase(candidate, base);
  drawTable(byId('grid'), visible, columns, candidate, base, false);
  printSheet(visible, columns, candidate, base);
  byId('count').textContent =
    'Cases · ' + visible.length + ' of ' + rows.length;
  byId('print').disabled = byId('export').disabled = visible.length === 0;
  byId('export').onclick = () => downloadCsv(visible, columns);
}

byId('intro').textContent =
  date + ' · ' + environment + ' · Builds ' + engines.length;
byId('meta').textContent = JSON.stringify(manifest, null, 2);
for (const label of labels) {
  byId('first').add(new Option(label));
  byId('base').add(new Option(label));
}
byId('first').selectedIndex = Math.min(engines.length - 1, 1);
if (engines.length === 1) {
  byId('comparison').hidden = true;
  byId('pair').hidden = true;
  byId('units').options[1].remove();
}
byId('scope').add(new Option('All suites', ''));
for (const suite of suites) byId('scope').add(new Option(names[suite], suite));
for (const row of rows)
  byId('which').add(new Option(names[row.suite] + ' · ' + row.test));
for (const id of ['scope', 'base', 'first', 'query', 'units', 'pair', 'which'])
  byId(id).addEventListener('input', render);
for (const id of ['base', 'scope', 'which']) byId(id).selectedIndex = 0;
byId('print').onclick = () => window.print();
render();
