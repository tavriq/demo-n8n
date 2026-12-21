'use strict';
// node scripts/measure_deadlines.js [--json]
// Проверка идеи после основного замера. Не меняет рабочий процесс или историю.
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');
const { modelView } = require('../tests/local_core.js');
const { measure, loadData } = require('./measure_holdout.js');
const { reviewDeadline } = require('./review_deadlines.js');
const file = path.join(__dirname, 'review_deadlines.js');
const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
const needs = (r) => r.needs_human || r.urgency === 'high';

function tally(rows, key) {
  const count = (test) => rows.filter(test).length;
  const total = rows.length;
  const urgent = count((r) => r.urgent);
  const urgentMiss = count((r) => r.urgent && !r[key]);
  const required = count((r) => r.expected);
  const hit = count((r) => r.expected && r[key]);
  const extra = count((r) => !r.expected && r[key]);
  return { total, urgent, urgentMiss, required, hit, miss: required - hit, extra,
    manual: hit + extra, correct: hit + total - required - extra };
}

async function analyze(control) {
  const { cases, session } = loadData(control);
  if (control) assert.equal(hash, session.candidate, 'Правило изменено после фиксации');
  const results = await measure(control);
  const rows = cases.map((c, i) => {
    const { id, routing, after } = results.rows[i];
    assert.equal(id, c.id);
    // В правило не передаются ID, эталон, причина разметки и исходные контакты.
    const cause = reviewDeadline(modelView(c.text), routing.to, after.category);
    const previous = routing.to === 'manager';
    return { id, cause, previous, proposal: previous || cause !== null,
      expected: needs(c.expected), urgent: c.expected.urgency === 'high' };
  });
  const a = tally(rows, 'previous'), b = tally(rows, 'proposal');
  assert.equal(a.hit, results.summary.after.hit);
  assert.equal(a.extra, results.summary.after.extra);
  assert.equal(a.urgentMiss, results.summary.after.urgentMiss);
  assert.equal(rows.filter((r) => r.previous && !r.proposal).length, 0);
  return { cases: session.cases, answers: session.answers, workflow: session.workflow,
    previous: a, proposal: b, rows };
}

async function audit() {
  const [discovery, control] = [loadData(false), loadData(true)];
  const all = [...discovery.cases, ...control.cases];
  assert.equal(new Set(all.map((c) => modelView(c.text))).size, 140);
  assert.equal(new Set(all.map((c) => c.id)).size, 140);
  for (const k of ['model', 'revision', 'weightsSHA256', 'workflow', 'temperature',
    'formatSuffix', 'maxTokens', 'packages', 'seed']) {
    assert.deepEqual(discovery.session[k], control.session[k], 'Разные условия ' + k);
  }
  return { candidate: hash, original: await analyze(false), separate: await analyze(true) };
}

function markdown(result) {
  const lines = [
    '# Отдельная проверка срочности',
    '',
    'После разбора ошибок на первых 100 заявках проверили идею. Если в общей очереди осталось письмо с признаками простоя или срочного срока, передать его на ручную проверку. Уже назначенные проверки сохраняются. Поля модели и рабочий процесс не меняются.',
    '',
    'Первый набор помог выбрать правило. На нём видно, какие ошибки оно закрывает. Для контроля составлены 40 новых вымышленных заявок, половина специально срочные. К моменту запуска на них код был зафиксирован. Числа двух наборов складывать нельзя.',
    '',
    '| Набор и вариант | Срочные в общей очереди | Нужные в очереди менеджера | Лишние в очереди менеджера | Всего проверок |',
    '|---|---:|---:|---:|---:|',
  ];
  for (const [k, label] of [['original', 'Разбор первых 100'], ['separate', 'Контрольные 40']]) {
    const group = result[k];
    for (const [key, name] of [['previous', 'исходный'], ['proposal', 'с доп. проверкой']]) {
      const t = group[key];
      lines.push('| ' + [label + ', ' + name, t.urgentMiss + ' из ' + t.urgent, t.hit + ' из ' + t.required,
        t.extra + ' из ' + (t.total - t.required), t.manual].join(' | ') + ' |');
    }
  }
  lines.push('', '## Изменившиеся маршруты и остаточные пропуски срочных писем', '',
    '| ID | Итог | Основание |', '|---|---|---|');
  const reasons = { interruption: 'простой или авария', halt: 'остановка работы', explicit: 'срочная просьба', deadline: 'срок сегодня' };
  for (const r of [...result.original.rows, ...result.separate.rows]) {
    if (!r.cause && !(r.urgent && !r.proposal)) continue;
    const desc = !r.cause ? 'срочная заявка осталась в общей очереди' :
      !r.expected ? 'добавлена лишняя проверка' : r.urgent ? 'найдена срочная заявка' : 'найдена заявка для менеджера';
    lines.push('| ' + [r.id, desc, reasons[r.cause] || 'нет совпадения'].join(' | ') + ' |');
  }
  lines.push('', 'Здесь проверяется маршрут. Поле срочности остаётся прежним. В нодах n8n дополнительная проверка не включена. Условия и команда описаны в [инструкции](README.md).', '');
  return lines.join('\n');
}

if (require.main === module) {
  audit().then((out) => process.stdout.write(process.argv.includes('--json') ?
    JSON.stringify(out, null, 2) + '\n' : markdown(out))).catch((e) => { console.error(e); process.exitCode = 1; });
}
module.exports = { tally, audit, markdown };
