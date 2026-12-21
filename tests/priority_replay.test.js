'use strict';
// node --test tests/priority_replay.test.js. Только архив и loopback.
// Не подаём эталон обработчику и не выдаём повтор за новый слепой тест.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadWorkflow, runCore } = require('./local_core');
const { loadInputs, neutralized, replay, stats } = require('../scripts/measure_priority');
const { baselineWorkflow } = require('../scripts/measure_holdout');

function readLocked(file, sha256) {
  const text = fs.readFileSync(path.join(__dirname, '../evals', file), 'utf8');
  assert.equal(createHash('sha256').update(text).digest('hex'), sha256, file);
  return text;
}
function first(n, sha256) {
  return JSON.parse(readLocked('fixtures/triage-core-first-' + n + '.json', sha256));
}

test('60 новых текстов, граф до открытия разметки, с ответом Terra и с занулением приоритета', async () => {
  const { info, cases, bank } = loadInputs();
  const frozen = first(60, info.candidate);
  const blind = cases.slice(-60);
  assert(blind.every(c => c.group === 'blind'));
  const answers = bank.slice(-60);
  for (const [source, expected] of [[answers, [52, 30, 0]], [neutralized(answers), [45, 19, 7]]]) {
    const runs = await replay(frozen, blind, source, info.model);
    const s = stats(runs.map((r, i) => ({ expected: blind[i].expected, result: r.result })), 'result');
    assert.deepEqual([s.correct, s.high, s.urgentMiss], expected);
  }
});

const groups = [
  { n: 50, name: 'control-50', data: 'e596c5abe473bec929a76dc3fb5334cac5c063112a74131139196f05fd9140e5',
    graph: '1e84b4e3495d46fcce4f453da1197a25f7f035b64fbbc6ac4667768eec247425', initial: [33, 14, 3] },
  { n: 32, name: 'acceptance-32', data: 'fbf58cd8be0068f929077146e5c5ac25853b41fb615301dc6fc76b156754d10a',
    graph: '3ee394ac92b6bfc0a3b2742fbf671003b667e0e826c6894151e4307eac04ccc5', initial: [0, 14, 2] },
];
const env = { LLM_MODEL: 'offline', LLM_BASE_URL: 'http://127.0.0.1:1/v1', LLM_API_KEY: 'offline', DAILY_TOKEN_BUDGET: '0' };
async function reserve(wf, rows) {
  let refused = 0, high = 0, extra = 0;
  for (const { id, text, urgent } of rows) {
    const { json, table } = await runCore(text, { wf, env });
    const r = json.response;
    if (json.http_status === 429) {
      assert.equal(r.error, 'daily_budget', id);
      assert.equal(table.length, 0, id);
      refused++;
      continue;
    }
    assert.equal(json.http_status, 200, id);
    assert.equal(r.meta.trace.route.to, 'manager', id);
    assert.deepEqual([r.meta.attempts, r.meta.tokens_in, r.meta.tokens_out], [0, 0, 0], id);
    assert.equal(table.length, 1, id);
    assert.equal(table[0].urgency, r.result.urgency, id);
    if (r.result.urgency === 'high') {
      if (urgent) high++;
      else extra++;
    }
  }
  return [refused, high, extra];
}

for (const { n, name, data, graph, initial } of groups) {
  test(name + ' без бюджета, список отказов, нужных и лишних высоких меток', async () => {
    const rows = readLocked('priority-200/' + name + '/cases.jsonl', data).trim().split('\n').map(l => JSON.parse(l));
    assert.equal(new Set(rows.map(r => r.id)).size, n);
    assert.equal(rows.length, n);
    assert.equal(rows.filter(r => r.urgent === true).length, n / 2);
    assert.equal(rows.filter(r => r.urgent === false).length, n / 2);
    assert.deepEqual(await reserve(JSON.parse(baselineWorkflow()), rows), [n, 0, 0]);
    assert.deepEqual(await reserve(first(n, graph), rows), initial);
    assert.deepEqual(await reserve(loadWorkflow(), rows), [0, n / 2, 0]);
  });
}
