'use strict';

// Передайте чистую страницу Puppeteer. Все ответы берутся из локальных файлов.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const data = require('../sandbox/data.json');

module.exports = async function checkLoading(page) {
  const origin = 'http://127.0.0.1:18751';
  const errors = [];
  const firstExample = data.presets.find(p => p.response);
  const posts = [];
  let release;
  page.on('pageerror', e => errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', request => {
    const { origin: host, pathname } = new URL(request.url());
    if (host !== origin) return request.abort();
    const json = body => request.respond({ contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/s/data.json') {
      release = payload => payload ? json(payload) : request.respond({ status: 503 });
      return;
    }
    if (pathname === '/webhook/triage' && request.method() === 'POST') {
      const body = JSON.parse(request.postData());
      posts.push(body);
      return json(body.text === firstExample.text ? firstExample.response : data.presets[2].response);
    }
    const asset = {
      '/': ['index.html', 'text/html;charset=utf-8'],
      '/s/app.js': ['app.js', 'application/javascript'],
      '/s/app.css': ['app.css', 'text/css'],
    }[pathname];
    if (!asset) return request.respond({ status: 204 });
    return request.respond({ contentType: asset[1], body: fs.readFileSync(__dirname + '/../sandbox/' + asset[0]) });
  });
  page.setDefaultTimeout(4000);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  async function open(hash, fragment = hash.split('-')[0]) {
    release = null;
    const pending = page.waitForRequest(r => r.url() === origin + '/s/data.json');
    await page.goto(origin + '/?test=' + hash + '#' + fragment);
    await pending;
    assert.equal(typeof release, 'function');
  }
  const boxes = () => page.evaluate(() => {
    const rects = ['priority-demo', 'compare', 'retry', 'examples', 'text', 'run', 'result'].map(id => {
      const r = document.getElementById(id).getBoundingClientRect();
      return [id, Math.round(r.top), Math.round(r.height)];
    });
    return { rects, result: document.getElementById('result').textContent, scroll: Math.round(scrollY) };
  });
  const firstView = async () => {
    assert.equal(await page.$eval('#priority-demo blockquote', e => e.textContent), data.priority.items[0].text);
    assert.match(await page.$eval('#priority-answer', e => e.textContent), /Общая очередь.*Менеджеру/);
    assert.match(await page.$eval('#letter', e => e.textContent), /компрессор/);
    assert.equal(await page.$eval('#text', e => e.getAttribute('aria-describedby')), 'board-warning');
    assert.equal(await page.$eval('#text', el => el.value), firstExample.text);
    assert.equal(await page.$eval('#chars', el => el.textContent), firstExample.text.length + ' / 1000');
    assert.equal(await page.$eval('#presets button[aria-pressed=true]', el => el.dataset.id), firstExample.id);
    assert.ok(await page.$eval('#result', (el, s) => el.textContent.includes(s), firstExample.response.result.summary));
    assert.ok(await page.evaluate(() =>
      document.getElementById('board-warning').getBoundingClientRect().bottom <=
      document.getElementById('text').getBoundingClientRect().top));
  };

  await page.setJavaScriptEnabled(false);
  for (const link of ['priority', 'examples']) {
    await page.goto(origin + '/?test=nojs#' + link);
    await firstView();
    assert.ok(await page.$eval('#run', e => e.disabled));
    assert.ok(await page.$eval('#text', e => e.readOnly));
  }
  await page.setJavaScriptEnabled(true);
  for (const link of ['priority','priority-method','compare','retry','examples']) {
    await open('initial-' + link, link);
    await firstView();
    if (link === 'priority-method') assert.ok(await page.$eval('#priority-demo details', e => e.open));
    const first = await boxes();
    await release(data);
    await page.waitForSelector('#evals table');
    await firstView();
    assert.deepEqual(await boxes(), first, 'Положение разделов после загрузки архива #' + link);
  }
  await open('priority-edit');
  await page.click('[data-mode=empty]');
  await page.click('#priority-demo summary');
  await page.click('[data-case=other-hello]');
  await release(data);
  await page.waitForSelector('#evals table');
  assert.match(await page.$eval('#priority-answer', e => e.textContent), /бюджета/);
  assert.ok(await page.$eval('#priority-demo details', e => e.open));
  assert.equal(await page.$eval('#letter blockquote', e => e.textContent), 'Здравствуйте');

  const clearText = async () => {
    await page.$eval('#text', el => el.select());
    await page.keyboard.press('Backspace');
    assert.equal(await page.$eval('#text', el => el.value), '');
  };
  for (const [name, text, live] of [
    ['clear', '', false], ['retype', firstExample.text, false], ['edit', 'Мой текст', false],
    ['manual', 'Мой текст', true], ['initial', firstExample.text, true],
  ]) {
    await open('examples-' + name);
    if (name !== 'initial') {
      await clearText();
      if (text) await page.type('#text', text);
    }
    if (live) {
      await page.click('#run');
      await page.waitForFunction(() => document.getElementById('run-label').textContent === 'Живой прогон');
    }
    await release(data);
    await page.waitForSelector('#presets button:enabled');
    assert.equal(await page.$eval('#text', el => el.value), text);
    assert.equal(await page.$eval('#chars', el => el.textContent), text.length + ' / 1000');
    assert.equal(await page.$('#presets [aria-pressed=true]'), null);
    assert.equal(await page.$eval('#result-card', el => el.hidden), !live);
    if (live) assert.deepEqual(await page.$eval('#json', el => JSON.parse(el.textContent)),
      name === 'initial' ? firstExample.response : data.presets[2].response);
  }
  assert.deepEqual(posts, [{ text: 'Мой текст' }, { text: firstExample.text }]);
  // HTTP 200 с битой записью не должен отравлять данные для следующего ручного разбора.
  for (const [name, payload] of [
    ['entry', { ...data, presets: [null] }],
    ['labels', { ...data, categories: null }], ['trace', { ...data, presets: [{ ...firstExample, response: { ok: true } }] }],
    ['evals', { ...data, evals: { ...data.evals, misses: [null] } }],
    ['null', { presets: [null] }],
  ]) {
    await open('examples-bad-' + name);
    await release(payload);
    await page.waitForFunction(() => /недоступен/.test(document.getElementById('evals').textContent));
    assert.match(await page.$eval('#presets', e => e.textContent), /Не удалось загрузить/);
    assert.equal(await page.$eval('#text', e => e.value), firstExample.text);
    assert.equal(posts.length, 2);
    if (name === 'null') {
      await page.click('#run');
      await page.waitForFunction(() => !document.getElementById('result-card').hidden);
      assert.deepEqual(await page.$eval('#json', el => JSON.parse(el.textContent)), firstExample.response);
      await page.click('[data-step=limits]');
      assert.match(await page.$eval('#detail', e => e.textContent), /Лимиты и бюджет/);
      assert.deepEqual(posts[2], { text: firstExample.text });
    }
  }
  const old = { ...data };
  delete old.comparison;
  for (const [name, payload] of [['old', old], ['broken', { ...data, comparison: { examples: [null] } }], ['offline', null]]) {
    await open('retry-' + name);
    await page.click('#send');
    await release(payload);
    await page.waitForFunction(() => /недоступен/.test(document.getElementById('evals').textContent) ||
      document.querySelector('#evals table'));
    // Примеры собираются в HTML. Ошибка загрузки архива не отключает сравнение.
    await page.click('#priority-demo [data-mode=empty]');
    assert.match(await page.$eval('#priority-answer', e => e.textContent), /бюджета/);
    await page.click('#letters [data-case=other-hello]');
    assert.equal(await page.$eval('#letter blockquote', e => e.textContent), 'Здравствуйте');
    assert.equal(await page.$$eval('#presets button', buttons => buttons.length), payload ? 6 : 0);
    assert.doesNotMatch(await page.$eval('#evals', el => el.innerText), /Загрузка/);
    assert.doesNotMatch(await page.$eval('body', el => el.innerText), /Живой прогон работает/);
    await page.click('#send');
    assert.match(await page.$eval('#receipt', el => el.innerText), /Попыток 2 · карточек 1/);
    if (!payload) {
      assert.ok(await page.$eval('#result-card', e => e.hidden));
      assert.match(await page.$eval('#presets', e => e.textContent), /Не удалось загрузить/);
    }
    if (payload) {
      await page.click('[data-id=spam]');
      assert.match(await page.$eval('#result-title', el => el.innerText), /общая очередь/);
      assert.ok(await page.$('#evals table'));
    }
  }
  await page.focus('[data-step=mask]');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await page.$$eval('.step[aria-pressed=true]', all => all.length), 1);
  assert.equal(await page.$eval('.step:focus-visible', el =>
    el.dataset.step === 'limits' && el.getAttribute('aria-pressed') === 'true'
      && getComputedStyle(el).boxShadow.includes('inset')), true);
  assert.equal(posts.length, 3);
  assert.deepEqual(errors, []);
  console.log('OK: static text and counter, no auto-submit, delayed clear/retype/manual runs, malformed archive recovery, stable entries, retry');
};
