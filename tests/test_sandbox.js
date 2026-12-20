'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const data = require('../sandbox/data.json');
const preview = require('../scripts/sandbox_preview');
const html = fs.readFileSync(__dirname + '/../sandbox/index.html', 'utf8');
assert.equal(preview(html, data), html, 'Первый экран устарел. Запустите node scripts/build_sandbox.js');
assert.match(html, /id="priority-method"/);
assert.match(html, /id="board-warning"[\s\S]+?<textarea[^>]+aria-describedby="board-warning"/);
assert.doesNotMatch(html, /Загружаем примеры|<\/h2>\\n/);
const first = data.presets.find(p => p.response);
assert.ok(html.includes('>' + first.text + '</textarea>'));
assert.ok(html.includes('>' + first.text.length + ' / ' + data.limits.max_chars + '</span>'));
const attack = JSON.parse(JSON.stringify(data));
attack.priority.items[0].text = '"> <img src=x onerror=alert(1)> &';
attack.comparison.examples[0].reasons = ['</template><script>alert(1)</script>'];
attack.presets[0].response.result.city = 'Пример <input>';
attack.presets[0].text = '</textarea><script>alert(1)</script>';
const escaped = preview(html, attack);
assert.ok(escaped.includes('&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt;</textarea>'));
assert.ok(escaped.includes('>' + attack.presets[0].text.length + ' / 1000</span>'));
assert.ok(escaped.includes('&quot;&gt; &lt;img src=x onerror=alert(1)&gt; &amp;'));
assert.ok(!escaped.includes('<img src=x') && !escaped.includes('<script>alert') && !escaped.includes('Пример <input>'));
assert.throws(() => preview(html.replace('<!-- build:priority -->', ''), data), /границы блока/);
const c = data.comparison;

assert.equal(c.cases, 42);
assert.deepEqual(c.before, {category:40, urgency:34, flags:5, needed:11, extra:0, total:11});
assert.deepEqual(c.after, {category:41, urgency:35, flags:8, needed:14, extra:1, total:15});
assert.deepEqual(c.examples.map(x => [x.title, x.needed]), [
  ['Компрессор', true], ['Поставщик', true], ['Приветствие', true], ['Переезд', false],
]);
assert.equal(data.presets.length, 6);
for (const {response: {result, meta}} of data.presets) {
  assert.equal(meta.trace.route.to, result.needs_human || result.urgency === 'high' ? 'manager' : 'queue');
}
assert.equal(data.presets[0].response.result.needs_human, false);
assert.equal(data.presets[0].response.result.urgency, 'high');
console.log('sandbox: 42 replies, 4 changed routes, 6 recordings OK');

const p = data.priority;
assert.equal(p.items.length, 5);
assert.equal(p.totals.after.n, 200);
assert.deepEqual([p.totals.model.high, p.totals.model.urgent, p.totals.model.wrongHigh], [71, 71, 6]);
assert.deepEqual([p.totals.before.extra, p.totals.after.extra, p.totals.after.miss], [20, 7, 7]);
assert.equal(p.totals.after.hit + p.totals.after.miss, p.totals.after.required);
assert.equal(p.totals.after.n - p.totals.after.extra - p.totals.after.miss, p.totals.after.correct);
assert.deepEqual([p.totals.before.correct, p.totals.after.correct], [172, 186]);
assert.equal(p.totals.before.urgentMiss, 0);
assert.equal(p.totals.after.urgentMiss, 0);
assert.deepEqual([p.totals.brokenBefore.urgentMiss, p.totals.brokenAfter.urgentMiss], [57, 0]);
for (const item of p.items) {
  assert.equal(item.empty[0], null);
  assert.equal(item.empty[1].manager, true);
  assert.equal(item.empty[1].high, item.urgent);
  assert.equal(item.fault[1].high, item.urgent);
}
console.log('sandbox: 5 priority examples, 200 recorded replies OK');

// Дополнительная проверка в изолированной странице Puppeteer с уже загруженными данными.
module.exports = async function checkPage(page) {
  await page.evaluate(items => {
    const panel = document.getElementById('priority-demo');
    for (const item of items) {
      panel.querySelector('[data-id="' + item.id + '"]').click();
      if (panel.querySelector('blockquote').textContent !== item.text) throw Error(item.id);
      for (const mode of ['real', 'fault', 'empty']) {
        panel.querySelector('[data-mode="' + mode + '"]').click();
        const active = panel.querySelectorAll('button[aria-pressed="true"]');
        if (active.length !== 2 || active[0].dataset.id !== item.id || active[1].dataset.mode !== mode) throw Error(mode);
        const routes = panel.querySelectorAll('.routes > div');
        item[mode].forEach((choice, i) => {
          const label = !choice ? 'Отказ 429' : choice.manager ? 'Менеджеру' : 'Общая очередь';
          if (routes[i].querySelector('strong').textContent !== label ||
              routes[i].textContent.includes('Высокий приоритет') !== !!choice?.high) throw Error(item.id + mode);
        });
      }
    }
  }, p.items);
  await page.evaluate(() => {
    const get = id => document.getElementById(id);
    const check = (v, msg) => { if (!v) throw Error(msg); };
    const click = id => get(id).click();
    const text = id => get(id).textContent;
    for (const b of get('letters').children) {
      b.click();
      check(b.getAttribute('aria-pressed') === 'true', b.dataset.case);
      check(text('letter').includes('Лишняя') === (b.dataset.case === 'mixed-move-install-rental'), 'разметка');
    }
    click('reset');
    click('send');
    check(text('receipt').includes('потерян'), 'первый ответ');
    click('send');
    check(text('receipt').includes('Попыток 2 · карточек 1'), 'повтор');
    click('another');
    const saved = text('cards');
    check(saved.includes('A-2') && get('cards').children.length === 2, 'новый ID');
    click('conflict');
    check(text('receipt').includes('Конфликт') && saved === text('cards') && text('log').includes('Омск'), 'конфликт');
    click('reset');
    check(!get('log').children.length && get('another').disabled && get('conflict').disabled, 'сброс');
    for (const p of get('presets').children) {
      p.click();
      const {meta} = JSON.parse(text('json'));
      check(text('result-title').includes(meta.trace.route.to === 'manager' ? 'менеджер' : 'общая очередь'), p.dataset.id);
      check(!document.querySelector('.step.active'), 'отключение анимации');
    }
    click('urgent');
    check(text('result').includes('срочно') && text('result').includes('Флаг проверкинет'), 'срочность');
    get('text').value = '';
    get('text').dispatchEvent(new Event('input'));
    click('run');
    check(get('result-card').hidden && !get('error').hidden, 'пустой ввод');
  });
};
