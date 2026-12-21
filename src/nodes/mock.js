// Mock-режим: заглушка по ключевым словам вместо LLM, 0 токенов.
const ctx = $input.first().json;
const triage = mockTriage(ctx.text_masked);
if (ctx.budget_review) {
  triage.needs_human = true;
  triage.next_step = 'Вручную проверить срочность и содержание заявки.';
}
return [{
  json: {
    ...ctx,
    triage,
    result_mode: 'mock',
    attempts: 0,
    tokens_in: 0,
    tokens_out: 0,
    llm_error: null,
    warnings: [],
    t_mock: Date.now(),
  },
}];
