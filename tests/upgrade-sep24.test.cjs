const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');
const result = (extra = {}) => ({ type: 'nutrition_summary', usage: 'unknown', name: 'Meal total', confidence: 'medium', uncertainty_factors: [], total: { calories_kcal: 1630, protein_g: 92.6, carbs_g: 141, fat_g: 69.4 }, ...extra });
const photo = r => { const e = r.textEvent(''); e.message.type = 'image'; return e; };

test('readable totals auto-record without a serving basis or confirmation, duplicate webhook does not call AI', () => {
  const r = runtime(), e = photo(r); r.ai(result()); r.dispatch(e); r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('MealLogs')[0].ai_calories, 1630);
  assert.equal(r.rows('ApiUsage').length, 1); assert.equal(r.rows('PendingActions').length, 0);
  assert.equal(r.rows('ProcessedEvents')[0].status, 'done');
  assert.equal(r.rows('UndoActions')[0].event_id, e.webhookEventId);
  assert.equal(r.rows('ApiUsage')[0].usage_origin, 'line');
});
test('nutrition text screenshot uses an explicitly labelled estimate without another question', () => {
  const r = runtime(); r.ai(result({ type: 'nutrition_reference', ranges: 'carbs 50-55 g', total: { calories_kcal: 240, protein_g: 2.75, carbs_g: 52.5, fat_g: 0.5 } })); r.dispatch(photo(r));
  assert.equal(r.rows('MealLogs')[0].carbs_g, 52.5); assert.equal(r.rows('MealLogs')[0].confidence, 'low');
  assert.match(r.rows('MealLogs')[0].user_note, /50-55/);
});
test('explicit daily total reference is not double-counted as another meal', () => {
  const r = runtime(); r.ai(result({ usage: 'reference' })); r.dispatch(photo(r));
  assert.equal(r.rows('MealLogs').length, 0); assert.equal(r.rows('ImageReferences').length, 1);
});
test('interrupted image resumes its parsed checkpoint with no second model request', () => {
  const r = runtime(), e = photo(r);
  r.seed('ProcessedEvents', { id: e.webhookEventId, user_id: 'u1', status: 'processing', checkpoint_json: JSON.stringify({ parsed: result() }) });
  r.dispatch(e); assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 0);
  assert.equal(r.rows('ProcessedEvents')[0].status, 'done');
});
test('interruption after a saved meal recovers without a second write or model request', () => {
  const r = runtime(), e = photo(r);
  r.seed('MealLogs', r.meal('saved', { line_message_id: e.message.id }));
  r.seed('ProcessedEvents', { id: e.webhookEventId, user_id: 'u1', status: 'processing', retry_key: 'retry' });
  r.dispatch(e); assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 0);
  assert.equal(r.rows('ProcessedEvents')[0].status, 'done');
});
test('lease belongs to the token, and stable IDs survive row insertion', () => {
  const r = runtime(), lease = r.c.acquireInboxLease(); assert.ok(lease);
  assert.equal(r.c.acquireInboxLease(), null); r.c.releaseInboxLease('other'); assert.equal(r.c.acquireInboxLease(), null);
  r.c.releaseInboxLease(lease); assert.ok(r.c.acquireInboxLease());
  r.seed('MealLogs', r.meal('A')); r.seed('MealLogs', r.meal('B'));
  const b = r.rows('MealLogs')[1]; r.db.MealLogs.splice(1, 1); b.meal_name = 'Updated'; r.c.writeRecord('MealLogs', b, r.config);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('MealLogs')[0].id, 'B');
});
test('definitive HTTP rejection releases reservation; transport uncertainty keeps it', () => {
  const r = runtime(); r.responses.push({ status: 400 });
  assert.throws(() => r.c.callMeteredGemini({ prompt: 'test', maxAttempts: 1 }, r.config));
  assert.equal(r.rows('ApiUsage')[0].reserved_cost_usd, 0);
  r.responses.push({ throw: 'timeout' }); assert.throws(() => r.c.callMeteredGemini({ prompt: 'test', maxAttempts: 1 }, r.config));
  assert.ok(r.rows('ApiUsage')[1].reserved_cost_usd > 0);
});
test('weekly payload keeps context once and drops bulky template snapshots', () => {
  const r = runtime(), food = r.meal('A', { eaten_at: '2026-09-20T19:00:00+08:00', context_json: JSON.stringify({ place: { value: 'home', evidence: 'long repeated answer' } }), favorite_snapshot: 'x'.repeat(20000) });
  const data = { weekRange: {}, logs: [food], dailySummaries: [], trendSnapshot: { behavior_evidence: { foods: [{ ...food }], weeks: [] } } };
  const payload = r.c.compactWeeklyPayload(data);
  assert.equal(payload.foods.length, 1); assert.equal(payload.foods[0][8].place, 'home');
  assert.equal(payload.foods[0][1], food.eaten_at); assert.ok(JSON.stringify(payload).length < JSON.stringify(data).length / 5);
});
