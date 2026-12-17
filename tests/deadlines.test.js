'use strict';
const { reviewDeadline } = require('../scripts/review_deadlines');
const test = require('node:test');
const assert = require('node:assert/strict');

test('сигнал срочности только для общей очереди', () => {
  for (const s of ['В течение часа нужен мастер', 'СЕГОДНЯ, до 16:00.', 'Срочная установка', 'Цех сборки встал',
    'Сломался сервер, не можем работать', 'Простаиваем с обеда', 'Встала отгрузка. Нужен замер.']) {
    assert(reviewDeadline(s, 'queue', 'other'), s);
    assert.equal(reviewDeadline(s, 'manager', 'other'), null);
    assert.equal(reviewDeadline(s, 'queue', 'spam'), null);
    assert.equal(reviewDeadline(s, 'unexpected', 'other'), null);
  }
});
test('прошлое, перенос, расположение и цена не равны срочности', () => {
  for (const s of ['Вчера срочно нужен был инженер. Уже работает штатно.', 'Можно завтра, не срочно.',
    'Сегодня оплатили установку', 'Когда вам удобно?', 'Сегодня не надо', 'Авария устранена',
    'Сколько стоит станок?', 'Станок стоит на втором этаже', 'Плановая остановка линии',
    'Проектор в аренду на месяц', 'Не сегодня, а в среду.', 'Несрочный запрос', 'Техника стоит 3000 руб.',
    'Пока ничего не простаивает.', 'Если будет авария, к кому обращаться?', 'Машина простаивать не будет, времени достаточно. Не срочно.']) {
    assert.equal(reviewDeadline(s, 'queue', 'rental'), null, s);
  }
});
test('часть письма может описывать уже устранённую проблему', () => {
  assert.equal(reviewDeadline('Вчера встал цех. Срочно нужен и второй подшипник.', 'queue', 'repair'), 'explicit');
  assert.equal(reviewDeadline(null, 'queue', 'repair'), null);
  assert.equal(reviewDeadline('срочно '.repeat(400), 'queue', 'repair'), null);
});
