'use strict';
// node scripts/measure_holdout.js [--json]
// Локальный повтор. Эталон читается для оценки. Классификатор получает только текст.
// Для каждого HTTP-запроса, включая повтор, сверяем всю схему, промпт и параметры.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { modelView, runCore } = require('../tests/local_core.js');
const root = path.join(__dirname, '..');
const dir = path.join(root, 'evals', 'holdout-100');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const sortKeys = (v) => {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
};
const fingerprint = (body) => hash(JSON.stringify(sortKeys(body)));
const route = (v) => (v.needs_human || v.urgency === 'high' ? 'manager' : 'queue');
const list = (v) => Array.isArray(v) ? v : [v];
const city = (v) => v == null ? null : v.toLowerCase().replace(/ё/g, 'е').trim();
const fields = ['category', 'urgency', 'needs_human', 'city', 'budget_rub'];

// Независимо читаем записанный ответ тем же валидатором до исправлений.
// Так проверяем, что последующие ноды не изменили исходные поля по ссылке.
function makeParser() {
  const ctx = vm.createContext({});
  for (const lib of ['pii', 'triage']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'src/lib', lib + '.js'), 'utf8'), ctx);
  }
  const parse = vm.runInContext('parseLlmResponse', ctx);
  return (a) => {
    const reply = parse({ statusCode: 200, body: {
      choices: [{ message: { content: a.content }, finish_reason: a.finish }],
    } });
    return reply.ok ? structuredClone(reply.value) : null;
  };
}

// Историческая таблица относится к конкретному графу, включая код обработки ответа.
// Не подменяем его новыми правилами и не требуем Git при локальном повторе.
function baselineWorkflow() {
  const b = fs.readFileSync(path.join(root, 'evals/fixtures/triage-core-2026-11-02.json'));
  assert.equal(hash(b), 'f1e2550fee63d6f507e8abc4911ef7f9936bb3c32075bedbf6789ce4446f2797');
  return b;
}

function loadData(control = false) {
  const folder = control ? path.join(dir, 'time-check-40') : dir;
  const session = JSON.parse(fs.readFileSync(path.join(folder, 'session.json'), 'utf8'));
  const load = (name, expected) => {
    const file = fs.readFileSync(path.join(folder, name), 'utf8');
    assert.equal(hash(file), expected, 'Не совпал SHA-256 файла ' + name);
    return file.trim().split('\n').map((line) => JSON.parse(line));
  };
  const cases = load('cases.jsonl', session.cases);
  const responses = load('answers.jsonl', session.answers);
  assert.equal(hash(baselineWorkflow()), session.workflow,
    'Запись сделана на другой версии дерева узлов');
  assert.equal(cases.length, control ? 40 : 100);
  assert.equal(responses.length, cases.length);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.equal(new Set(cases.map((c) => modelView(c.text))).size, cases.length);
  cases.forEach((c, i) => {
    const r = responses[i];
    assert.equal(r.id, c.id);
    assert.ok(r.attempts.length === 1 || r.attempts.length === 2);
    assert.deepEqual(Object.keys(c.expected).sort(), fields.slice().sort());
  });
  assert.equal(session.requests, responses.reduce((n, r) => n + r.attempts.length, 0));
  return { cases, responses, session };
}

function answerGateway(responses, model) {
  const bank = new Map(), used = new Set(), problems = [];
  for (const { id, attempts } of responses) {
    for (const item of attempts) {
      assert.match(item.key, /^[a-f0-9]{64}$/);
      assert(!bank.has(item.key), 'Дублирующийся запрос ' + id);
      bank.set(item.key, item);
    }
  }
  const server = http.createServer((req, res) => {
    let chunks = '';
    req.setEncoding('utf8');
    req.on('data', (data) => {
      if (chunks.length + data.length > 65536) req.destroy();
      else chunks += data;
    });
    req.on('end', () => {
      try {
        assert.equal(req.method, 'POST');
        assert.equal(req.url, '/v1/chat/completions');
        const key = fingerprint(JSON.parse(chunks));
        const item = bank.get(key);
        assert(item, 'У запроса нет записи');
        assert(!used.has(key), 'Запрос получен повторно');
        used.add(key);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          model,
          choices: [{ message: { role: 'assistant', content: item.content }, finish_reason: item.finish }],
          usage: { prompt_tokens: item.input, completion_tokens: item.output, total_tokens: item.input + item.output },
        }));
      } catch (e) {
        problems.push(e.message);
        res.writeHead(400);
        res.end('{}');
      }
    });
  });
  return {
    async start() {
      await new Promise((ok, fail) => {
        server.once('error', fail);
        server.listen(0, '127.0.0.1', ok);
      });
      return { LLM_MODEL: model, LLM_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
        LLM_API_KEY: 'offline-replay' };
    },
    verify() {
      assert.deepEqual(problems, []);
      assert.equal(used.size, bank.size, 'Ядро не использовало все ответы');
    },
    async stop() {
      if (server.listening) await new Promise((ok) => server.close(ok));
    },
  };
}

function outcome(expected, got) {
  if (got == null) return { matches: {}, decision: 'no_model' };
  const matches = {
    primary: got.category === list(expected.category)[0],
    category: list(expected.category).includes(got.category),
    urgency: got.urgency === expected.urgency,
    needs_human: got.needs_human === expected.needs_human,
    city: city(got.city) === city(expected.city),
    budget_rub: got.budget_rub === expected.budget_rub,
  };
  const actual = route(got);
  const wanted = route(expected);
  const decision = wanted === 'manager' ? (actual === wanted ? 'hit' : 'miss') :
    (actual === wanted ? 'clear' : 'extra');
  return { matches, decision, actual };
}

function summarize(rows, column) {
  const scored = rows.map((r) => ({ expected: r.expected, got: r[column], ...outcome(r.expected, r[column]) }));
  const count = (test) => scored.filter(test).length;
  const stats = { total: rows.length, valid: count((r) => r.got != null) };
  for (const name of ['hit', 'miss', 'clear', 'extra', 'no_model']) {
    stats[name] = count((r) => r.decision === name);
  }
  for (const key of ['primary', ...fields]) stats[key] = count((r) => r.matches[key]);
  for (const key of ['city', 'budget_rub']) {
    stats[key + '_present'] = count((r) => r.expected[key] !== null);
    stats[key + '_found'] = count((r) => r.expected[key] !== null && r.matches[key]);
    stats[key + '_extra'] = count((r) => r.expected[key] === null && r.got && r.got[key] !== null);
  }
  stats.exact = count((r) => fields.every((k) => r.matches[k]));
  stats.all_primary = count((r) => r.matches.primary && fields.every((k) => r.matches[k]));
  stats.no_model_required = count((r) => r.decision === 'no_model' && route(r.expected) === 'manager');
  stats.no_model_optional = stats.no_model - stats.no_model_required;
  stats.urgent = count((r) => r.expected.urgency === 'high');
  stats.urgentMiss = count((r) => r.expected.urgency === 'high' && r.decision === 'miss');
  stats.urgentNoModel = count((r) => r.expected.urgency === 'high' && r.decision === 'no_model');
  stats.urgentRecognized = count((r) => r.expected.urgency === 'high' && r.got && r.got.urgency === 'high');
  return stats;
}

async function measure(control = false) {
  const { cases, responses, session } = loadData(control);
  const wf = JSON.parse(baselineWorkflow());
  const parse = makeParser();
  const gateway = answerGateway(responses, session.model.split('/').pop());
  const rows = [], llmTable = [], mockTable = [];
  try {
    const env = await gateway.start();
    for (let i = 0; i < cases.length; i++) {
      const { id, text, expected } = cases[i];
      const plain = await runCore(text, { table: mockTable, wf });
      const run = await runCore(text, { table: llmTable, env, wf });
      for (const one of [plain, run]) {
        assert.equal(one.json.http_status, 200);
        const { result, meta } = one.json.response;
        assert.equal(meta.trace.route.to, route(result));
        assert.equal(meta.trace.route.telegram, 'в демо выключен');
      }
      const { mode, result, meta } = run.json.response;
      assert.equal(plain.json.response.mode, 'mock');
      assert.ok(['llm', 'llm_fallback'].includes(mode));
      assert.equal(meta.attempts, responses[i].attempts.length);
      const raw = run.out['Проверка ответа #' + meta.attempts][0].json;
      const before = mode === 'llm' ? raw.triage : null;
      assert.equal(!!before, mode === 'llm');
      const attempts = responses[i].attempts;
      if (attempts.length > 1) assert.equal(parse(attempts[0]), null);
      assert.deepEqual(structuredClone(before), parse(attempts.at(-1)), 'Поля до правил отличаются от записи ' + id);
      rows.push({ id, expected, before, after: result, mock: plain.json.response.result,
        checks: meta.trace.route.checks, fixes: meta.trace.route.fixes,
        routing: meta.trace.route, keywordRouting: plain.json.response.meta.trace.route, warnings: meta.trace.check.warnings,
        attempts: meta.attempts, masked: meta.pii_masked });
    }
    gateway.verify();
    assert.equal(llmTable.length, cases.length);
    assert.equal(mockTable.length, cases.length);
  } finally { await gateway.stop(); }
  const summary = Object.fromEntries(['before', 'after', 'mock'].map((k) => [k, summarize(rows, k)]));
  const required = cases.filter((c) => route(c.expected) === 'manager').length;
  if (!control) assert.equal(required, 40);
  else assert.equal(summary.after.urgent, 20);
  for (const [k, s] of Object.entries(summary)) {
    assert.equal(s.hit + s.miss + s.no_model_required, required, k);
    assert.equal(s.extra + s.clear + s.no_model_optional, cases.length - required, k);
  }
  const retries = rows.filter((r) => r.attempts > 1).map((r) => r.id);
  return { model: session.model, cases: session.cases, workflow: session.workflow, answers: session.answers, retries, summary, rows };
}

function markdown(report) {
  const { summary: { before, after, mock }, rows } = report;
  const show = (name, fn) => '| ' + name + ' | ' + [before, after, mock].map(fn).join(' | ') + ' |';
  const lines = [
    '# Проверка на 100 новых заявках',
    '',
    'Синтетические тексты. Эталон зафиксирован до прогона. Модель ' + report.model + '.',
    'Сравниваем три способа распределить письма. В двух последних вариантах действуют одинаковые правила. Все письма вымышлены, отправка отключена.',
    'В столбце «Модель» показан ответ после проверки формата и возможного повтора, до исправлений. В итоговом варианте учитывается резервный маршрут.',
    'Для повтора используйте [инструкцию](README.md).',
    '',
    '| Метрика | Модель | Модель с правилами | Ключевые слова с правилами |',
    '|---|---:|---:|---:|',
    show('Верно направлено в очередь менеджера', (s) => s.hit + ' из ' + (after.hit + after.miss)),
    show('Нужные письма в общей очереди', (s) => s.miss),
    show('Лишние письма в очереди менеджера', (s) => s.extra),
    show('Верно определена очередь', (s) => s.hit + s.clear),
    show('Без решения из нужных менеджеру', (s) => s.no_model_required),
    show('Без решения из остальных', (s) => s.no_model_optional),
    show('Важные по сроку в общей очереди', (s) => s.urgentMiss + ' из ' + s.urgent),
    show('Распознана высокая срочность', (s) => s.urgentRecognized + ' из ' + s.urgent),
    show('Первая категория в разметке', (s) => s.primary),
    show('Любая допустимая категория', (s) => s.category),
    show('Срочность', (s) => s.urgency),
    show('Флаг ручной проверки', (s) => s.needs_human),
    show('Город, когда он указан', (s) => s.city_found + ' из ' + s.city_present),
    show('Бюджет, когда он указан', (s) => s.budget_rub_found + ' из ' + s.budget_rub_present),
    show('Лишний город, когда его нет', (s) => s.city_extra + ' из ' + (s.total - s.city_present)),
    show('Лишний бюджет, когда его нет', (s) => s.budget_rub_extra + ' из ' + (s.total - s.budget_rub_present)),
    show('Все пять полей с первой категорией', (s) => s.all_primary),
    show('Все пять полей с допустимой категорией', (s) => s.exact),
    '',
    'Знаменатель по умолчанию — 100 заявок. Если модель не вернула допустимый ответ, для неё нет совпадения. Итоговый маршрут учитывает резервную обработку.',
    'В очередь менеджера идут письма с высокой срочностью или флагом ручной проверки. Первая категория в разметке не обязательно важнее второй.',
    'Повторов запроса к модели — ' + report.retries.length + '. Без ответа после двух попыток — ' + before.no_model + '.',
    'В первой колонке такие письма учтены отдельно от пропусков. Строки о маршруте, признаке срочности и флаге ручной проверки измеряют разные решения.',
    '',
    '## Как менялся маршрут',
    '',
    '| Заявка | Эталон | До правил | После | Сработавшие проверки или поправки |',
    '|---|---|---|---|---|',
  ];
  const dest = (v) => !v ? 'нет ответа' : route(v) === 'manager' ? 'менеджер' : 'общая очередь';
  for (const r of rows) {
    if (dest(r.before) === dest(r.after) && dest(r.after) === dest(r.expected)) continue;
    lines.push('| ' + [r.id, dest(r.expected), dest(r.before), dest(r.after),
      r.checks.concat(r.fixes).join(', ') || '—'].join(' | ') + ' |');
  }
  return lines.join('\n') + '\n';
}

if (require.main === module) {
  measure().then((out) => process.stdout.write(process.argv.includes('--json') ?
    JSON.stringify(out, null, 2) + '\n' : markdown(out))).catch((e) => { console.error(e); process.exitCode = 1; });
}
module.exports = { baselineWorkflow, makeParser, fingerprint, answerGateway, loadData, outcome, summarize, measure, markdown };
