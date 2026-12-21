// Mock-классификатор: детерминированная заглушка по ключевым словам.
// Работает, пока не заданы ключ и адрес LLM, чтобы весь контур (лимиты, журнал,
// доска, ответы) проверялся без расхода токенов. Качество LLM им не измеряется.
const MOCK_RULES = [
  // порядок = приоритет при равном числе совпадений
  ['spam', [/казино/i, /ставк[иа] на спорт/i, /крипт/i, /заработ(ок|ай|ать)/i, /пассивн\S* доход/i,
    /раскрутк/i, /продвижени\S* (сайт|бизнес)/i, /рассылк/i, /выигр/i, /приз/i, /https?:\/\//i, /www\./i, /t\.me\//i]],
  ['complaint', [/жалоб/i, /недовол/i, /ужасн/i, /отвратит/i, /верните/i, /возврат/i, /претензи/i,
    /обман/i, /испортил/i, /поцарапал/i, /не приехал/i, /опоздал/i, /хам/i, /некачествен/i, /плохо (смонтир|установ|отремонт|сделал)/i]],
  ['repair', [/ремонт/i, /почин/i, /слома/i, /не работает/i, /не включается/i, /не заводится/i, /неисправ/i,
    /поломк/i, /теч[её]т/i, /протека/i, /диагностик/i, /замен/i]],
  ['rental', [/аренд/i, /прокат/i, /взять на (день|сутки|неделю|месяц|выходные)/i, /в аренду/i]],
  ['installation', [/монтаж/i, /смонтир/i, /установ(ить|ка|ки|ку|ите|им)/i, /подключ(ить|ение|ите)/i,
    /повесить/i, /пусконаладк/i, /провести (свет|проводку|кабель|интернет)/i, /видеонаблюден/i]],
  ['consultation', [/подскажите/i, /консультац/i, /сколько стоит/i, /какая цена/i, /посоветуйте/i,
    /вопрос/i, /интересует/i, /можно ли/i, /хотел\S* бы узнать/i]],
];

const MOCK_CITIES = [
  ['Москва', /москв/i],
  ['Санкт-Петербург', /(санкт[- ]?петербург|петербург|(?<![а-яё])питер(?![а-яё])|(?<![а-яё])спб(?![а-яё]))/i],
  ['Новосибирск', /новосибирск/i],
  ['Екатеринбург', /(екатеринбург|(?<![а-яё])екб(?![а-яё]))/i],
  ['Казань', /казан[ьи]/i],
  ['Нижний Новгород', /нижн\S* новгород/i],
  ['Краснодар', /краснодар/i],
  ['Самара', /(?<![а-яё])самар[аеуы]/i],
  ['Ростов-на-Дону', /ростов/i],
  ['Уфа', /(?<![а-яё])уф[аеуы](?![а-яё])/i],
  ['Пермь', /(?<![а-яё])перм[ьи](?![а-яё])/i],
  ['Воронеж', /воронеж/i],
  ['Челябинск', /челябинск/i],
  ['Томск', /(?<![а-яё])томск/i],
  ['Омск', /(?<![а-яё])омск/i],
  ['Красноярск', /красноярск/i],
  ['Тюмень', /тюмен/i],
  ['Сочи', /(?<![а-яё])сочи(?![а-яё])/i],
  ['Калининград', /калининград/i],
  ['Тула', /(?<![а-яё])тул[аеуы](?![а-яё])/i],
  ['Ярославль', /ярославл/i],
];

const MOCK_NEXT_STEP = {
  repair: 'Позвонить клиенту, уточнить модель и неисправность, назначить выезд мастера.',
  rental: 'Проверить наличие техники на нужные даты и отправить клиенту условия аренды.',
  installation: 'Уточнить объект и оборудование, назначить замер и рассчитать стоимость монтажа.',
  consultation: 'Ответить на вопрос и предложить подходящую услугу.',
  complaint: 'Передать руководителю, связаться с клиентом сегодня и разобрать претензию.',
  spam: 'Не отвечать, пометить как спам.',
  other: 'Прочитать заявку вручную и определить, кому её передать.',
};

const CATEGORY_RU = {
  repair: 'Ремонт', rental: 'Аренда', installation: 'Монтаж', consultation: 'Консультация',
  complaint: 'Жалоба', spam: 'Спам', other: 'Другое',
};

function mockParseBudget(text) {
  const re = /(\d[\d  ]*(?:[.,]\d+)?)\s*(тыс\S*|т\.р\.?|к(?![а-яё])|млн|миллион\S*)?\s*(руб\S*|р\.|₽)?/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const numStr = m[1].replace(/[  ]/g, '').replace(',', '.');
    const mult = (m[2] || '').toLowerCase();
    const cur = m[3];
    const before = text.slice(Math.max(0, m.index - 25), m.index).toLowerCase();
    if (!mult && !cur && !/бюджет/.test(before)) continue;
    let value = parseFloat(numStr);
    if (!isFinite(value)) continue;
    if (mult.startsWith('тыс') || mult.startsWith('т.р') || mult === 'к') value *= 1000;
    if (mult.startsWith('млн') || mult.startsWith('миллион')) value *= 1000000;
    if (value <= 0) continue;
    return Math.round(value);
  }
  return null;
}

function mockTriage(text) {
  const t = String(text || '');
  let best = 'other';
  let bestHits = 0;
  for (const [cat, patterns] of MOCK_RULES) {
    const hits = patterns.filter((re) => re.test(t)).length;
    if (hits > bestHits) { best = cat; bestHits = hits; }
  }
  let urgency = 'normal';
  if (/(не срочно|несрочно|когда будет время|в течение месяца|на следующей неделе|в следующем месяце|планируем|заранее)/i.test(t)) urgency = 'low';
  if (prioritySignal(t, best)) urgency = 'high';

  let city = null;
  for (const [name, re] of MOCK_CITIES) { if (re.test(t)) { city = name; break; } }

  const confidence = best === 'other' ? 0.3 : (bestHits >= 2 ? 0.8 : 0.65);
  const words = t.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const head = words.slice(0, 14).join(' ') + (words.length > 14 ? '…' : '');
  const summary = (CATEGORY_RU[best] + ': ' + head).trim();
  const needs_human = best === 'complaint' || confidence < 0.6 || (best === 'spam' && confidence < 0.8);
  return {
    category: best,
    urgency,
    city,
    budget_rub: mockParseBudget(t),
    summary,
    next_step: MOCK_NEXT_STEP[best],
    needs_human,
    confidence,
  };
}
