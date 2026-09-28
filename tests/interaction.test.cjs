const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');

test('two corrections followed by two undo commands return the original food', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  for (const text of ['\u6539700', '\u6539800', '\u5fa9\u539f', '\u5fa9\u539f']) r.dispatch(r.textEvent(text));
  assert.equal(r.c.getEffectiveMealCalories(r.rows('MealLogs')[0]), 500);
  assert.equal(r.rows('ProcessedEvents').filter(x => x.status === 'failed').length, 0);
});

test('body edit button followed by weight input corrects directly then releases edit focus', () => {
  const r = runtime();
  r.dispatch(r.textEvent('\u9ad4\u91cd75'));
  const body = r.rows('BodyMetrics')[0];
  const click = r.textEvent(''); click.type = 'postback'; click.postback = { data: `v2|edit_body|${body.id}|${body.version}` };
  r.dispatch(click); r.dispatch(r.textEvent('\u9ad4\u91cd74'));
  assert.equal(r.rows('BodyMetrics').length, 1);
  assert.equal(r.rows('PendingActions').filter(x => x.status === 'pending').length, 0);
  assert.equal(r.rows('BodyMetrics')[0].weight_kg, 74);
  r.dispatch(r.textEvent('\u9ad4\u91cd73'));
  assert.equal(r.rows('BodyMetrics').length, 2);
  const updated = r.rows('BodyMetrics')[0];
  const editAgain = r.textEvent(''); editAgain.type = 'postback'; editAgain.postback = { data: `v2|edit_body|${updated.id}|${updated.version}` };
  r.dispatch(editAgain); r.dispatch(r.textEvent('\u9ad4\u91cd72'));
  r.dispatch(r.textEvent('\u5fa9\u539f')); r.dispatch(r.textEvent('\u9ad4\u91cd71'));
  assert.equal(r.rows('BodyMetrics').length, 3); assert.equal(r.rows('BodyMetrics')[0].weight_kg, 74);
});

test('three sequential undos work but an external version change still blocks undo', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  for (const text of ['\u6539700', '\u6539800', '\u6539900', '\u5fa9\u539f', '\u5fa9\u539f', '\u5fa9\u539f']) r.dispatch(r.textEvent(text));
  assert.equal(r.c.getEffectiveMealCalories(r.rows('MealLogs')[0]), 500);
  r.dispatch(r.textEvent('\u6539700'));
  const row = r.rows('MealLogs')[0]; row.version += 1; r.c.writeRecord('MealLogs', row, r.config);
  assert.throws(() => r.c.undoRecordChange('u1', r.c.getLatestUndoAction('u1', r.config), r.config));
});

test('failed LINE delivery retries saved output without repeating AI or food writes', () => {
  const r = runtime();
  r.ai({ type: 'nutrition_label', name: 'Milk', confidence: 'high', uncertainty_factors: [], serving_basis: 'per_serving', total: { calories_kcal: 100, protein_g: 6, carbs_g: 10, fat_g: 4 } });
  r.lineResponses.push({ status: 500 }, { status: 500 });
  const photo = r.textEvent(''); photo.message.type = 'image';
  assert.equal(r.dispatch(photo).ok, false);
  assert.equal(r.rows('MealLogs').length, 1);
  assert.equal(r.dispatch(photo).ok, true);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 1);
  const pushes = r.requests.filter(x => x.url.endsWith('/push'));
  assert.equal(pushes.length, 2); assert.equal(pushes[0].options.headers['X-Line-Retry-Key'], pushes[1].options.headers['X-Line-Retry-Key']);
});

test('split uploads, supplemental label, chat, deletion and undo preserve meal totals', () => {
  const r = runtime();
  const upload = calories => {
    r.ai({ type: 'nutrition_label', name: 'Food ' + calories, confidence: 'high', uncertainty_factors: [], serving_basis: 'per_serving', total: { calories_kcal: calories, protein_g: 10, carbs_g: 10, fat_g: 4 } });
    const photo = r.textEvent(''); photo.message.type = 'image'; r.dispatch(photo);
  };
  upload(100); upload(200); upload(300);
  const summary = () => r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config);
  assert.equal(summary().mealCount, 1); assert.equal(summary().foodCount, 3); assert.equal(summary().totalCalories, 600);
  const food = r.rows('MealLogs')[0];
  const click = r.textEvent(''); click.type = 'postback'; click.postback = { data: `v2|label|${food.id}|${food.version}` }; r.dispatch(click);
  upload(150); assert.equal(summary().foodCount, 3); assert.equal(summary().totalCalories, 650);
  r.ai({ intent: 'answer', reply: 'The three foods belong to one meal.', confidence: 'high' });
  r.dispatch(r.textEvent('Why is this one meal?'));
  assert.equal(summary().totalCalories, 650);
  r.dispatch(r.textEvent('\u4e0d\u8a18\u9304')); r.dispatch(r.textEvent('\u78ba\u8a8d'));
  assert.equal(summary().foodCount, 2);
  r.dispatch(r.textEvent('\u5fa9\u539f')); assert.equal(summary().foodCount, 3); assert.equal(summary().totalCalories, 650);
  r.dispatch(r.textEvent('\u5fa9\u539f')); assert.equal(summary().totalCalories, 600);
  assert.equal(r.rows('ProcessedEvents').filter(x => x.status !== 'done').length, 0);
});

test('accepted body shortcut retains water and score values instead of silently dropping them', () => {
  const r = runtime(); r.dispatch(r.textEvent('\u9ad4\u91cd75 \u6c34\u520655 \u8a55\u520680'));
  const row = r.rows('BodyMetrics')[0];
  assert.equal(row.weight_kg, 75); assert.equal(row.water_percent, 55); assert.equal(row.inbody_score, 80);
});

test('cancelling an explicit past meal stops assigning new photos to that date', () => {
  const r = runtime(); const yesterday = r.c.addDaysToDateString(r.c.todayDate(r.config), -1, r.config);
  r.c.executeOperation({ intent: 'set_meal', date: yesterday, label: 'Dinner' }, 'u1', r.config);
  r.dispatch(r.textEvent('\u53d6\u6d88'));
  r.ai({ type: 'nutrition_label', name: 'Milk', confidence: 'high', uncertainty_factors: [], serving_basis: 'per_serving', total: { calories_kcal: 100, protein_g: 6, carbs_g: 10, fat_g: 4 } });
  const photo = r.textEvent(''); photo.message.type = 'image'; r.dispatch(photo);
  assert.equal(r.rows('MealLogs')[0].date, r.c.todayDate(r.config));
});
