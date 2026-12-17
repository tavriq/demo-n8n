'use strict';
// node scripts/measure_priority.js [--json]. Повтор 200 ответов через loopback,
// без ключей и обращений к провайдеру. n8n CLI сверяется отдельно.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { loadWorkflow, runCore, modelView } = require('../tests/local_core.js');
const { answerGateway, baselineWorkflow, makeParser, summarize, outcome } = require('./measure_holdout.js');
const dir = path.join(__dirname, '../evals/priority-200');
const hash = v => createHash('sha256').update(v).digest('hex');
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
const route = v => v.needs_human || v.urgency === 'high' ? 'manager' : 'queue';

function lockedRows(file, expected) {
  const s = read(file);
  assert.equal(hash(s), expected, 'Проверьте контрольную сумму ' + file);
  return s.trim().split('\n').map(l => JSON.parse(l));
}
function loadInputs() {
  const info = JSON.parse(read('session.json'));
  assert.equal(info.model, 'openai/gpt-5.6-terra');
  assert.equal(info.base, hash(baselineWorkflow()));
  assert(info.collectedFrom < info.ruleFreeze && info.ruleFreeze < info.blindFrom && info.blindFrom < info.collectedTo);
  const datasets = [
    ['main', '../holdout-100/cases.jsonl', 100],
    ['time', '../holdout-100/time-check-40/cases.jsonl', 40],
    ['blind', 'blind-60/cases.jsonl', 60],
  ];
  const cases = datasets.flatMap(([group, file, n]) => {
    const rows = lockedRows(file, info[group]);
    assert.equal(rows.length, n);
    return rows.map(c => ({ ...c, group }));
  });
  const bank = lockedRows('answers.jsonl', info.answers);
  assert.equal(new Set(cases.map(c => c.id)).size, 200);
  assert.equal(new Set(cases.map(c => modelView(c.text))).size, 200);
  assert.deepEqual(bank.map(r => r.id), cases.map(c => c.id));
  const parse = makeParser();
  let requests = 0, input = 0, output = 0;
  for (const { id, attempts, extra } of bank) {
    // Одна дополнительная выдача во время паузы входит только в расход.
    assert.equal(attempts.length, 1);
    assert.equal(!!extra, id === 'u030');
    for (const a of extra ? [...attempts, extra] : attempts) {
      assert.equal(a.model, info.model);
      assert.equal(a.finish, 'stop');
      assert.ok(parse(a), id);
      for (const n of [a.input, a.output]) assert(Number.isSafeInteger(n) && n > 0);
      requests++;
      input += a.input;
      output += a.output;
    }
  }
  assert.deepEqual([requests, input, output], [info.requests, info.input, info.output]);
  return { cases, bank, info };
}

// Синтетическая поломка. Игнорируем именно два поля, которые определяют
// адресата. Тексты, категория и остальные поля те же. Это НЕ ответ провайдера.
function neutralized(bank) {
  return bank.map(({ id, attempts }) => ({
    id, attempts: attempts.map(a => ({
      ...a, input: 0, output: 0, content: JSON.stringify({
        ...JSON.parse(a.content), needs_human: false, urgency: 'normal',
      }),
    })),
  }));
}

async function replay(wf, cases, bank, model) {
  const gateway = answerGateway(bank, model);
  const table = [], runs = [], parse = makeParser();
  try {
    const env = await gateway.start();
    for (const { id, text } of cases) {
      const row = bank[runs.length];
      assert.equal(row.id, id);
      const run = await runCore(text, { table, env, wf });
      const { result, mode, meta } = run.json.response;
      assert.equal(run.json.http_status, 200);
      assert.equal(mode, 'llm');
      assert.equal(meta.attempts, 1);
      const raw = run.out['Проверка ответа #1'][0].json.triage;
      assert.deepEqual(structuredClone(raw), parse(row.attempts[0]), id);
      assert.equal(meta.trace.route.to, route(result));
      assert.equal(meta.trace.route.telegram, 'в демо выключен');
      assert.equal(table.length, runs.length + 1);
      assert.equal(table.at(-1).urgency, result.urgency);
      assert.equal(table.at(-1).needs_human, result.needs_human);
      runs.push({ id, raw, result, route: meta.trace.route });
    }
    gateway.verify();
  } finally { await gateway.stop(); }
  return runs;
}

function stats(rows, key) {
  const s = summarize(rows, key);
  assert.equal(s.total, s.hit + s.miss + s.clear + s.extra);
  assert.equal(s.valid, s.total);
  const wrongHigh = rows.filter(r => r.expected.urgency !== 'high' && r[key].urgency === 'high').length;
  return { n: s.total, urgent: s.urgent, high: s.urgentRecognized, urgentMiss: s.urgentMiss, wrongHigh,
    required: s.hit + s.miss, hit: s.hit, miss: s.miss, extra: s.extra, correct: s.hit + s.clear };
}
const columns = ['model', 'before', 'after', 'brokenBefore', 'brokenAfter'];
async function measurePriority() {
  const { cases, bank, info } = loadInputs();
  const base = JSON.parse(baselineWorkflow()), current = loadWorkflow(), broken = neutralized(bank);
  const before = await replay(base, cases, bank, info.model);
  const after = await replay(current, cases, bank, info.model);
  const brokenBefore = await replay(base, cases, broken, info.model);
  const brokenAfter = await replay(current, cases, broken, info.model);
  const rows = cases.map(({ id, text, expected, group }, i) => {
    assert.deepEqual(before[i].raw, after[i].raw, id);
    assert.deepEqual(brokenBefore[i].raw, brokenAfter[i].raw, id);
    return { id, group, text, expected, model: before[i].raw, before: before[i].result, after: after[i].result,
      brokenBefore: brokenBefore[i].result, brokenAfter: brokenAfter[i].result,
      routes: { before: before[i].route, after: after[i].route, brokenAfter: brokenAfter[i].route } };
  });
  const report = {};
  for (const k of ['main', 'time', 'blind', 'total']) {
    const part = rows.filter(r => k === 'total' || r.group === k);
    report[k] = Object.fromEntries(columns.map(v => [v, stats(part, v)]));
  }
  const workflow = hash(fs.readFileSync(path.join(__dirname, '../workflows/triage-core.json')));
  return { info, workflow, report, rows };
}
function markdown({ info, workflow, report, rows }) {
  const names = { model: 'Только модель', before: 'Прежние правила', after: 'Новые правила',
    brokenBefore: 'Сбой, прежде', brokenAfter: 'Сбой, теперь' };
  const out = ['# Маршрут и срочность на 200 вымышленных заявках', '',
    'Сеанс 17 декабря 2026 года. Через Timeweb AI получены ответы ' + info.model + '. Для обеих версий правил использованы одни и те же первые ответы.',
    'Во время локальной паузы сработал один тайм-аут. Повтор u030 учтён только в расходе. Оба ответа валидны.',
    'Всего ' + info.requests + ' запросов, ' + info.input + ' токенов на входе и ' + info.output + ' на выходе.',
    '', 'База ' + info.base + '.', 'Версия перед первым прогоном на 60 новых письмах ' + info.candidate + '.',
    'Проверяемая версия ' + workflow + '.', '',
    'Итоги ниже получены после настройки на примерах. [Отдельно приведены первые результаты](README.md) до исправлений на новых наборах.', '',
    'В строках «Сбой» мы намеренно подставили обычную срочность и выключили флаг ручной проверки у всех ответов. Это отдельный тест защиты от ошибки.',
    '', 'Менеджеру полагается письмо с высокой срочностью или флагом проверки. Отдельно считаем ошибку маршрута и ошибку приоритета. Менеджер может получить письмо без высокой метки. Лишнее повышение и лишняя отправка тоже не всегда совпадают.'];
  for (const [k, title] of Object.entries({ main: 'Первые 100', time: '40 про сроки', blind: '60 новых', total: 'Все 200' })) {
    out.push('', '## ' + title, '', '| Вариант | Срочные с высокой меткой | Срочные в общей очереди | Лишних высоких меток | У менеджера по делу | Лишних проверок | Верный маршрут |', '|---|---:|---:|---:|---:|---:|---:|');
    for (const c of columns) {
      const x = report[k][c];
      out.push('| ' + [names[c], x.high + '/' + x.urgent, x.urgentMiss, x.wrongHigh,
        x.hit + '/' + x.required, x.extra, x.correct + '/' + x.n].join(' | ') + ' |');
    }
  }
  const ids = fn => rows.filter(fn).map(r => r.id).join(', ') || 'нет';
  out.push('', '## Ошибки на сохранённых ответах Terra', '',
    '- Пропуски срочных в маршруте — ' + ids(r => r.expected.urgency === 'high' && route(r.after) !== 'manager') + '.',
    '- Пропущен высокий приоритет — ' + ids(r => r.expected.urgency === 'high' && r.after.urgency !== 'high') + '.',
    '- Лишний высокий приоритет — ' + ids(r => r.expected.urgency !== 'high' && r.after.urgency === 'high') + '.',
    '- Все пропуски менеджера — ' + ids(r => outcome(r.expected, r.after).decision === 'miss') + '.',
    '- Лишние проверки — ' + ids(r => outcome(r.expected, r.after).decision === 'extra') + '.',
    '- Изменился маршрут — ' + ids(r => route(r.before) !== route(r.after)) + '.',
    '- Изменился приоритет — ' + ids(r => r.before.urgency !== r.after.urgency) + '.',
    '', '## Что осталось при искусственном сбое', '',
    '- Срочное осталось в общей очереди — ' + ids(r => r.expected.urgency === 'high' && route(r.brokenAfter) !== 'manager') + '.',
    '- Нет высокой метки — ' + ids(r => r.expected.urgency === 'high' && r.brokenAfter.urgency !== 'high') + '.',
    '- Лишняя высокая метка — ' + ids(r => r.expected.urgency !== 'high' && r.brokenAfter.urgency === 'high') + '.');
  return out.join('\n') + '\n';
}
if (require.main === module) {
  measurePriority().then(out => process.stdout.write(process.argv.includes('--json')
    ? JSON.stringify(out, null, 2) + '\n' : markdown(out))).catch(e => { console.error(e); process.exitCode = 1; });
}
module.exports = { loadInputs, neutralized, replay, stats, measurePriority, markdown };
