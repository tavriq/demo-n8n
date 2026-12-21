'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runCore, loadWorkflow } = require('./local_core');
const { makeParser, fingerprint, answerGateway, outcome, summarize } = require('../scripts/measure_holdout');

const plain = { category: 'repair', urgency: 'normal', needs_human: false, city: null, budget_rub: null };
const flag = { ...plain, needs_human: true };
const high = { ...plain, urgency: 'high' };
test('ручной флаг и фактический маршрут оцениваются раздельно', () => {
  const x = outcome(flag, high);
  assert.equal(x.matches.needs_human, false);
  assert.equal(x.matches.urgency, false);
  assert.equal(x.decision, 'hit');
  assert.equal(outcome(plain, high).decision, 'extra');
  assert.equal(outcome(high, plain).decision, 'miss');
  assert.equal(outcome(plain, plain).decision, 'clear');
});
test('допустимая категория не подменяет первую', () => {
  const s = summarize([{ expected: { ...plain, category: ['other', 'repair'] }, got: plain }], 'got');
  assert.equal(s.exact, 1);
  assert.equal(s.category, 1);
  assert.equal(s.primary, 0);
  assert.equal(s.all_primary, 0);
});
test('пустые города и бюджеты не увеличивают полноту извлечения', () => {
  const rows = [
    { expected: plain, got: plain },
    { expected: { ...plain, city: 'Орёл', budget_rub: 900 }, got: { ...plain, city: 'орел' } },
    { expected: plain, got: { ...plain, city: 'Казань', budget_rub: 5 } },
    { expected: high, got: null },
  ];
  const s = summarize(rows, 'got');
  assert.deepEqual([s.city_present, s.city_found, s.city_extra], [1, 1, 1]);
  assert.deepEqual([s.budget_rub_present, s.budget_rub_found, s.budget_rub_extra], [1, 0, 1]);
  assert.deepEqual([s.no_model, s.miss, s.clear, s.valid, s.total], [1, 0, 3, 3, 4]);
  assert.deepEqual([s.no_model_required, s.no_model_optional, s.urgentNoModel], [1, 0, 1]);
  assert.equal(s.budget_rub, 1);
});
test('изменение текста, модели или схемы ломает соответствие записи', () => {
  const body = { messages: [{ role: 'user', content: 'abc' }], schema: { name: 'data' }, model: 'demo' };
  const key = fingerprint(body);
  assert.equal(key, fingerprint({ model: body.model, schema: body.schema, messages: body.messages }));
  assert.notEqual(key, fingerprint({ ...body, model: 'other' }));
  assert.notEqual(key, fingerprint({ ...body, schema: {} }));
  assert.notEqual(key, fingerprint({ ...body, messages: [] }));
});
test('неизвестный ответ не засчитывается, даже если запасная ветка дошла до менеджера', async () => {
  const gateway = answerGateway([], 'offline-only');
  try {
    const env = await gateway.start();
    assert.match(env.LLM_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    const run = await runCore('Замените ролик в ламинаторе.', { env, wf: loadWorkflow() });
    assert.equal(run.json.response.mode, 'llm_fallback');
    assert.equal(run.json.response.meta.trace.route.to, 'manager');
    assert.throws(() => gateway.verify(), /нет записи/);
  } finally { await gateway.stop(); }
});

test('ответ с высокой срочностью может уйти по маршруту верно при неверном поле срочности', () => {
  const s = summarize([{ expected: high, got: flag }, { expected: plain, got: null }], 'got');
  assert.deepEqual([s.hit, s.miss, s.urgentRecognized, s.urgentMiss], [1, 0, 0, 0]);
  assert.deepEqual([s.urgentNoModel, s.no_model_required, s.no_model_optional], [0, 0, 1]);
});
test('валидатор проверяет последнюю запись отдельно от правил', () => {
  const parse = makeParser();
  const data = { ...plain, summary: 'Ремонт', next_step: 'Уточнить модель', confidence: 0.9 };
  assert.deepEqual(parse({ content: JSON.stringify(data), finish: 'stop' }), data);
  assert.equal(parse({ content: JSON.stringify(data), finish: 'length' }), null);
  assert.equal(parse({ content: 'Не JSON', finish: 'stop' }), null);
});
