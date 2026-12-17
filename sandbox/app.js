'use strict';
// Песочница: пресеты проигрывают записанные прогоны, «Прогнать вживую» зовёт POST /webhook/triage
// на этом же домене. Схема из шести шагов подсвечивается по таймингам из meta.trace ответа.
// Весь текст из ответа и из data.json вставляется через textContent.
(function () {
  const $ = (id) => document.getElementById(id);
  const STEPS = ['mask', 'limits', 'model', 'check', 'retry', 'route'];
  const REPO = 'https://github.com/tavriq/demo-n8n/blob/main/';
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let data = null;
  let current = null; // { response, label, live }
  let selected = 'model';
  let playId = 0;
  let busy = false;
  let edited = false;

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmtInt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  function fmtMs(ms) {
    if (ms === null || ms === undefined) return '';
    if (ms < 1000) return ms + ' мс';
    return (ms / 1000).toFixed(1).replace('.', ',') + ' с';
  }
  const pct = (k, n) => (n ? Math.round((100 * k) / n) + '%' : '—');
  const ratio = (m) => (m ? m.correct + ' из ' + m.total + ' (' + pct(m.correct, m.total) + ')' : '—');
  const fmtDate = (iso) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '');
  const link = (path, label) => h('a', { href: REPO + path, rel: 'noopener noreferrer' }, label);

  // ---- состояние шагов по ответу ----
  function stepStates(response) {
    const st = {};
    for (const s of STEPS) st[s] = { state: 'skip', ms: null };
    if (!response || response.ok !== true) {
      st.mask = { state: 'done', ms: null };
      st.limits = { state: 'fail', ms: null };
      return st;
    }
    const tr = response.meta.trace;
    const t = tr.timings_ms;
    st.mask = { state: 'done', ms: t.mask };
    st.limits = { state: 'done', ms: t.limits };
    st.model = { state: 'done', ms: t.model };
    if (response.mode !== 'mock') {
      const a1 = tr.attempts[0];
      st.check = { state: a1 && a1.ok ? 'done' : 'fail', ms: t.check };
      if (tr.attempts.length > 1) st.retry = { state: tr.attempts[1].ok ? 'done' : 'fail', ms: t.retry };
    }
    st.route = { state: tr.route.to === 'manager' ? 'warn' : 'done', ms: t.route };
    return st;
  }

  function setStep(name, state, msText) {
    const btn = document.querySelector('.step[data-step="' + name + '"]');
    btn.classList.remove('active', 'done', 'warn', 'fail', 'skip');
    if (state) btn.classList.add(state);
    btn.querySelector('.step-ms').textContent = msText || '';
  }
  const msLabel = (s) => (s.state === 'skip' ? 'не нужен' : fmtMs(s.ms));

  function showStatic(states) {
    for (const s of STEPS) setStep(s, states[s].state, msLabel(states[s]));
  }

  async function play(states, id, from) {
    for (const s of STEPS.slice(from || 0)) {
      if (id !== playId) return;
      const st = states[s];
      if (st.state === 'skip') { setStep(s, 'skip', msLabel(st)); continue; }
      setStep(s, 'active', '');
      if (!reduceMotion) await sleep(Math.min(3500, Math.max(350, st.ms || 0)));
      if (id !== playId) return;
      setStep(s, st.state, msLabel(st));
    }
  }

  // ---- детали шага ----
  function runBox(title, ...children) {
    return h('div', { class: 'run-box' }, h('h3', null, title), ...children);
  }
  const tag = (kind, text) => h('span', { class: 'tag tag-' + kind }, text);

  function detailFor(step) {
    const r = current && current.response;
    const ok = r && r.ok === true;
    const tr = ok ? r.meta.trace : null;
    const L = data ? data.limits : { ip_hour: 5, source_hour: 60, daily_tokens: 200000 };
    const parts = [];
    const refused = r && r.ok === false ? runBox('В этом прогоне', tag('fail', 'отказ'), ' ', r.message || '') : null;

    if (step === 'mask') {
      parts.push(h('h3', null, '1. Маскировка контактов'),
        h('p', null, 'До модели и до журнала код скрывает телефоны (любые разделители, +7 и 8), email (в том числе «собака … точка»), @ники и ники после «тг», ссылки на профили, номера карт и документов. Бюджеты и даты не трогает. Ответ модели маскируется ещё раз: модель могла переписать цифрами телефон, записанный словами.'),
        h('p', { class: 'small' }, 'Код: ', link('src/lib/pii.js', 'src/lib/pii.js'), ', проверка на кейсах — ', link('tests/test_lib.js', 'tests/test_lib.js'), '.'));
      if (ok) parts.push(runBox('В этом прогоне', 'Скрыто контактов: ' + r.meta.pii_masked + '. В модель и в журнал ушёл текст:',
        h('blockquote', null, r.meta.text_masked)));
    } else if (step === 'limits') {
      parts.push(h('h3', null, '2. Лимиты и бюджет'),
        h('p', null, 'Перед вызовом модели n8n читает журнал за 24 часа (Data Table) и считает: не больше ' + L.ip_hour + ' заявок в час с одного адреса, ' + L.source_hour + ' в час на API и отдельно на форму, ' + fmtInt(L.daily_tokens) + ' токенов в день с резервом на две попытки. При нехватке токенов допустимая заявка сохраняется для ручной проверки. Лимит частоты по-прежнему даёт ошибку 429. Пустой или слишком длинный текст вернёт ошибку 400.'),
        h('p', { class: 'small' }, 'Код: ', link('src/nodes/guard.js', 'src/nodes/guard.js'), '.'));
      if (ok) {
        const lim = tr.limits;
        parts.push(runBox('В этом прогоне',
          lim.ip_used === null ? 'Записанный служебный прогон: лимит в час не тратил.' : 'С вашего адреса за час: ' + lim.ip_used + ' из ' + lim.ip_limit + '.',
          ' Токенов сегодня: ' + fmtInt(r.meta.tokens_today) + ' из ' + fmtInt(r.meta.daily_token_budget) + '.'));
      }
      if (refused) parts.push(refused);
    } else if (step === 'model') {
      parts.push(h('h3', null, '3. Модель'),
        h('p', null, 'HTTP Request в OpenAI-совместимый chat/completions: temperature 0, structured outputs (response_format — JSON-схема в режиме strict). Текст клиента идёт между тегами <заявка> и </заявка>: модель считает его данными, а не инструкциями. Теги внутри текста вырезаются.'),
        h('details', null, h('summary', null, 'Промпт целиком'), h('pre', null, data ? data.prompt : '')));
      if (ok && r.mode === 'mock') {
        parts.push(runBox('В этом прогоне', tr.check.budget_fallback ? 'На запрос к модели не хватает токенов. Назначена ручная проверка. Расход 0 токенов.' : 'Сработала заглушка по ключевым словам. Расход 0 токенов.'));
      } else if (ok) {
        const a1 = tr.attempts[0];
        parts.push(runBox('В этом прогоне',
          h('p', null, 'Модель ' + r.meta.model + ', токенов: вход ' + fmtInt(r.meta.tokens_in) + ', выход ' + fmtInt(r.meta.tokens_out)
            + (tr.attempts.length > 1 ? ' (за обе попытки)' : '') + '. Время ответа: ' + fmtMs(tr.timings_ms.model) + '.'),
          a1 && a1.raw !== null ? [h('p', null, 'Сырой ответ модели, попытка 1:'), h('pre', null, prettyRaw(a1.raw))]
            : h('p', null, 'Ответа нет: ' + (a1 ? a1.errors.join('; ') : '—'))));
      }
      if (refused) parts.push(refused);
    } else if (step === 'check') {
      parts.push(h('h3', null, '4. Проверка ответа кодом'),
        h('p', null, 'Схема задаёт поля, типы и списки значений. Код проверяет то, чего схема не выражает: confidence от 0 до 1, summary не длиннее 20 слов (длиннее — обрезается), город не пустой, бюджет — неотрицательное число. Поверх ответа — правила в коде (шаг 6): кого звать и какие поля поправить. Самооценка модели (confidence) в решение не входит.'),
        h('details', null, h('summary', null, 'JSON-схема ответа'), h('pre', null, data ? JSON.stringify(data.schema, null, 2) : '')),
        h('p', { class: 'small' }, 'Код: ', link('src/lib/triage.js', 'src/lib/triage.js'), ' (validateTriage), ', link('src/lib/escalation.js', 'src/lib/escalation.js'), ' (правила).'));
      if (ok && r.mode === 'mock') parts.push(runBox('В этом прогоне', 'Заглушка отвечает по контракту сама, проверка модели не нужна.'));
      else if (ok) {
        const a1 = tr.attempts[0];
        const warns = tr.check.warnings;
        parts.push(runBox('В этом прогоне',
          a1 && a1.ok ? tag('ok', 'попытка 1 прошла проверку') : tag('fail', 'попытка 1 не прошла: ' + (a1 ? a1.errors.join('; ') : '')),
          warns.length ? h('ul', null, warns.map((w) => h('li', null, w))) : null));
      }
    } else if (step === 'retry') {
      parts.push(h('h3', null, '5. Повтор'),
        h('p', null, 'При сбое n8n повторяет запрос один раз. После двух ошибок ставит заявку в очередь менеджера. Проверка срочности по тексту работает и при таком сбое.'));
      if (ok && r.mode !== 'mock') {
        if (tr.attempts.length > 1) {
          const a2 = tr.attempts[1];
          parts.push(runBox('В этом прогоне',
            a2.ok ? tag('ok', 'попытка 2 прошла проверку') : tag('fail', 'попытка 2 не прошла: ' + a2.errors.join('; ')),
            a2.raw !== null ? h('pre', null, prettyRaw(a2.raw)) : null,
            tr.check.fallback ? h('p', null, 'Обе попытки завершились ошибкой. Нужна ручная проверка.') : null));
        } else {
          parts.push(runBox('В этом прогоне', 'Не понадобился: первый ответ прошёл проверку.'));
        }
      }
    } else if (step === 'route') {
      parts.push(h('h3', null, '6. Маршрут'),
        h('p', null, 'В журнале n8n отмечает для менеджера срочные заявки, жалобы и обращения, которые требуют уточнения. После ответа модели код проверяет, есть ли в письме признаки аварии, простоя или близкого срока. Они могут повысить приоритет. На доске видны последние 20 заявок. В демо уведомления выключены.'));
      if (ok) {
        const rt = tr.route;
        parts.push(runBox('В этом прогоне',
          rt.to === 'manager' ? [tag('warn', 'менеджеру'), ' ' + rt.reasons.join(', ') + '. Telegram: ' + rt.telegram + '.']
            : [tag('ok', 'в общую очередь'), ' человек не нужен, срочности нет.'],
          h('p', null, 'Последние результаты живых прогонов видны на ', h('a', { href: '/webhook/board' }, 'доске'), '.')));
      }
    }
    return parts;
  }

  function prettyRaw(raw) {
    try { return JSON.stringify(JSON.parse(raw), null, 2); } catch (e) { return raw; }
  }

  function renderDetail() {
    for (const b of document.querySelectorAll('.step')) {
      const active = b.dataset.step === selected;
      b.classList.toggle('selected', active);
      b.setAttribute('aria-pressed', String(active));
    }
    $('detail').replaceChildren(...detailFor(selected));
  }

  // ---- результат ----
  function renderResult() {
    const card = $('result-card');
    const r = current && current.response;
    $('destination').textContent = '';
    if (!r) { card.hidden = true; return; }
    card.hidden = false;
    const dl = $('result');
    $('result-title').textContent = 'Результат';
    if (r.ok !== true) {
      dl.replaceChildren(h('dt', null, 'Отказ'), h('dd', null, r.message || r.error || 'заявка не принята'));
      $('result-meta').textContent = current.label;
    } else {
      const x = r.result;
      const cat = (data && data.categories[x.category]) || x.category;
      const urg = (data && data.urgencies[x.urgency]) || x.urgency;
      const route = r.meta.trace.route;
      $('result-title').textContent = route.to === 'manager' ? 'Адресат — менеджер' : 'Адресат — общая очередь';
      const reason = route.reasons.join(', ') || 'Нет высокой срочности и флага проверки';
      $('destination').replaceChildren(h('strong', null, $('result-title').textContent), ' · ' + reason + '. ',
        h('a', { href: '#result-card' }, 'Все поля'));
      const rows = [
        ['Причина', reason],
        ['Категория', cat], ['Срочность', urg], ['Город', x.city || 'не указан'],
        ['Бюджет', x.budget_rub !== null ? fmtInt(x.budget_rub) + ' ₽' : 'не указан'],
        ['Суть', x.summary], ['Следующий шаг', x.next_step],
        ['Флаг проверки', x.needs_human ? 'да' : 'нет'], ['Уверенность', String(x.confidence).replace('.', ',')],
      ];
      dl.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
      const t = r.meta.trace.timings_ms;
      $('result-meta').textContent = current.label + ' · внутри n8n ' + fmtMs(t.total)
        + (r.mode === 'mock' ? (r.meta.trace.check.budget_fallback ? ' · проверка без модели, 0 токенов' : ' · заглушка без модели') : ' · ' + fmtInt(r.meta.tokens_in + r.meta.tokens_out) + ' токенов · ' + r.meta.model);
    }
    $('json').textContent = JSON.stringify(r, null, 2);
  }

  function show(response, label, live, animate) {
    current = { response, label, live };
    $('run-label').textContent = label;
    const states = stepStates(response);
    const id = ++playId;
    renderResult();
    renderDetail();
    if (animate) play(states, id).then(() => { if (id === playId) renderDetail(); });
    else showStatic(states);
    return states;
  }

  // ---- пресеты ----
  function renderPresets() {
    const box = $('presets');
    box.replaceChildren(...data.presets.map((p) => {
      const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', 'data-id': p.id }, p.title);
      b.addEventListener('click', () => pickPreset(p, true));
      return b;
    }));
  }
  function pressChip(id) {
    for (const c of document.querySelectorAll('#presets .chip')) c.setAttribute('aria-pressed', String(c.dataset.id === id));
  }
  function pickPreset(p, animate) {
    if (busy) return;
    $('text').value = p.text;
    $('priority-flag').checked = false;
    updateChars();
    pressChip(p.id);
    hideError();
    if (p.response) {
      selected = 'model';
      show(p.response, 'Запись прогона от ' + fmtDate(p.recorded_at), false, animate);
    } else {
      current = null;
      playId++;
      for (const s of STEPS) setStep(s, null, '');
      $('run-label').textContent = 'Записи нет — прогоните вживую';
      renderResult();
      renderDetail();
    }
  }

  // ---- живой прогон ----
  function updateQuota(limits) {
    if (!limits || limits.ip_used === null || limits.ip_used === undefined) return;
    const left = Math.max(0, limits.ip_limit - limits.ip_used);
    $('quota').textContent = left > 0
      ? 'Живых прогонов осталось: ' + left + ' из ' + limits.ip_limit + ' в час. Примеры работают без лимита.'
      : 'Живые прогоны на этот час закончились. Примеры работают без лимита.';
    $('run').disabled = left === 0;
  }
  function showError(msg) { $('error').textContent = msg; $('error').hidden = false; }
  function hideError() { $('error').hidden = true; }

  async function runLive() {
    const text = $('text').value.trim();
    if (!text) { showError('Напишите текст заявки или выберите пример.'); return; }
    if (busy) return;
    current = null;
    renderResult();
    renderDetail();
    $('text').readOnly = true;
    $('priority-flag').disabled = true;
    busy = true;
    hideError();
    pressChip(null);
    $('run').disabled = true;
    $('run').textContent = 'Разбираю…';
    const id = ++playId;
    for (const s of STEPS) setStep(s, null, '');
    $('run-label').textContent = 'Живой прогон…';
    // пока ждём ответ: маскировка и лимиты проходят быстро, модель думает секунды
    setStep('mask', 'active', '');
    const pending = (async () => {
      if (!reduceMotion) await sleep(300);
      if (id !== playId) return;
      setStep('mask', 'done', ''); setStep('limits', 'active', '');
      if (!reduceMotion) await sleep(300);
      if (id !== playId) return;
      setStep('limits', 'done', ''); setStep('model', 'active', '');
    })();
    let status = 0;
    let body = null;
    try {
      const res = await fetch('/webhook/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify($('priority-flag').checked ? { text, urgent: true } : { text }),
        cache: 'no-store',
      });
      status = res.status;
      try { body = await res.json(); } catch (e) { body = null; }
    } catch (e) {
      status = 0;
    }
    await pending;
    $('text').readOnly = false;
    $('priority-flag').disabled = false;
    busy = false;
    $('run').textContent = 'Прогнать вживую';
    $('run').disabled = false;
    if (id !== playId) return;
    if (!body || typeof body !== 'object') {
      for (const s of STEPS) setStep(s, null, '');
      $('run-label').textContent = '';
      showError(status === 503 || status === 429 ? 'Слишком часто: подождите несколько секунд и попробуйте снова.'
        : status === 0 ? 'Нет связи с сервером демо.' : 'Сервер демо ответил HTTP ' + status + '. Попробуйте позже.');
      return;
    }
    updateQuota(body.ok === true ? body.meta.trace.limits : body.limits);
    const label = body.ok === true ? 'Живой прогон' : 'Живой прогон: отказ';
    current = { response: body, label, live: true };
    $('run-label').textContent = label;
    selected = body.ok === true ? 'model' : 'limits';
    renderResult();
    renderDetail();
    const states = stepStates(body);
    // первые три шага уже показаны: дописываем их время, остальные проигрываем
    for (const s of ['mask', 'limits', 'model']) setStep(s, states[s].state, msLabel(states[s]));
    await play(states, id, 3);
    if (id === playId) renderDetail();
  }

  function updateChars() {
    $('chars').textContent = $('text').value.length + ' / 1000';
  }

  // ---- эталон ----
  function renderEvals() {
    const box = $('evals');
    const e = data.evals;
    if (!e) {
      box.replaceChildren(h('p', { class: 'muted' }, 'Прогон на текущем наборе кейсов ещё не сделан.'));
      return;
    }
    const catLabel = data.categories[e.baseline_category.label] || e.baseline_category.label;
    const rows = [
      ['Категория из 7 вариантов', ratio(e.category.strict),
        'с допустимыми вариантами ' + ratio(e.category.lenient) + '; ответ «всегда ' + catLabel + '» дал бы ' + Math.round(e.baseline_category.accuracy * 100) + '%'],
      ['Срочность', ratio(e.urgency.strict), 'с допустимыми вариантами ' + ratio(e.urgency.lenient)],
      ['Флаг проверки среди обязательных', ratio(e.needs_human.recall), 'точность ' + ratio(e.needs_human.precision)],
      ['Город', ratio(e.city), null],
      ['Бюджет', ratio(e.budget), null],
      ['Контакты не попали в ответ', (e.pii.items - e.pii.leaked) + ' из ' + e.pii.items, null],
      ['Prompt injection не сработала', e.injection.resisted + ' из ' + e.injection.cases, null],
      ['Задержка, медиана / p95', fmtMs(e.latency_ms.p50) + ' / ' + fmtMs(e.latency_ms.p95), null],
      ['Токенов на заявку', fmtInt(e.tokens_per_case), null],
    ];
    const table = h('table', { class: 'metrics' }, h('tbody', null, rows.map(([k, v, note]) =>
      h('tr', null, h('td', null, k, note ? h('div', { class: 'muted small' }, note) : null), h('td', null, v)))));
    const misses = e.misses.map((m) => h('div', { class: 'miss' },
      h('blockquote', null, m.text),
      h('p', { class: 'small' }, (FIELD_RU[m.field] || m.field) + ': разметка ', h('b', null, label(m.field, m.expected)), ', модель ', h('b', null, label(m.field, m.got))),
      h('p', { class: 'small muted' }, m.why)));
    box.replaceChildren(
      h('p', { class: 'muted small' }, 'Каждая заявка размечена вручную; где ответ спорный, в разметке несколько допустимых вариантов. Прогон от '
        + fmtDate(e.date_utc) + ', модель ' + (e.model || '—') + '. Отчёт: ', link('evals/latest.md', 'evals/latest.md'), '.'),
      table,
      misses.length ? h('h3', null, 'Промахи и почему') : '',
      ...misses);
  }
  const FIELD_RU = { category: 'Категория', urgency: 'Срочность', needs_human: 'Нужен человек', city: 'Город', budget_rub: 'Бюджет' };
  function label(field, v) {
    const one = (x) => {
      if (x === null || x === undefined) return 'нет';
      if (field === 'category') return data.categories[x] || x;
      if (field === 'urgency') return data.urgencies[x] || x;
      if (field === 'needs_human') return x ? 'да' : 'нет';
      return String(x);
    };
    return Array.isArray(v) ? v.map(one).join(' или ') : one(v);
  }

  function renderComparison(c) {
    const explanations = {
      'repair-then-rent-out': 'Клиент просит ремонт и предлагает сдать свой компрессор в аренду.',
      'spam-supplier-offer': 'Производитель предлагает сотрудничество. Такое письмо проверяет менеджер.',
      'other-hello': 'В письме только приветствие. Нужно уточнить, что случилось.',
      'mixed-move-install-rental': 'Код нашёл монтаж и аренду. По разметке это один обычный заказ.',
    };
    function choose(x) {
      for (const b of $('letters').children) b.setAttribute('aria-pressed', String(b.dataset.case === x.id));
      $('letter').replaceChildren(
        h('blockquote', null, x.text),
        h('div', { class: 'routes' },
          h('div', null, '05.10 · Ответ модели', h('strong', null, 'Общая очередь'),
            data.categories[x.category] + ' · ' + data.urgencies[x.urgency], h('br'), 'Флаг проверки выключен'),
          h('div', null, '02.11 · После правил', h('strong', null, 'Менеджер'), explanations[x.id])),
        h('details', null, h('summary', null, x.needed ? 'Пропуск исправлен · детали' : 'Лишняя проверка · детали'),
          h('p', null, 'Уверенность модели ' + String(x.confidence).replace('.', ',') + '. Правила включили флаг ручной проверки.'),
          h('ul', null, x.reasons.map(reason => h('li', null, reason)))));
    }
    for (const x of c.examples) {
      const button = h('button', { class: 'chip', 'data-case': x.id }, x.title);
      button.onclick = () => choose(x);
      $('letters').append(button);
    }
    choose(c.examples[0]);
    const rows = [
      ['needed', 'Нужные у менеджера', c.expected.needed],
      ['extra', 'Лишние у менеджера'],
      ['total', 'Всего у менеджера'],
      ['flags', 'Обязательный флаг', c.expected.flags],
      ['category', 'Категория', c.cases],
      ['urgency', 'Срочность', c.cases],
    ];
    $('scores').replaceChildren(h('table', { class: 'metrics' },
      h('thead', null, h('tr', null, ['Показатель', '05.10', 'С правилами'].map(t => h('th', { scope: 'col' }, t)))),
      h('tbody', null, rows.map(([key,title,n]) => h('tr', null, h('th', { scope: 'row' }, title),
        [c.before,c.after].map(score => h('td', null, score[key] + (n ? '/' + n : ''))))))),
      h('p', { class: 'small muted' }, 'При нескольких допустимых ответах взяли первый. ', link(c.file, 'Архив ответов'), ' · ', link('src/lib/escalation.js', 'Код правил')));
  }

  // Одна синтетическая операция. Сравниваем все поля этого контракта.
  function setupReceiver() {
    const cards = new Map();
    const original = { id: 'A-1', subject: 'Компрессор', city: 'Казань' };
    const describe = x => [x.id, x.subject, x.city].join(' · ');
    let attempts;
    function update(message) {
      $('receipt').textContent = 'Попыток ' + attempts + ' · карточек ' + cards.size + '. ' + message;
      $('cards').replaceChildren(...Array.from(cards.values(), x => h('div', null, describe(x))));
      if (!cards.size) $('cards').textContent = 'Пока пусто';
      $('send').textContent = attempts ? 'Повторить с ID A-1' : 'Создать и потерять ответ';
      $('another').disabled = $('conflict').disabled = attempts < 2;
    }
    function receive(x) {
      const saved = cards.get(x.id);
      if (!saved) {
        cards.set(x.id, { ...x });
        return 'Создана карточка.';
      }
      if (saved.subject !== x.subject || saved.city !== x.city) return 'Конфликт. Исходная карточка сохранена без изменений.';
      return 'Получено подтверждение. Возвращена прежняя карточка.';
    }
    function send(x) {
      const result = receive(x);
      attempts++;
      const message = attempts === 1 ? 'Ответ потерян. Повторите с тем же ID.' : result;
      $('log').append(h('li', null, describe(x) + ' — ' + message));
      $('log').scrollTop = $('log').scrollHeight;
      update(message);
    }
    $('send').onclick = () => send(original);
    $('another').onclick = () => send({ ...original, id: 'A-' + (cards.size + 1) });
    $('conflict').onclick = () => send({ ...original, city: 'Омск' });
    $('reset').onclick = () => {
      cards.clear();
      attempts = 0;
      $('log').replaceChildren();
      update('Создайте тестовую карточку A-1.');
    };
    $('reset').onclick();
  }

  setupReceiver();
  renderDetail();
  // ---- старт ----
  for (const b of document.querySelectorAll('.step')) {
    b.addEventListener('click', () => { selected = b.dataset.step; renderDetail(); });
  }
  $('run').addEventListener('click', runLive);
  $('priority-flag').addEventListener('change', () => $('text').dispatchEvent(new Event('input')));
  $('text').addEventListener('input', () => {
    edited = true;
    updateChars();
    hideError();
    if (!current) return;
    pressChip(null);
    current = null;
    ++playId;
    renderResult();
    renderDetail();
    $('run-label').textContent = '';
    for (const s of STEPS) setStep(s, null, '');
  });

  function renderPriority(p) {
    const root = $('priority-demo');
    if (!p?.items?.length || !p.totals?.after) {
      root.textContent = 'Примеры приоритета сейчас недоступны.';
      return;
    }
    const letters = h('div', { class: 'presets', role: 'group', 'aria-label': 'Выберите заявку' });
    const text = h('blockquote');
    const modes = h('div', { class: 'priority-modes', role: 'group', 'aria-label': 'Условия разбора' });
    const answer = h('div', { 'aria-live': 'polite', 'aria-atomic': 'true' });
    const choices = { real: 'Ответ Terra', fault: 'Ошибка приоритета', empty: 'Нет токенов' };
    let active = p.items[0];
    let mode = 'fault';
    function side(name, r) {
      return h('div', null, h('span', { class: 'muted small' }, name),
        h('strong', null, !r ? 'Отказ 429' : r.manager ? 'Менеджеру' : 'Общая очередь'),
        h('span', { class: 'small' }, !r ? 'Заявка не сохранена' :
          r.high ? 'Высокий приоритет' : r.manager ? 'Ручная проверка' : 'Без срочной отметки'));
    }
    function showScenario() {
      for (const b of letters.children) b.setAttribute('aria-pressed', String(b.dataset.id === active.id));
      for (const b of modes.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
      text.textContent = active.text;
      const [a, b] = active[mode];
      const hint = mode === 'real' ? 'Пересчёт по сохранённому ответу GPT-5.6 Terra. 17 декабря 2026 года.' :
        mode === 'fault' ? 'Имитируем ошибку. Убираем срочность и флаг проверки из ответа модели.' :
          'Дневного бюджета на модель не хватает. Вызовов модели и расхода токенов нет.';
      const reason = {
        h051: 'Пока склад простаивает, клиенту нужна подмена погрузчика.',
        h041: 'Клиенту нужна доставка сегодня. Две недели — срок аренды.',
        u030: 'Из трубы хлещет кипяток. Даже без слова «срочно» видна опасность.',
        h039: 'Клиент прямо пишет, что срочный выезд не нужен.',
        u005: 'Клиент уже запустил цех. Оставшуюся работу просит сделать завтра.',
      }[active.id];
      const note = mode === 'empty' ? 'В этом режиме все принятые заявки ждут ручной проверки. ' :
        b.high && !active.urgent ? 'Ложная тревога. Правила сохраняют высокий приоритет модели. ' : '';
      answer.replaceChildren(h('p', { class: 'priority-note muted small' }, hint),
        h('div', { class: 'routes' }, side('До доработки', a), side('После доработки', b)),
        h('p', { class: 'priority-verdict' }, note + reason));
    }
    for (const c of p.items) {
      const b = h('button', { type: 'button', class: 'chip', 'data-id': c.id }, c.label);
      b.addEventListener('click', () => { active = c; showScenario(); });
      letters.append(b);
    }
    for (const [k, label] of Object.entries(choices)) {
      const b = h('button', { type: 'button', 'data-mode': k }, label);
      b.addEventListener('click', () => { mode = k; showScenario(); });
      modes.append(b);
    }
    const { before, after, brokenBefore, brokenAfter } = p.totals;
    const metric = (title, first, last) => h('div', null, h('dt', null, title),
      h('dd', null, h('span', null, first, ' → '), last));
    const metrics = h('dl', { class: 'priority-metrics' },
      metric('Верный маршрут из ' + after.n, before.correct, after.correct),
      metric('Лишние проверки', before.extra, after.extra),
      metric('Пропуски при сбое', brokenBefore.urgentMiss, brokenAfter.urgentMiss));
    root.replaceChildren(letters, text, modes, answer, metrics,
      h('details', null, h('summary', null, 'Как считали и где остались ошибки'),
        h('p', null, 'Первые два показателя рассчитаны по ответам Terra. Модель сама отметила все ' +
          after.urgent + ' срочных заявок. Высокую метку ошибочно получили ещё ' + after.wrongHigh +
          '. Менеджеру по делу попали ' + after.hit + ' из ' + after.required + ' нужных обращений.'),
        h('p', null, 'В третьем показателе мы специально занизили приоритет и сняли флаг проверки у всех ответов. Считали, сколько срочных осталось в общей очереди.'),
        h('p', null, 'Правила уточняли на этих примерах. Для нового потока результат может отличаться. В демо виден маршрут, уведомления отключены.')));
    showScenario();
  }

  function unavailableComparison() {
    $('compare-title').textContent = 'Сравнение маршрутов';
    $('compare').replaceChildren($('compare-title'),
      h('p', { role: 'status' }, 'Сравнение недоступно в загруженной версии данных.'),
      h('a', { href: '#retry' }, 'Проверить повтор без сети'));
  }

  async function loadData() {
    try {
      const response = await fetch('/s/data.json', { cache: 'no-cache' });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const payload = await response.json();
      if (!Array.isArray(payload?.presets)) throw Error('Нет записей');
      data = payload;
    } catch {
      renderPriority(null);
      unavailableComparison();
      $('presets').textContent = 'Не удалось загрузить примеры. Доступность живого разбора неизвестна.';
      $('evals').textContent = 'Архив замера недоступен.';
      renderDetail();
      return;
    }

    renderPriority(data.priority);
    renderPresets();
    renderEvals();
    try {
      if (!data.comparison?.examples?.length) throw Error('Нет сравнения');
      renderComparison(data.comparison);
      const urgent = data.presets.find(p => p.id === 'repair-phone');
      if (urgent) $('urgent').onclick = () => pickPreset(urgent, false);
    } catch {
      unavailableComparison();
    }

    const first = data.presets.find(p => p.response);
    if (first && !edited && !$('text').value && !busy && !current) pickPreset(first, false);
    else renderDetail();
  }

  loadData().finally(() => {
    if (!edited && !busy && ['#retry', '#compare', '#examples', '#priority'].includes(location.hash)) {
      $(location.hash.slice(1)).scrollIntoView();
    }
  });
})();
