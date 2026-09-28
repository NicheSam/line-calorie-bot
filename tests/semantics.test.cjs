const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');

test('short affirmative continues clarification, batches dates, refreshes reports and undoes once', () => {
  const r = runtime(), date = r.c.addDaysToDateString(r.c.calendarDate(r.config), -1, r.config);
  ['A', 'B'].forEach(id => r.seed('MealLogs', r.meal(id, { meal_group_id: 'same' })));
  r.seed('MemoryIndex', { id: 'report', user_id: 'u1', memory_type: 'daily', period_start: date, period_end: date, fingerprint: 'old' });
  r.ai({ intent: 'clarify', confidence: 'high', reply: '這兩項是昨天吃的嗎？' });
  r.dispatch(r.textEvent('這兩項不是今天吃的'));
  assert.ok(r.c.getConversationState('u1', r.config).clarification);
  r.ai({ intent: 'move_food', target_ids: ['A', 'B'], date, confidence: 'high', reply: '' });
  r.dispatch(r.textEvent('對'));
  assert.equal(r.rows('MealLogs').filter(x => x.date === date).length, 2);
  assert.equal(r.rows('MealLogs')[0].meal_group_id, r.rows('MealLogs')[1].meal_group_id);
  assert.equal(r.rows('UndoActions').length, 1);
  assert.equal(r.rows('ReportRefresh').length, 1);
  assert.equal(r.c.getConversationState('u1', r.config).clarification, undefined);
  r.dispatch(r.textEvent('復原'));
  assert.ok(r.rows('MealLogs').every(x => x.meal_group_id === 'same'));
});

test('affirmative without pending operation goes to AI, never the expired-confirmation branch', () => {
  const r = runtime(); r.ai({ intent: 'answer', confidence: 'high', reply: '收到。' });
  r.dispatch(r.textEvent('可以'));
  assert.equal(r.requests.filter(x => x.url.includes('generativelanguage')).length, 1);
  assert.equal(r.rows('UndoActions').length, 0);
});

test('batch deletion previews once and confirms all targets once', () => {
  const r = runtime(); ['A', 'B'].forEach(id => r.seed('MealLogs', r.meal(id)));
  r.ai({ intent: 'delete_food', target_ids: ['A', 'B'], confidence: 'high', reply: '' });
  r.dispatch(r.textEvent('刪掉這兩筆'));
  assert.ok(r.rows('MealLogs').every(x => x.status === 'active'));
  r.dispatch(r.textEvent('對'));
  assert.ok(r.rows('MealLogs').every(x => x.status === 'deleted'));
  assert.equal(r.rows('UndoActions').length, 1);
});

test('invalid or foreign target prevents the entire batch from writing', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A')); r.seed('MealLogs', r.meal('B', { user_id: 'u2' }));
  r.ai({ intent: 'correct_food', target_ids: ['A', 'B'], calories: 700, confidence: 'high', reply: '' });
  r.dispatch(r.textEvent('兩筆都改700'));
  assert.ok(r.rows('MealLogs').every(x => x.corrected_calories === ''));
  assert.equal(r.rows('UndoActions').length, 0);
});

test('different explicit corrections commit atomically and mixed deletion still previews', () => {
  const r = runtime(); ['A', 'B'].forEach(id => r.seed('MealLogs', r.meal(id)));
  const operations = [{ intent: 'correct_food', target_id: 'A', calories: 700 }, { intent: 'correct_food', target_id: 'B', protein: 20 }];
  r.ai({ intent: 'batch', operations, confidence: 'high', reply: '' });
  r.dispatch(r.textEvent('A改700卡，B蛋白質20克'));
  assert.equal(r.rows('MealLogs')[0].corrected_calories, 700);
  assert.equal(r.rows('MealLogs')[1].protein_g, 20);
  assert.equal(r.rows('UndoActions').length, 1);
  assert.equal(r.c.canExecuteWithoutPreview({ intent: 'batch', operations: [...operations, { intent: 'delete_food', target_id: 'C' }] }), false);
});

test('new clarification invalidates unrelated pending preview and cancel clears clarification', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.ai({ intent: 'delete_food', target_id: 'A', confidence: 'high', reply: '' }); r.dispatch(r.textEvent('刪A'));
  r.ai({ intent: 'clarify', confidence: 'high', reply: '哪天？' }); r.dispatch(r.textEvent('先改日期'));
  assert.equal(r.c.getLatestPendingAction('u1', 'operation', r.config), null);
  r.dispatch(r.textEvent('取消'));
  assert.equal(r.c.getConversationState('u1', r.config).clarification, undefined);
  assert.equal(r.rows('MealLogs')[0].status, 'active');
});

test('duplicate IDs and low-confidence guesses never directly mutate data', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  assert.throws(() => r.c.executeOperation({ intent: 'correct_food', target_ids: ['A', 'A'], calories: 700 }, 'u1', r.config));
  r.ai({ intent: 'correct_food', target_id: 'A', calories: 700, confidence: 'low', reply: '你指哪餐？' }); r.dispatch(r.textEvent('那個改一下'));
  assert.equal(r.rows('MealLogs')[0].corrected_calories, '');
});
