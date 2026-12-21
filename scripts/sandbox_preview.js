'use strict';

// Одна сборка из тех же записей, что и /s/data.json. Первое решение читается
// без JS. Остальные варианты храним в инертных <template> до выбора посетителя.
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const chips = (items, key, active = items[0]) => items.map(item =>
  '<button type="button" class="chip" data-' + key + '="' + esc(item.id) +
  '" aria-pressed="' + (item === active) + '" disabled>' + esc(item.title || item.label) + '</button>').join('\n        ');

const reasons = {
  h051: 'Пока склад простаивает, клиенту нужна подмена погрузчика.',
  h041: 'Клиенту нужна доставка сегодня. Две недели — срок аренды.',
  u030: 'Из трубы хлещет кипяток в проходе. Даже без слова «срочно» видна опасность.',
  h039: 'Клиент прямо пишет, что срочный выезд не нужен.',
  u005: 'Клиент уже запустил цех. Оставшуюся работу просит сделать завтра.',
};
const modes = {
  fault: 'Имитируем ошибку. Убираем срочность и флаг проверки из ответа модели.',
  real: 'Пересчёт по сохранённому ответу GPT-5.6 Terra от 17 декабря 2026 года.',
  empty: 'Дневного бюджета на модель не хватает. Вызовов модели и расхода токенов нет.',
};
function side(name, r) {
  const who = !r ? 'Отказ 429' : r.manager ? 'Менеджеру' : 'Общая очередь';
  const why = !r ? 'Заявка не сохранена' :
    r.high ? 'Высокий приоритет' : r.manager ? 'Ручная проверка' : 'Без срочной отметки';
  return '<div><span class="muted small">' + name + '</span><strong>' + who +
    '</strong><span class="small">' + why + '</span></div>';
}
function scenario(x, mode) {
  const [a, b] = x[mode];
  const note = mode === 'empty' ? 'В этом режиме все принятые заявки ждут ручной проверки. ' :
    b.high && !x.urgent ? 'Ложная тревога. Правила сохраняют высокий приоритет модели. ' : '';
  if (!reasons[x.id]) throw Error('Нет объяснения для ' + x.id);
  return '<p class="priority-note muted small">' + modes[mode] + '</p>' +
    '<div class="routes">' + side('До доработки', a) + side('После доработки', b) + '</div>' +
    '<p class="priority-verdict">' + note + reasons[x.id] + '</p>';
}
function metric(label, from, to) {
  return '<div><dt>' + label + '</dt><dd><span>' + from + ' → </span>' + to + '</dd></div>';
}
function priority({ items, totals }) {
  const { model, before, after, brokenBefore, brokenAfter } = totals;
  if (model.n !== 200 || model.high !== model.urgent || after.urgentMiss !== 0 ||
      ![before, after, brokenBefore, brokenAfter].every(r => r.n === model.n)) {
    throw Error('Проверьте размер выборки и описание пропусков в методике');
  }
  const [first] = items;
  const templates = items.flatMap(item => Object.keys(modes).map(mode =>
    [item.id + '-' + mode, scenario(item, mode)]));
  const buttons = items.map((x, i) => '<button type="button" class="chip" data-id="' + esc(x.id) +
    '" data-text="' + esc(x.text) + '" aria-pressed="' + (i === 0) + '" disabled>' + esc(x.label) + '</button>');
  return [
    '<div class="presets" role="group" aria-label="Выберите заявку">', ...buttons, '</div>',
    '<blockquote>' + esc(first.text) + '</blockquote>',
    '<div class="priority-modes" role="group" aria-label="Условия разбора">',
    '<button type="button" data-mode="real" aria-pressed="false" disabled>Ответ Terra</button>',
    '<button type="button" data-mode="fault" aria-pressed="true" disabled>Ошибка приоритета</button>',
    '<button type="button" data-mode="empty" aria-pressed="false" disabled>Нет токенов</button>',
    '</div>',
    switcher('priority-answer', templates),
    '<dl class="priority-metrics">',
    metric('Верный маршрут из ' + after.n, before.correct, after.correct),
    metric('Лишние проверки', before.extra, after.extra),
    metric('Пропуски при сбое', brokenBefore.urgentMiss, brokenAfter.urgentMiss),
    '</dl>',
    '<details><summary>Как считали и где остались ошибки</summary>',
    '<p id="priority-method">Сравнили две версии правил на одних и тех же ответах GPT-5.6 Terra от 17 декабря 2026 года. По разметке менеджеру нужны срочные письма и те, где требуется ручная проверка.</p>',
    '<p>Модель распознала ' + model.high + ' из ' + model.urgent + ' срочных заявок. Ещё ' + model.wrongHigh + ' получили высокую метку по ошибке.</p>',
    '<p>С новыми правилами к менеджеру попали ' + after.hit + ' из ' + after.required + ' нужных обращений. Пропущены ' + after.miss + ' несрочных писем.</p>',
    '<p>В третьем замере имитировали сбой. Всем ответам присвоили обычную срочность и сняли флаг проверки. Считали срочные письма в общей очереди.</p>',
    '<p>Правила уточняли на этих примерах. На новых письмах результат может отличаться. Уведомления отключены.</p></details>',
  ].join('\n      ');
}

// Первый вариант остаётся видимым и при выключенных скриптах.
function switcher(id, variants) {
  const [[first, content], ...rest] = variants;
  return '<div id="' + id + '" aria-live="polite" aria-atomic="true" data-initial="' + esc(first) + '">' + content + '</div>\n      ' +
    rest.map(([key, html]) => '<template id="' + esc(id + '-' + key) + '">' + html + '</template>').join('\n      ');
}

function comparison(data) {
  const c = data.comparison;
  const explanations = {
    'repair-then-rent-out': 'Клиент просит ремонт и предлагает сдать свой компрессор в аренду.',
    'spam-supplier-offer': 'Производитель предлагает сотрудничество. Такое письмо проверяет менеджер.',
    'other-hello': 'В письме только приветствие. Нужно уточнить, что случилось.',
    'mixed-move-install-rental': 'Код нашёл монтаж и аренду. По разметке это один обычный заказ.',
  };
  const variants = c.examples.map(x => {
    if (!explanations[x.id]) throw Error('Нет объяснения для ' + x.id);
    return [x.id, '<blockquote>' + esc(x.text) + '</blockquote><div class="routes">' +
      '<div>05.10 · Ответ модели<strong>Общая очередь</strong>' + esc(data.categories[x.category]) + ' · ' +
      esc(data.urgencies[x.urgency]) + '<br>Флаг проверки выключен</div>' +
      '<div>02.11 · После правил<strong>Менеджер</strong>' + explanations[x.id] + '</div></div>' +
      '<details><summary>' + (x.needed ? 'Пропуск исправлен' : 'Лишняя проверка') + ' · детали</summary>' +
      '<p>Уверенность модели ' + esc(String(x.confidence).replace('.', ',')) + '. Правила включили флаг ручной проверки.</p>' +
      '<ul>' + x.reasons.map(t => '<li>' + esc(t) + '</li>').join('') + '</ul></details>'];
  });
  const rows = [
    ['needed', 'Нужные у менеджера', c.expected.needed],
    ['extra', 'Лишние у менеджера'],
    ['total', 'Всего у менеджера'],
    ['flags', 'Обязательный флаг', c.expected.flags],
    ['category', 'Категория', c.cases],
    ['urgency', 'Срочность', c.cases],
  ];
  return [
    '<div class="presets" id="letters">' + chips(c.examples, 'case') + '</div>',
    switcher('letter', variants),
    '<p>В очередь менеджера попадают срочные заявки и те, которым нужна ручная проверка. Это видно на <a href="#examples" id="urgent">срочном ремонте</a>.</p>',
    '<div id="scores"><table class="metrics">',
    '<thead><tr><th scope="col">Показатель</th><th scope="col">05.10</th><th scope="col">С правилами</th></tr></thead><tbody>',
    ...rows.map(([key, title, n]) => '<tr><th scope="row">' + title + '</th>' +
      [c.before, c.after].map(score => '<td>' + score[key] + (n ? '/' + n : '') + '</td>').join('') + '</tr>'),
    '</tbody></table>',
    '<p class="small muted">При нескольких допустимых ответах взяли первый. ' +
      '<a href="https://github.com/tavriq/demo-n8n/blob/main/' + esc(c.file) + '" rel="noopener noreferrer">Архив ответов</a> · ' +
      '<a href="https://github.com/tavriq/demo-n8n/blob/main/src/lib/escalation.js" rel="noopener noreferrer">Код правил</a></p></div>',
  ].join('\n    ');
}

function presets(list) {
  const first = list.find(x => x.response);
  if (!first?.response.ok) throw Error('Нет первого записанного результата');
  const route = first.response.meta.trace.route;
  return '<div class="presets" id="presets">' + chips(list, 'id', first) + '</div>\n    ' +
    '<p id="destination" role="status"><strong>Адресат — ' + (route.to === 'manager' ? 'менеджер' : 'общая очередь') +
    '</strong> · ' + esc(route.reasons.join(', ') || 'Нет высокой срочности и флага проверки') + '. <a href="#result-card">Все поля</a></p>';
}

function editor(data) {
  const { text } = data.presets.find(p => p.response);
  const max = data.limits.max_chars;
  if (!text || !Number.isInteger(max) || text.length > max) throw Error('Проверьте длину первого письма');
  return [
    '<textarea id="text" readonly aria-describedby="board-warning" rows="4" maxlength="' + max + '" placeholder="Введите вымышленную заявку">' + esc(text) + '</textarea>',
    '<label class="manual-priority"><input type="checkbox" id="priority-flag" disabled> Нужна срочная проверка</label>',
    '<div class="row">',
    '  <span id="chars" class="muted">' + text.length + ' / ' + max + '</span>',
    '  <button type="button" id="run" class="primary" disabled>Прогнать вживую</button>',
    '</div>',
  ].join('\n    ');
}

// Тот же первый записанный ответ, который откроется после загрузки архива.
// Даже при медленном соединении заголовок и строки сразу занимают своё место.
function firstResult(data) {
  const { result: x, meta } = data.presets.find(p => p.response).response;
  const route = meta.trace.route;
  const rows = [
    ['Причина', route.reasons.join(', ') || 'Нет высокой срочности и флага проверки'],
    ['Категория', data.categories[x.category]], ['Срочность', data.urgencies[x.urgency]],
    ['Город', x.city || 'не указан'], ['Бюджет', x.budget_rub === null ? 'не указан' : String(x.budget_rub).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₽'],
    ['Суть', x.summary], ['Следующий шаг', x.next_step],
    ['Флаг проверки', x.needs_human ? 'да' : 'нет'], ['Уверенность', String(x.confidence).replace('.', ',')],
  ];
  return '<h2 id="result-title">Адресат — ' + (route.to === 'manager' ? 'менеджер' : 'общая очередь') + '</h2>\n    ' +
    '<dl class="result" id="result">' + rows.map(([k, v]) => '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>';
}

function preview(html, data) {
  const blocks = {
    priority: priority(data.priority), comparison: comparison(data), presets: presets(data.presets),
    editor: editor(data), result: firstResult(data),
  };
  for (const [name, markup] of Object.entries(blocks)) {
    const start = '<!-- build:' + name + ' -->';
    const end = '<!-- /build:' + name + ' -->';
    const head = html.split(start), tail = html.split(end);
    if (head.length !== 2 || tail.length !== 2 || html.indexOf(start) >= html.indexOf(end)) throw Error('Проверьте границы блока ' + name);
    html = head[0] + start + '\n    ' + markup + '\n    ' + end + tail[1];
  }
  return html;
}
module.exports = preview;
