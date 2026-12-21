'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Исполняем Code-ноду из исходников, не перезаписывая workflows/board.json.
const board = JSON.parse(execFileSync('python3', ['-B', '-c',
  'import json, build_workflows; print(json.dumps(build_workflows.build_board()))',
], { cwd: path.join(__dirname, '..', 'scripts'), encoding: 'utf8' }));
const code = board.nodes.find((n) => n.name === 'HTML доски').parameters.jsCode;
const run = new Function('$', '$env', 'DateTime', code);
const clock = {
  fromMillis: (ts) => ({
    setZone(zone) {
      assert.equal(zone, 'Europe/Moscow');
      return { toFormat: () => String(ts) };
    },
  }),
};

function row(ts, urgency = 'normal', extra = {}) {
  return { ts, urgency, category: 'repair', needs_human: false, mode: 'mock',
    text_masked: 'Заявка ' + ts, summary: 'Ремонт', next_step: 'Уточнить адрес', ...extra };
}
function render(latest, today = latest, env = {}) {
  const rows = { 'Последние 20': latest, 'Расход за сегодня': today };
  const $ = (name) => ({ all: () => rows[name].map((json) => ({ json })) });
  return run($, env, clock)[0].json.html;
}
const times = (html) => Array.from(html.matchAll(/<time>(\d+)<\/time>/g), (m) => Number(m[1]));

test('высокая срочность выше ручной проверки, внутри групп новые идут первыми', () => {
  const html = render([
    row(4, 'normal'), row(1, 'high', { needs_human: true }), row('10', 'low'),
    row(6, 'high', { needs_human: 'false' }), row(11, 'normal', { needs_human: 'true' }),
    row(2, 'high'), row(8, 'low'),
  ]);
  assert.deepEqual(times(html), [6, 2, 1, 11, 10, 8, 4]);
  assert.match(html, /Высокая срочность <span class="count">3</);
  assert.match(html, /Остальные заявки <span class="count">4</);
  assert.match(html, /<strong>3<\/strong> из 7</);
  assert.match(html, /обычная срочность/);
  assert.match(html, /низкая срочность/);
  assert.equal((html.match(/class="tag human"/g) || []).length, 2);
  assert.match(html, /<blockquote>Заявка 6<\/blockquote>/);
  assert.doesNotMatch(html, /<blockquote>Заявка (?:1|11)<\/blockquote>/);
});

test('сначала отбор последних 20, дневной итог включает более ранние срочные без их текста', () => {
  const rows = Array.from({ length: 22 }, (_, ts) =>
    row(ts, ts < 2 ? 'high' : 'normal', { tokens_in: 1, tokens_out: 2 }));
  const html = render(rows, rows);
  assert.deepEqual(times(html), Array.from({ length: 20 }, (_, i) => 21 - i));
  assert.match(html, /<strong>2<\/strong> из 22</);
  assert.match(html, /Токенов сегодня: <b>66<\/b>/);
  assert.match(html, /Высокая срочность <span class="count">0</);
  assert.doesNotMatch(html, /<blockquote>Заявка [01]<\/blockquote>/);
});

test('вчерашняя срочная есть на доске и не входит в сегодняшний итог', () => {
  const today = row(10, 'normal');
  const html = render([today, row(9, 'high')], [today]);
  assert.deepEqual(times(html), [9, 10]);
  assert.match(html, /<strong>0<\/strong> из 1</);
  assert.match(html, /Высокая срочность <span class="count">1</);
});

test('пустые результаты n8n и нулевые значения различаются', () => {
  const empty = render([{}, null, { ts: null, urgency: 'high' }]);
  assert.match(empty, /<strong>0<\/strong> из 0</);
  assert.match(empty, /Пока пусто/);
  assert.doesNotMatch(empty, /<article/);
  const rows = [row(0, 'high', { needs_human: 0, budget_rub: 0 })];
  const html = render(rows, rows, { DAILY_TOKEN_BUDGET: '0',
    PRICE_RUB_PER_1M_INPUT: '0', PRICE_RUB_PER_1M_OUTPUT: '0' });
  assert.deepEqual(times(html), [0]);
  assert.match(html, /<strong>1<\/strong> из 1</);
  assert.match(html, /бюджет: 0 ₽/);
  assert.match(html, /Токенов сегодня: <b>0<\/b> из 0 · ≈ 0.00\u00a0₽/);
  assert.doesNotMatch(html, /class="meter"|NaN|Infinity|class="tag human"|Остальные заявки/);
});

test('срочность не открывает текст скрытой карточки, в том числе при противоречивых флагах', () => {
  const secret = { text_masked: 'СКРЫТО1', summary: 'СКРЫТО2', city: 'СКРЫТО3', next_step: 'СКРЫТО4' };
  const rows = [{ category: 'spam' }, { category: 'complaint' }, { city: 'твари' },
    { needs_human: 1 }, { needs_human: '1' }, { needs_human: 'true' },
  ].map((extra, i) => row(i, 'high', { ...secret, ...extra }));
  const html = render(rows);
  assert.equal((html.match(/class="card hidden"/g) || []).length, rows.length);
  assert.doesNotMatch(html, /СКРЫТО|твари|<blockquote>/);
  assert.match(html, /<strong>6<\/strong> из 6</);
});

test('значения карточек и настроек не добавляют HTML, CSS, внешние ресурсы и ложные метки', () => {
  const attack = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
  const rows = [row(1, 'high', { summary: attack, city: attack, next_step: attack,
    text_masked: attack, mode: 'llm', model: 'test/<svg>' }),
    row(2, 'high human', { category: attack, needs_human: 'false' })];
  const html = render(rows, rows, { RATE_LIMIT_PER_IP_HOUR: attack });
  assert.match(html, /&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /llm · &lt;svg&gt;/);
  assert.match(html, /<strong>1<\/strong> из 2</);
  assert.match(html, /срочность не указана/);
  assert.match(html, /default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'/);
  assert.doesNotMatch(html, /<script|<img|<svg|<link|@import|url\(|urg-high human|class="tag human"/i);
});

test('публичное демо различает настройки и режим каждой записи, без адреса и ключа', () => {
  const env = { LLM_MODEL_SMART: 'smart', LLM_BASE_URL: 'https://private.invalid', LLM_API_KEY: 'test-only' };
  const rows = [row(1, 'high', { mode: 'llm', model: 'vendor/recorded' }), row(2, 'normal')];
  const html = render(rows, rows, env);
  assert.match(html, /Публичное демо на n8n/);
  assert.match(html, /LLM \(smart\)/);
  assert.match(html, />llm · recorded</);
  assert.match(html, />mock</);
  assert.doesNotMatch(html, /private\.invalid|test-only|Telegram/i);
  assert.match(render([], [], { ...env, TRIAGE_FORCE_MOCK: 'true' }), /mock: модель отключена настройкой/);
  assert.match(render([]), /mock · для модели не хватает настроек/);
});
