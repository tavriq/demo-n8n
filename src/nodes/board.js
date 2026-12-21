// Доска: последние 20 заявок + срочность и токены за сегодня. Весь текст пользователя и модели
// экранируется; внешних ресурсов и скриптов нет (CSP: default-src 'none', разрешены
// только встроенные стили). Текст спама, жалоб, неясных заявок и заявок с грубой
// лексикой не показывается.
const pick = (name) => $(name).all().map((i) => i.json).filter((r) => r && r.ts !== undefined && r.ts !== null);
// Сначала ограничиваем список по времени. Из дневной выборки берём только итоги.
const latest = pick('Последние 20').sort((a, b) => Number(b.ts) - Number(a.ts)).slice(0, 20);
const today = pick('Расход за сегодня');
const isUrgent = (r) => r.urgency === 'high';
const urgent = latest.filter(isUrgent);
const rest = latest.filter((r) => !isUrgent(r));
const urgentToday = today.filter(isUrgent).length;

const env = (name, def) => {
  const v = $env[name];
  return v === undefined || v === null || String(v).trim() === '' ? def : String(v).trim();
};
const price = (name) => {
  const v = env(name, '');
  const n = Number(v.replace(',', '.'));
  return v !== '' && Number.isFinite(n) && n >= 0 ? n : null;
};
const configuredBudget = Number(env('DAILY_TOKEN_BUDGET', '200000'));
const budget = Number.isFinite(configuredBudget) && configuredBudget >= 0 ? Math.round(configuredBudget) : 200000;
const tokensIn = today.reduce((s, r) => s + (Number(r.tokens_in) || 0), 0);
const tokensOut = today.reduce((s, r) => s + (Number(r.tokens_out) || 0), 0);
const used = tokensIn + tokensOut;
const pct = budget > 0 ? Math.min(100, Math.round((used / budget) * 100)) : null;
// рубли только при заданных ценах: цены провайдера в коде не зашиты
const rub = costRub(tokensIn, tokensOut, price('PRICE_RUB_PER_1M_INPUT'), price('PRICE_RUB_PER_1M_OUTPUT'));
const model = env('LLM_MODEL', env('LLM_MODEL_SMART', ''));
const forced = env('TRIAGE_FORCE_MOCK', 'false').toLowerCase() === 'true';
const live = env('LLM_API_KEY', '') !== '' && env('LLM_BASE_URL', '') !== '' && model !== '' && !forced;
const modeNow = live ? 'LLM (' + model + ')'
  : (forced ? 'mock: модель отключена настройкой, работает заглушка по ключевым словам'
    : 'mock · для модели не хватает настроек, разбор по ключевым словам');
const tz = 'Europe/Moscow';

const cut = (s, n) => {
  const t = String(s == null ? '' : s);
  return t.length > n ? t.slice(0, n) + '…' : t;
};

const card = (r) => {
  const when = DateTime.fromMillis(Number(r.ts)).setZone(tz).toFormat('dd.MM HH:mm');
  const needsHuman = [true, 'true', 1, '1'].includes(r.needs_human);
  const category = Object.hasOwn(LABEL_CATEGORY, r.category) ? r.category : 'other';
  const urgency = Object.hasOwn(LABEL_URGENCY, r.urgency) ? r.urgency : 'unknown';
  const tags = [
    '<span class="tag cat-' + escapeHtml(category) + '">' + escapeHtml(LABEL_CATEGORY[category]) + '</span>',
    '<span class="tag urg-' + escapeHtml(urgency) + '">' + (LABEL_URGENCY[urgency] ?
      escapeHtml(LABEL_URGENCY[urgency]) + ' срочность' : 'срочность не указана') + '</span>',
    needsHuman ? '<span class="tag human">нужен человек</span>' : '',
    // имя модели рядом с режимом: строки проверок на заглушке API (fake-model) видно сразу
    '<span class="tag mode">' + escapeHtml(r.mode + (r.mode !== 'mock' && r.model ? ' · ' + String(r.model).split('/').pop() : '')) + '</span>',
  ].join('');
  const hidden = hiddenReason({ ...r, needs_human: needsHuman }) || (category === 'complaint' ? 'жалоба' : null);
  if (hidden) {
    return [
      '<article class="card hidden">',
      '<div class="row"><time>' + escapeHtml(when) + '</time><div class="tags">' + tags + '</div></div>',
      '<p class="muted">Текст скрыт: ' + escapeHtml(hidden) + '.</p>',
      '</article>',
    ].join('');
  }
  const facts = [];
  if (r.city) facts.push('город: ' + escapeHtml(r.city));
  if (r.budget_rub !== null && r.budget_rub !== undefined && r.budget_rub !== '') facts.push('бюджет: ' + escapeHtml(r.budget_rub) + ' ₽');
  if (Number(r.pii_masked) > 0) facts.push('скрыто контактов: ' + escapeHtml(r.pii_masked));
  return [
    '<article class="card">',
    '<div class="row"><time>' + escapeHtml(when) + '</time><div class="tags">' + tags + '</div></div>',
    '<p class="summary">' + escapeHtml(r.summary) + '</p>',
    '<p class="next"><b>Дальше:</b> ' + escapeHtml(r.next_step) + '</p>',
    facts.length ? '<p class="facts">' + facts.join(' · ') + '</p>' : '',
    '<blockquote>' + escapeHtml(cut(r.text_masked, 200)) + '</blockquote>',
    '</article>',
  ].join('');
};

const group = (title, rows, priority = false) => [
  priority ? '<section class="priority">' : '<section>',
  '<h3>' + escapeHtml(title) + ' <span class="count">' + rows.length + '</span></h3>',
  rows.map(card).join('\n'),
  '</section>',
].join('\n');

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Доска заявок · Демо на n8n</title>
<style>
:root{--bg:#f6f7f9;--fg:#1d2330;--muted:#5d6676;--card:#fff;--line:#e2e5ea;--accent:#2f6fde;--warn:#b5432b;--ok:#2d7a4f;--chip:#eef1f5}
@media (prefers-color-scheme:dark){:root{--bg:#14171c;--fg:#e6e9ee;--muted:#9aa3b2;--card:#1d2128;--line:#2c323b;--accent:#7aa7ff;--warn:#ff8a70;--ok:#6fcf97;--chip:#262b33}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px 48px;overflow-wrap:anywhere}
h1{font-size:22px;margin:0 0 4px}
h2{font-size:18px;margin:0}
h3{font-size:15px;margin:18px 0 8px}
.demo{font-weight:600;font-size:13px;color:var(--muted);margin:0 0 4px}
.lead{color:var(--muted);margin:0 0 16px}
.panel{display:grid;grid-template-columns:1fr 2fr;gap:16px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:20px}
.daily{border-right:1px solid var(--line);padding-right:16px}
.daily h2{font-size:15px}
.total{font-variant-numeric:tabular-nums}
.total strong{font-size:26px}
.has-urgent strong,.priority h3{color:var(--warn)}
.count{font-size:13px;font-weight:500;display:inline-block;background:var(--chip);padding:1px 8px;border-radius:999px;vertical-align:middle}
@media(max-width:600px){
  main{padding:16px 12px 32px}
  .panel{grid-template-columns:1fr;gap:12px}
  .daily{border-right:0;padding:0 0 12px;border-bottom:1px solid var(--line)}
}
.meter{height:8px;background:var(--chip);border-radius:4px;overflow:hidden;margin-top:8px}
.meter span{display:block;height:100%;background:var(--accent)}
.small{color:var(--muted);font-size:13px;margin:6px 0 0}
a{color:var(--accent)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:10px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
time{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
.tags{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.tag{font-size:12px;padding:2px 8px;border-radius:999px;background:var(--chip)}
.tag.human{color:var(--warn);font-weight:600}
.tag.urg-high{color:var(--warn);font-weight:600}
.priority .card{border-left:3px solid var(--warn)}
.tag.mode{font-family:ui-monospace,Menlo,monospace}
.summary{margin:8px 0 4px;font-weight:600}
.next{margin:0 0 4px}
.facts{margin:0 0 4px;color:var(--muted);font-size:13px}
blockquote{margin:8px 0 0;padding:6px 10px;border-left:3px solid var(--line);color:var(--muted);font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
.empty{color:var(--muted);text-align:center;padding:24px}
.muted{color:var(--muted);margin:8px 0 0;font-size:13px}
.card.hidden{opacity:.85}
</style>
</head>
<body>
<main>
<p class="demo">Публичное демо на n8n</p>
<h1>Доска заявок</h1>
<p class="lead">Карточки видны всем. Для проверки используйте вымышленные данные. <a href="../form/triage-demo" target="_top">Ввести пример заявки</a></p>
<section class="panel" aria-label="Сегодня по Москве">
<div class="daily">
<h2>Срочных сегодня</h2>
<div class="total${urgentToday ? ' has-urgent' : ''}"><strong>${formatInt(urgentToday)}</strong> из ${formatInt(today.length)}</div>
<p class="small">С начала дня по Москве, включая заявки за пределами списка</p>
</div>
<div>
<div>Токенов сегодня: <b>${escapeHtml(formatInt(used))}</b> из ${escapeHtml(formatInt(budget))}${rub !== null ? ' · ≈ ' + escapeHtml(formatRub(rub)) + ' по ценам из настроек' : ''}</div>
${pct === null ? '' : '<div class="meter" role="img" aria-label="' + pct + '% дневного лимита токенов"><span style="width:' + pct + '%"></span></div>'}
<p class="small">Режим по настройкам · ${escapeHtml(modeNow)}. Лимиты: ${escapeHtml(env('RATE_LIMIT_PER_IP_HOUR', '5'))} заявок в час с адреса, ${escapeHtml(env('RATE_LIMIT_GLOBAL_HOUR', '60'))} в час через форму.</p>
</div>
</section>
<h2>Последние заявки <span class="count">${latest.length} из 20</span></h2>
<p class="small">Сначала заявки с высокой срочностью. В каждой группе новые идут первыми. Метка «нужен человек» означает, что стоит проверить заявку вручную.</p>
${latest.length ? group('Высокая срочность', urgent, true) : ''}
${rest.length ? group('Остальные заявки', rest) : ''}
${latest.length ? '' : '<p class="empty">Пока пусто.</p>'}
</main>
</body>
</html>`;

return [{ json: { html } }];
