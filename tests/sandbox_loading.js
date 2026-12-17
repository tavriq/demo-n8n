'use strict';

// Передайте чистую страницу Puppeteer. Все ответы берутся из локальных файлов.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const data = require('../sandbox/data.json');

module.exports = async function checkLoading(page) {
  const origin = 'http://127.0.0.1:18751';
  const errors = [];
  let release, posts = 0;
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
      posts++;
      return json(data.presets[2].response);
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
  async function open(hash) {
    release = null;
    const pending = page.waitForRequest(r => r.url() === origin + '/s/data.json');
    await page.goto(origin + '/?test=' + hash + '#' + hash.split('-')[0]);
    await pending;
    assert.equal(typeof release, 'function');
  }
  for (const live of [false, true]) {
    await open('examples-' + live);
    await page.type('#text', 'Мой текст');
    if (live) {
      await page.click('#run');
      await page.waitForFunction(() => document.getElementById('run-label').textContent === 'Живой прогон');
    }
    await release(data);
    await page.waitForSelector('#presets button');
    assert.equal(await page.$eval('#text', el => el.value), 'Мой текст');
    assert.equal(await page.$eval('#result-card', el => el.hidden), !live);
    if (live) assert.deepEqual(await page.$eval('#json', el => JSON.parse(el.textContent)), data.presets[2].response);
  }
  const old = { ...data };
  delete old.comparison;
  for (const [name, payload] of [['old', old], ['broken', { ...data, comparison: { examples: [null] } }], ['offline', null]]) {
    await open('retry-' + name);
    await page.click('#send');
    await release(payload);
    await page.waitForSelector('#compare [role=status]');
    assert.equal(await page.$$eval('#presets button', buttons => buttons.length), payload ? 6 : 0);
    assert.doesNotMatch(await page.$eval('#evals', el => el.innerText), /Загрузка/);
    assert.doesNotMatch(await page.$eval('body', el => el.innerText), /Живой прогон работает/);
    await page.click('#send');
    assert.match(await page.$eval('#receipt', el => el.innerText), /Попыток 2 · карточек 1/);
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
  assert.equal(posts, 1);
  assert.deepEqual(errors, []);
  console.log('OK: delayed edit, delayed manual result, old/malformed comparison, unavailable data, retry');
};
