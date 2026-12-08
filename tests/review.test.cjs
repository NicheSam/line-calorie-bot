const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');

function fixture(count = 1) {
  const r = runtime();
  for (let i = 0; i < count; i++) r.seed('MealLogs', r.meal('f' + i, { date: '2026-09-18', timestamp: '2026-09-19T00:30:00+08:00', meal_group_id: 'g1' }));
  const q = r.c.prepareDailyReview('u1', '2026-09-18', r.rows('MealLogs'), r.config);
  return { ...r, q };
}
// Refresh jobs wait 10 minutes so several edits make one report; tests skip the wait.
function makeDue(r) { r.rows('ReportRefresh').forEach(row => { row.due_at = '2000-01-01T00:00:00Z'; r.c.writeRecord('ReportRefresh', row, r.config); }); }
function answer(q, extra = {}) {
  return { intent: 'review_answer', confidence: 'high', review_id: q.id, eaten_at: '2026-09-18T19:00:00+08:00', ...extra };
}

test('questions persist beyond chat expiry and do not duplicate on regeneration', () => {
  const r = fixture();
  r.seed('ConversationState', { user_id: 'u1', expires_at: '2000-01-01', state_json: '{}' });
  assert.equal(r.c.recentReviewQuestions('u1', r.config)[0].id, r.q.id);
  assert.equal(r.c.recentReviewQuestions('u2', r.config).length, 0);
  r.c.prepareDailyReview('u1', '2026-09-18', r.rows('MealLogs'), r.config);
  assert.equal(r.rows('ReviewQuestions').length, 1);
});

test('natural reply updates actual eating time, preserves upload and nutrients, and can undo', () => {
  const r = fixture(), event = r.textEvent('那是9月18日晚上七點吃的，下班補傳');
  r.ai(answer(r.q)); r.dispatch(event); r.dispatch(event);
  const food = r.rows('MealLogs')[0];
  assert.equal(food.eaten_at, '2026-09-18T19:00:00+08:00');
  assert.equal(food.timestamp, '2026-09-19T00:30:00+08:00');
  assert.equal(food.ai_calories, 500); assert.equal(food.version, 2);
  assert.equal(r.rows('ReviewQuestions')[0].answer, event.message.text);
  r.dispatch(r.textEvent('\u5fa9\u539f'));
  assert.equal(r.rows('MealLogs')[0].eaten_at, '');
  assert.equal(r.rows('ReviewQuestions')[0].answer, '');
});

test('explicit multi-food report answer commits together and undoes together', () => {
  const r = fixture(2); r.ai(answer(r.q)); r.dispatch(r.textEvent('兩筆都是9月18日晚上七點吃的'));
  assert.equal(r.rows('MealLogs')[0].eaten_at, '2026-09-18T19:00:00+08:00');
  assert.equal(r.rows('MealLogs')[1].eaten_at, '2026-09-18T19:00:00+08:00');
  assert.equal(r.rows('PendingActions').length, 0);
  r.dispatch(r.textEvent('\u5fa9\u539f'));
  assert.equal(r.rows('MealLogs')[1].eaten_at, '');
  assert.equal(r.rows('ReviewQuestions')[0].answer, '');
});

test('cross-04 answer updates both dates without altering upload time or another user', () => {
  const r = fixture(); r.seed('MealLogs', r.meal('other', { user_id: 'u2' }));
  const a = answer(r.q, { eaten_at: '2026-09-18T02:00:00+08:00', answer_text: '9月18日凌晨兩點吃的' });
  r.c.executeOperation(a, 'u1', r.config);
  assert.equal(r.rows('MealLogs')[0].date, '2026-09-17');
  assert.equal(r.rows('DailySummary').length, 2);
  assert.equal(r.rows('MealLogs')[1].user_id, 'u2');
  assert.throws(() => r.c.buildReviewAnswerChanges(a, 'u2', r.config));
});

test('clarification stops after two question rounds; explicit later corrections remain possible', () => {
  const r = fixture();
  assert.equal(r.c.limitReviewClarification(r.q.id, 'u1', 'Which time?', r.config), 'Which time?');
  assert.notEqual(r.c.limitReviewClarification(r.q.id, 'u1', 'Third question?', r.config), 'Third question?');
  assert.equal(r.rows('ReviewQuestions')[0].question_rounds, 2);
  assert.ok(r.c.buildReviewAnswerChanges(answer(r.q, { answer_text: '9月18日七點吃的' }), 'u1', r.config).length);
});

test('unrelated chat never changes a report and unsupported context extraction is rejected', () => {
  const r = fixture(); r.ai({ intent: 'answer', confidence: 'high', reply: 'Hello' }); r.dispatch(r.textEvent('你好'));
  assert.equal(r.rows('ReviewQuestions')[0].answer, '');
  assert.throws(() => r.c.buildReviewAnswerChanges(answer(r.q, { place: 'office', answer_text: 'home' }), 'u1', r.config));
  assert.throws(() => r.c.buildReviewAnswerChanges(answer(r.q, { eaten_at: '2026-02-30T19:00:00+08:00', answer_text: 'test' }), 'u1', r.config));
});

test('confirmed context reaches weekly evidence; upload time is not treated as actual meal time', () => {
  const r = fixture();
  r.c.executeOperation(answer(r.q, { answer_text: '在家，沒有運動', place: '在家', activity: '沒有運動' }), 'u1', r.config);
  const data = r.c.buildBehaviorEvidence('u1', { startDate: '2026-09-14', endDate: '2026-09-20' }, r.config);
  assert.equal(data.foods[0].eaten_at, '2026-09-18T19:00:00+08:00');
  assert.equal(JSON.parse(data.foods[0].confirmed_context).place.source, 'user_reported');
  assert.equal(data.weeks[3].average_weight_kg, null);
  assert.equal(data.answers.length, 1);
});

test('body weekly average weights each day once and requires three measured days', () => {
  const r = fixture();
  [['2026-09-15', 70], ['2026-09-16', 71], ['2026-09-17', 72], ['2026-09-17', 73]].forEach(([date, weight], i) =>
    r.seed('BodyMetrics', { id: 'b' + i, user_id: 'u1', date, timestamp: date + 'T' + (10 + i) + ':00:00+08:00', weight_kg: weight, status: 'active' }));
  const week = r.c.buildBehaviorEvidence('u1', { startDate: '2026-09-14', endDate: '2026-09-20' }, r.config).weeks[3];
  assert.equal(week.measured_days, 3); assert.equal(week.average_weight_kg, 71.33);
});

test('report refresh retries failed delivery without losing the correction or duplicate sends', () => {
  const r = fixture();
  r.ai('## 一句話結論\nOld conclusion'); r.c.generateDailyMemory('u1', '2026-09-18', r.config);
  r.c.executeOperation(answer(r.q, { answer_text: '9月18日晚上七點吃的' }), 'u1', r.config);
  assert.equal(r.rows('ReportRefresh')[0].status, 'pending');
  r.ai('## 一句話結論\nCorrected conclusion'); r.lineResponses.push({ status: 500 });
  r.c.processReportRefresh(r.config);
  assert.equal(Number(r.rows('ReportRefresh')[0].attempts), 0); // not due yet
  makeDue(r); r.c.processReportRefresh(r.config);
  assert.equal(r.rows('ReportRefresh')[0].status, 'pending');
  r.c.processReportRefresh(r.config); r.c.processReportRefresh(r.config);
  assert.equal(r.rows('ReportRefresh')[0].status, 'done');
  const pushes = r.requests.filter(x => x.url.endsWith('/push'));
  assert.equal(pushes.length, 2);
  assert.equal(pushes[0].options.headers['X-Line-Retry-Key'], pushes[1].options.headers['X-Line-Retry-Key']);
  assert.ok(pushes[1].options.payload.includes('Corrected conclusion'));
});

test('clear multi-food answer after two questions completes without another question', () => {
  const r = fixture(2);
  r.c.limitReviewClarification(r.q.id, 'u1', 'Which time?', r.config);
  r.ai(answer(r.q)); r.dispatch(r.textEvent('兩筆都是9月18日晚上七點吃的'));
  assert.equal(r.rows('PendingActions').filter(x => x.status === 'pending').length, 0);
  assert.equal(r.rows('MealLogs')[0].eaten_at, '2026-09-18T19:00:00+08:00');
});

test('editing historical context invalidates later weekly analysis that used it', () => {
  const r = fixture();
  r.seed('MemoryIndex', { id: 'weekly', user_id: 'u1', memory_type: 'weekly', period_start: '2026-09-21', period_end: '2026-09-27', fingerprint: 'old' });
  r.c.executeOperation(answer(r.q, { answer_text: '9月18日晚上七點吃的' }), 'u1', r.config);
  assert.equal(r.rows('MemoryIndex')[0].fingerprint, '');
  assert.equal(r.rows('ReportRefresh')[0].date, '2026-09-21');
});

test('unchanged weekly conclusion refreshes the document without another LINE notification', () => {
  const r = fixture();
  r.ai('## 一句話結論\nSame conclusion'); r.c.generateWeeklyMemory('u1', '2026-09-18', r.config);
  r.c.executeOperation(answer(r.q, { answer_text: '9月18日晚上七點吃的' }), 'u1', r.config);
  r.ai('## 一句話結論\nSame conclusion'); makeDue(r); r.c.processReportRefresh(r.config);
  assert.equal(r.rows('ReportRefresh')[0].status, 'done');
  assert.equal(r.requests.filter(x => x.url.endsWith('/push')).length, 0);
});
