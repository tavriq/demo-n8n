'use strict';
// node --test tests/urgent.test.js. Только синтетика и loopback.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { runCore, runWorkflow, LOCAL_ENV, loadWorkflow, modelView } = require('./local_core');
const { baselineWorkflow } = require('../scripts/measure_holdout');
const wf = loadWorkflow();
const old = JSON.parse(baselineWorkflow());
const normal = { category: 'repair', urgency: 'normal', city: null, budget_rub: null, summary: 'Ремонт',
  next_step: 'Поставить в очередь.', needs_human: false, confidence: 0.99 };
const valid = (overrides = {}) => ({ choices: [{ finish_reason: 'stop', message: {
  role: 'assistant', content: JSON.stringify({ ...normal, ...overrides }),
} }], usage: { prompt_tokens: 80, completion_tokens: 20 } });
const error = { status: 503, error: { type: 'bad@test.invalid', message: 'do-not-echo' } };
async function simulate(text, replies, { graph = wf, env = {}, table = [] } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let buf = '';
    for await (const chunk of req) buf += chunk;
    calls.push(JSON.parse(buf));
    const reply = replies[calls.length - 1] || error;
    res.writeHead(reply.status || 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const run = await runCore(text, { table, wf: graph, env: {
      LLM_MODEL: 'local-test', LLM_API_KEY: 'loopback-only',
      LLM_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1', ...env,
    } });
    assert.equal(calls.length, replies.length);
    return { ...run.json, ...run.json.response, calls, table };
  } finally { await new Promise(resolve => server.close(resolve)); }
}

function priority(r) {
  assert.equal(r.http_status, 200);
  assert.equal(r.meta.trace.route.to, 'manager');
  assert.equal(r.result.urgency, 'high');
  assert.equal(r.table.length, 1);
  assert.equal(r.table[0].urgency, 'high');
  assert.match(r.form_message, /Нужен человек: да/);
  assert.match(r.form_message, /Уведомления отключены/);
  assert.equal(r.meta.trace.route.telegram, 'в демо выключен');
}

test('регрессия normal и low, включая длительную аренду и второй ответ', async () => {
  const text = 'Нужна аренда крана на месяц, доставка сегодня!';
  const answer = valid({ category: 'rental', urgency: 'low' });
  assert.equal((await simulate(text, [answer], { graph: old })).meta.trace.route.to, 'queue');
  for (const replies of [[answer], [valid()], [error, valid()], [error, answer]]) {
    const r = await simulate(text, replies);
    priority(r);
    assert.ok(r.meta.trace.route.fixes.includes('priority_deadline'));
    assert.equal(r.meta.attempts, replies.length);
    assert.equal(r.result.needs_human, true);
    assert.equal(r.meta.tokens_in + r.meta.tokens_out, 100);
    assert.doesNotMatch(JSON.stringify([r.calls, r.table, r.meta]), /bad@test|do-not-echo/);
  }
});

test('признаки опасности, простоя и близкого срока в разных частях обращения', async () => {
  for (const text of [
    'Вчера сломался насос, срочно нужен ремонт сегодня',
    'Срочно нужен ремонт, чтобы не сорвать смену',
    'Нужен ремонт, авария не устранена',
    'Нужна аренда станка сегодня на час',
    'Ремонт плановый, но пришлите счёт сегодня',
    'Забрать потом. Сегодня нужна консультация.',
    'Не срочно по договору, а сейчас искрит щиток!',
    'По объекту [СРОЧНО] нужен ремонт насоса',
    'СРОЧНО\u00a0НУЖЕН МАСТЕР!',
    'Смена стоит. Везите подменный погрузчик.',
    'Нужен наладчик, производство остановилось',
    'У котла запах газа! Вызовите мастера.',
    'Сроч\u200bно! Почините задвижку.',
    'Продаж нет, кассы не работают, магазин не можем открыть',
    'Нужна машина в ближайший час',
    'Уехать нужно через двадцать минут, замените колесо',
    'Простой линии, нужен ремонт станка',
    'Мастер нужен до конца рабочего дня',
    'Нужен ремонт. Сегодня!',
    'Нужна доставка в срочном порядке.',
    'Можно до конца сегодняшнего дня отремонтировать лебёдку?',
    'Отказали оба насоса, пришлите механика.',
    'Все терминалы не работают, требуется ремонт.',
    'Вчера поставили насос и сегодня затопило помещение. Нужен ремонт.',
    'Вчера устанавливали газовую плиту и теперь пахнет газом. Нужен мастер!',
    'Нужен ремонт, авария устранена не полностью',
    'Пахнет гарью, трещит переноска',
  ]) {
    const r = await simulate(text, [valid()]);
    assert.equal(r.result.urgency, 'high', text);
    priority(r);
    assert.equal((await runCore(text, { wf })).json.response.result.urgency, 'high', text);
  }
});

test('отрицания, старые события, цена, планы и длительность не повышают срочность', async () => {
  for (const text of [
    'Не срочно, пришлите мастера через месяц',
    'Срочный выезд не нужен. Когда сможете, заберите в ремонт.',
    'Вчера была авария, уже всё в порядке. Пришлите акт.',
    'Нужен ремонт, авария устранена',
    'Сколько стоит плановое обслуживание?',
    'Нужен тариф за срочный выезд для сметы.',
    'Заедьте завтра. Сегодня ехать не нужно.',
    'Сколько стоит аварийный выезд? Просто уточняю расценки на будущее.',
    'Планируем аренду на следующий месяц, остановились на модели 100.',
    'Покажите договор на аварийное обслуживание.',
    'Сегодня узнал о вашем сервисе. Какой фильтр лучше?',
    'Насос не дымится, нужен плановый ремонт через месяц',
    'Оба насоса работают. Нужен плановый осмотр.',
    'Нужен ремонт, не пахнет газом',
    'Касса не простаивает. Замените резервную ленту.',
    'Подъемник сломался через час работы. Нужен ремонт.',
    'Аренда на час, начало через две недели',
    'У нас стоит на складе запасная помпа, нужен осмотр',
    'Нужен монтаж, чтобы не было аварии.',
    'Если встанет цех, сколько будет стоить срочный выезд?',
    'Аванс могу перевести сегодня. Доставьте через неделю.',
    'Не сегодня и не завтра, нужен мастер на следующей неделе',
  ]) {
    const r = await simulate(text, [valid()]);
    assert.equal(r.result.urgency, 'normal', text);
    assert(!r.meta.trace.route.fixes.some(x => x.startsWith('priority_')), text);
    assert.notEqual((await runCore(text, { wf })).json.response.result.urgency, 'high', text);
  }
});

test('опасность при ошибочной метке спама, приоритет самой модели и жалоба', async () => {
  const r = await simulate('Срочно, затопило помещение. Нужен мастер!', [
    valid({ category: 'spam', next_step: 'Удалить как спам.' }),
  ]);
  priority(r);
  assert.equal(r.result.needs_human, true);
  assert.doesNotMatch(r.result.next_step, /удалить|спам/i);
  const mistaken = await simulate('Срочно, нужен мастер!', [valid({ category: 'spam', urgency: 'low' })]);
  priority(mistaken);
  const own = await simulate('Нужен мастер для проверки помпы.', [valid({ urgency: 'high' })]);
  priority(own);
  assert.equal(own.result.needs_human, false, 'высокая срочность маршрутизирует отдельно от флага');
  const review = await simulate('Нужен ремонт без спешки.', [valid({ needs_human: true })]);
  assert.equal(review.meta.trace.route.to, 'manager');
  assert.equal(review.result.needs_human, true);
});

test('при двух ошибках в журнале одна срочная запись без текста ошибок провайдера', async () => {
  const r = await simulate('Срочно, не можем открыть магазин, нужен слесарь!', [error, error]);
  priority(r);
  assert.equal(r.mode, 'llm_fallback');
  assert.equal(r.meta.attempts, 2);
  assert.equal(r.result.needs_human, true);
  assert.equal(r.form_title, 'Нужна ручная проверка');
  assert.doesNotMatch(JSON.stringify(r), /bad@test|do-not-echo/);
});

test('резерв без вызова модели не обходит ограничения формы, API, длины и дневного бюджета', async () => {
  const env = { DAILY_TOKEN_BUDGET: '0', RATE_LIMIT_PER_IP_HOUR: '1' };
  const table = [];
  const text = 'Срочно, нужен ремонт насоса сегодня!';
  const r = await simulate(text, [], { table, env });
  priority(r);
  assert.equal(r.mode, 'mock');
  assert.equal(r.meta.trace.check.budget_fallback, true);
  assert.equal(r.result.needs_human, true);
  assert.deepEqual([r.meta.tokens_in, r.meta.tokens_out, r.meta.attempts, r.meta.tokens_today], [0, 0, 0, 0]);
  const plain = await simulate('Плановый ремонт на выходных', [], { env });
  assert.equal(plain.http_status, 200);
  assert.equal(plain.meta.trace.route.to, 'manager');
  assert.equal(plain.meta.trace.check.budget_fallback, true);
  assert.equal(plain.meta.attempts, 0);
  assert.equal(plain.table.length, 1);
  assert.equal(plain.result.needs_human, true);
  assert.notEqual(plain.result.urgency, 'high');
  const token = 'example-eval-synthetic';
  const review = await runWorkflow(wf, { body: { text, urgent: true }, headers: { 'x-eval-token': token } }, {
    env: { ...LOCAL_ENV, ...env, EVAL_BYPASS_TOKEN: token, LLM_MODEL: 'none',
      LLM_API_KEY: 'test-only', LLM_BASE_URL: 'http://127.0.0.1:1/v1' },
  });
  assert.equal(review.json.http_status, 429);
  assert.equal(review.json.response.error, 'daily_budget');
  assert.equal(review.table.length, 0);
  for (const [value, code, error, extra, records] of [
    [text, 429, 'rate_limited_ip', {}, table],
    [text, 429, 'rate_limited_global', { RATE_LIMIT_GLOBAL_HOUR: '0' }, []],
    [text.repeat(40), 400, 'too_long', {}, []],
  ]) {
    const count = records.length;
    const refusal = await simulate(value, [], { table: records, env: { ...env, ...extra } });
    assert.equal(refusal.http_status, code);
    assert.equal(refusal.error, error);
    assert.equal(count, records.length);
  }
});

test('маскирование сохраняет срочность и защищает запись с подозрительным числовым полем', async () => {
  for (const contact of ['help@example.invalid', 't.me/try_demo']) {
    for (const end of ['Срочно!', 'Срочно нужен мастер!']) {
      const text = 'Нужен ремонт. Контакт ' + contact + '.' + end;
      assert.match(modelView(text), /Срочно/);
      const r = await simulate(text, [valid()]);
      priority(r);
      assert(!JSON.stringify(r).includes(contact));
    }
  }
  for (const value of [79990000000, 442079460958]) {
    const r = await simulate('Срочно нужен ремонт. Номер +7 999\u200b000-00-00', [valid({ budget_rub: value })]);
    priority(r);
    assert.equal(r.result.budget_rub, null);
    assert.equal(r.result.needs_human, true);
    assert.doesNotMatch(JSON.stringify(r), /999[\u200b ]?000|79990000000|442079460958/);
  }
});

test('отметка клиента в форме и API не теряется и не снимает ограничений', async () => {
  const form = loadWorkflow('triage-entry.json').nodes.find(n => n.type.endsWith('.formTrigger'));
  const field = form.parameters.formFields.values.find(f => f.fieldName === 'urgent');
  assert.equal(field.fieldType, 'checkbox');
  assert.equal(field.requiredField, false);
  const option = field.fieldOptions.values[0].option;
  const text = 'Нужна консультация по выбору компрессора.';
  for (const [input, high] of [
    [{ body: { text, urgent: true } }, true],
    [{ body: { text, urgent: 'false' } }, false],
    [{ body: { text, urgent: 'true' } }, false],
    [{ text, submittedAt: 'test', urgent: [option] }, true],
    [{ text, submittedAt: 'test', urgent: [] }, false],
    [{ text, submittedAt: 'test', urgent: ['нет'] }, false],
  ]) {
    const run = await runWorkflow(wf, input, { env: LOCAL_ENV });
    const trace = run.json.response.meta.trace;
    assert.equal(run.table.length, 1);
    assert.equal(trace.route.checks.includes('customer_flag'), high);
    assert.equal(run.json.response.result.urgency === 'high', high);
    if (high) {
      assert.equal(trace.route.to, 'manager');
      assert.equal(run.table[0].needs_human, true);
      assert.match(run.json.form_message, /клиент отметил срочность/);
    }
    const limited = await runWorkflow(wf, input, { env: { ...LOCAL_ENV, RATE_LIMIT_PER_IP_HOUR: '0' } });
    assert.equal(limited.json.http_status, 429);
    assert.equal(limited.table.length, 0);
  }
});
