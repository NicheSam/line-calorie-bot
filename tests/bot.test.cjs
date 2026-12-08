const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');

test('requests without the private endpoint key cannot touch records', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  const result = r.c.doPost({ postData: { contents: JSON.stringify({ events: [r.textEvent('\u4e0d\u8a18\u9304')] }) } });
  assert.equal(JSON.parse(result.text).ok, false); assert.equal(r.rows('MealLogs')[0].status, 'active');
  assert.equal(r.requests.length, 0); assert.equal(r.rows('ProcessedEvents').length, 0);
  assert.throws(() => r.c.processDirectWebhook({ parameter: { key: 'wrong' }, postData: { contents: '{}' } }, r.config));
  assert.equal(r.rows('WebhookInbox').length, 0);
});

test('duplicate deletion only changes one food and keeps the saved result', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A')); r.seed('MealLogs', r.meal('B'));
  const e = r.textEvent('\u4e0d\u8a18\u9304');
  r.dispatch(e); assert.equal(r.rows('MealLogs').filter(x => x.status === 'active').length, 2);
  const confirm = r.textEvent('\u78ba\u8a8d'); r.dispatch(confirm); const second = r.dispatch(confirm);
  assert.equal(r.rows('MealLogs').filter(x => x.status === 'active').length, 1);
  assert.equal(r.rows('UndoActions').length, 1); assert.equal(second.results[0].duplicate, true);
});

test('old card targets its own food and cannot target another user', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A')); r.seed('MealLogs', r.meal('B'));
  const e = r.textEvent(''); e.type = 'postback'; e.postback = { data: 'v2|delete|A|1' }; r.dispatch(e);
  assert.equal(r.rows('MealLogs')[0].status, 'deleted'); assert.equal(r.rows('MealLogs')[1].status, 'active');
  const other = r.textEvent('', 'other', 'u2'); other.type = 'postback'; other.postback = { data: 'v2|delete|B|1' }; r.dispatch(other);
  assert.equal(r.rows('MealLogs')[1].status, 'active');
});

test('grouping combines split uploads without changing total nutrition', () => {
  const r = runtime();
  for (const id of ['A', 'B', 'C']) r.c.appendMealLog(r.meal(id), r.config);
  const s = r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config);
  assert.equal(s.mealCount, 1); assert.equal(s.foodCount, 3); assert.equal(s.totalCalories, 1500);
});

test('legacy rows stay separate and midnight does not auto merge', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('old1')); r.seed('MealLogs', r.meal('old2'));
  r.c.appendMealLog(r.meal('new'), r.config);
  assert.equal(r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config).mealCount, 3);
  const yesterday = r.c.addDaysToDateString(r.c.todayDate(r.config), -1, r.config);
  r.c.appendMealLog(r.meal('yesterday', { date: yesterday }), r.config);
  assert.notEqual(r.rows('MealLogs')[2].meal_group_id, r.rows('MealLogs')[3].meal_group_id);
});

test('natural weight input does not mutate food', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.dispatch(r.textEvent('\u9ad4\u91cd\u5927\u698275'));
  assert.equal(r.rows('MealLogs')[0].corrected_calories, ''); assert.equal(r.rows('BodyMetrics')[0].weight_kg, 75);
  assert.equal(r.requests.filter(x => x.url.includes('generativelanguage')).length, 0);
});

test('macro numbers are not parsed as calories and missing metrics stay unknown', () => {
  const r = runtime(); const p = r.c.parseMealCorrectionText('\u86cb\u767d\u8cea\u5927\u698230');
  assert.equal(p.protein, 30); assert.equal(p.calories, undefined);
  const c = r.c.parseMealCorrectionText('\u78b3\u6c34\u629360\uff0c\u8102\u80aa\u4e0d\u8981\u52d5');
  assert.equal(c.carbs, 60); assert.equal(c.calories, undefined);
  assert.equal(r.c.diffNumber('', 18.3), '');
  const lines = []; r.c.pushMetricChange(lines, 'fat', '', 18.3, '%'); assert.equal(lines.length, 0);
});

test('cross-day correction refreshes the original day and undo restores it', () => {
  const r = runtime(); const date = r.c.addDaysToDateString(r.c.todayDate(r.config), -1, r.config);
  r.seed('MealLogs', r.meal('A', { date })); r.dispatch(r.textEvent('\u6539700'));
  assert.equal(r.rows('DailySummary').find(x => x.date === date).total_calories, 700);
  r.dispatch(r.textEvent('\u5fa9\u539f'));
  assert.equal(r.rows('DailySummary').find(x => x.date === date).total_calories, 500);
});

test('pending operations reject a changed target', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.c.ACTIVE_EVENT = { messages: [] }; r.c.proposeOperation(r.textEvent('change'), { intent: 'correct_food', target_id: 'A', calories: 800 }, r.config); r.c.ACTIVE_EVENT = null;
  const row = r.rows('MealLogs')[0]; row.version = 2; r.c.writeRecord('MealLogs', row, r.config);
  r.dispatch(r.textEvent('\u78ba\u8a8d'));
  assert.equal(r.rows('PendingActions')[0].status, 'stale'); assert.equal(r.rows('MealLogs')[0].corrected_calories, '');
});

test('pending confirmation resolves stable ID after rows move', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.c.ACTIVE_EVENT = { messages: [] }; r.c.proposeOperation(r.textEvent('change'), { intent: 'correct_food', target_id: 'A', calories: 800 }, r.config); r.c.ACTIVE_EVENT = null;
  r.seed('MealLogs', r.meal('B', { user_id: 'other' }));
  [r.db.MealLogs[1], r.db.MealLogs[2]] = [r.db.MealLogs[2], r.db.MealLogs[1]];
  r.dispatch(r.textEvent('\u78ba\u8a8d'));
  assert.equal(r.rows('MealLogs').find(x => x.id === 'A').corrected_calories, 800);
  assert.equal(r.rows('MealLogs').find(x => x.id === 'B').corrected_calories, '');
});

test('whole-meal deletion and undo preserve other groups and users', () => {
  const r = runtime();
  r.seed('MealLogs', r.meal('A', { meal_group_id: 'g' })); r.seed('MealLogs', r.meal('B', { meal_group_id: 'g' }));
  r.seed('MealLogs', r.meal('C', { meal_group_id: 'h' })); r.seed('MealLogs', r.meal('D', { meal_group_id: 'g', user_id: 'other' }));
  r.c.executeOperation({ intent: 'delete_group', target_id: 'A' }, 'u1', r.config);
  assert.deepEqual(r.rows('MealLogs').map(x => x.status), ['deleted', 'deleted', 'active', 'active']);
  r.c.undoRecordChange('u1', r.c.getLatestUndoAction('u1', r.config), r.config);
  assert.equal(r.rows('MealLogs').filter(x => x.status === 'active').length, 4);
});

test('failed multi-record write rolls back prior writes', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A', { meal_group_id: 'g' })); r.seed('MealLogs', r.meal('B', { meal_group_id: 'g' }));
  const original = r.c.writeRecord; let failed = false;
  r.c.writeRecord = (table, row, config) => {
    if (table === 'MealLogs' && row.id === 'B' && row.status === 'deleted' && !failed) { failed = true; throw Error('Simulated outage'); }
    return original(table, row, config);
  };
  assert.throws(() => r.c.executeOperation({ intent: 'delete_group', target_id: 'A' }, 'u1', r.config));
  assert.equal(r.rows('MealLogs').filter(x => x.status === 'active').length, 2);
  assert.equal(r.rows('UndoActions')[0].status, 'rolled_back');
});

test('undo refuses external changes instead of overwriting them', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.c.executeOperation({ intent: 'correct_food', target_id: 'A', calories: 700 }, 'u1', r.config);
  const row = r.rows('MealLogs')[0]; row.meal_name = 'manual edit'; r.c.writeRecord('MealLogs', row, r.config);
  assert.throws(() => r.c.undoRecordChange('u1', r.c.getLatestUndoAction('u1', r.config), r.config));
  assert.equal(r.rows('MealLogs')[0].meal_name, 'manual edit');
});

test('frequent uploads cannot extend a meal indefinitely', () => {
  const r = runtime(); const base = Date.parse('2026-09-20T02:00:00Z');
  [0, 80, 160].forEach((minutes, i) => r.c.appendMealLog(r.meal('A' + i, { timestamp: new Date(base + minutes * 60000).toISOString() }), r.config));
  const rows = r.rows('MealLogs'); assert.equal(rows[0].meal_group_id, rows[1].meal_group_id); assert.notEqual(rows[0].meal_group_id, rows[2].meal_group_id);
});

test('partial body readings compare available measurements only', () => {
  const r = runtime(); const rows = [
    { date: '2026-09-18', weight_kg: 75, body_fat_percent: 20 },
    { date: '2026-09-19', weight_kg: 74, body_fat_percent: '' },
    { date: '2026-09-20', weight_kg: '', body_fat_percent: 19 }
  ];
  const trend = r.c.summarizeBodyTrend(rows, r.config);
  assert.equal(trend.weight_change_kg, -1); assert.equal(trend.body_fat_change_percent, -1);
  assert.equal(r.c.summarizeBodyTrend([rows[0]], r.config).weight_change_kg, '');
});

test('name-only corrections preserve nutrition and invalid goals are rejected', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.c.executeOperation({ intent: 'correct_food', target_id: 'A', name: 'Renamed' }, 'u1', r.config);
  const row = r.rows('MealLogs')[0]; assert.equal(row.meal_name, 'Renamed'); assert.equal(row.ai_calories, 500); assert.equal(row.corrected_calories, ''); assert.equal(row.protein_g, 30);
  assert.throws(() => r.c.buildOperationChanges({ intent: 'set_goal', calories: 'invalid' }, 'u1', r.config));
});

test('direct calorie edits apply at once and cancel old pending actions', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.seed('PendingActions', { id: 'old', user_id: 'u1', action_type: 'operation', payload_json: '{}', status: 'pending' });
  r.dispatch(r.textEvent('\u65392000')); assert.equal(r.rows('MealLogs')[0].corrected_calories, 2000);
  r.dispatch(r.textEvent('\u6539700'));
  assert.equal(r.rows('MealLogs')[0].corrected_calories, 700); assert.equal(r.rows('PendingActions')[0].status, 'cancelled');
  assert.equal(r.rows('PendingActions').filter(x => x.status === 'pending').length, 0);
});

test('questions receive AI replies without mutations and preserve conversation', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.ai({ intent: 'answer', reply: 'This is an estimate.', confidence: 'high' });
  r.dispatch(r.textEvent('Is the protein too high?'));
  assert.equal(r.rows('UndoActions').length, 0); assert.equal(r.rows('ConversationState').length, 1);
  assert.equal(r.rows('ApiUsage').length, 1); assert.equal(r.rows('ApiUsage')[0].thinking_tokens, 10);
});

test('explicit high-confidence correction commits directly and remains undoable', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.ai({ intent: 'correct_food', target_id: 'A', protein: 40, confidence: 'high', reply: '' });
  r.dispatch(r.textEvent('Please update the protein.'));
  assert.equal(r.rows('MealLogs')[0].protein_g, 40);
  assert.equal(r.rows('PendingActions').length, 0);
  r.dispatch(r.textEvent('\u5fa9\u539f')); assert.equal(r.rows('MealLogs')[0].protein_g, 30);
});

test('merge nutrition evidence replaces rather than adds; undo restores both', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('food')); r.seed('MealLogs', r.meal('label', { source_type: 'nutrition_label', ai_calories: 200 }));
  r.c.executeOperation({ intent: 'merge_food', target_id: 'food', source_id: 'label' }, 'u1', r.config);
  assert.equal(r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config).totalCalories, 200);
  r.dispatch(r.textEvent('\u5fa9\u539f'));
  assert.equal(r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config).totalCalories, 700);
});

test('moving food refreshes both dates without changing nutrition', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  const yesterday = r.c.addDaysToDateString(r.c.todayDate(r.config), -1, r.config);
  r.c.executeOperation({ intent: 'move_food', target_id: 'A', date: yesterday, label: 'lunch' }, 'u1', r.config);
  assert.equal(r.rows('DailySummary').find(x => x.date === yesterday).total_calories, 500);
  assert.equal(r.rows('DailySummary').find(x => x.date !== yesterday).total_calories, 0);
});

test('blank profile targets fall back and boolean false food rules stay off', () => {
  const r = runtime(); r.seed('UserProfile', { user_id: 'u1', target_calories: '', protein_target_g: '' });
  const s = r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config); assert.equal(s.targetCalories, 2100); assert.equal(s.proteinTarget, 130);
  r.seed('FoodRules', { food_keyword: 'test', enabled: false }); assert.equal(r.c.getEnabledFoodRules(r.config).length, 0);
});

test('food rules count only matching item units and weight', () => {
  const r = runtime(); const estimate = { items: [{ name: 'egg', portion_description: '1\u9846', estimated_weight_g: 50 }, { name: 'dumpling', portion_description: '10\u9846', estimated_weight_g: 300 }] };
  assert.equal(r.c.estimateRuleUnits(estimate, { food_keyword: 'egg', portion_unit: '\u9846' }), 1);
  assert.equal(r.c.estimateRuleUnits(estimate, { food_keyword: 'egg', portion_unit: '100g' }), 0.5);
});

test('unknown or incomplete images do not create food records', () => {
  const r = runtime(); const e = r.textEvent(''); e.message.type = 'image';
  r.ai({ type: 'unknown', name: '', confidence: 'low', uncertainty_factors: [] }); r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 0);
  const e2 = r.textEvent(''); e2.message.type = 'image'; r.ai({ type: 'nutrition_label', name: 'food', serving_basis: 'per_serving', total: {} }); r.dispatch(e2);
  assert.equal(r.rows('MealLogs').length, 0);
});

test('one vision call records food and supplies version-bound buttons', () => {
  const r = runtime(); const e = r.textEvent(''); e.message.type = 'image';
  r.ai({ type: 'nutrition_label', name: 'milk', confidence: 'high', uncertainty_factors: [], serving_basis: 'per_serving', total: { calories_kcal: 100, protein_g: 6, carbs_g: 10, fat_g: 4 } });
  r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 1);
  const saved = JSON.parse(r.rows('ProcessedEvents')[0].result_json)[0];
  const buttons = saved.contents.footer.contents.flatMap(row => row.contents);
  assert.equal(buttons.length, 4);
  assert.ok(buttons.every(button => button.action.type === 'postback'));
  assert.ok(buttons.filter(button => !button.action.data.includes('|favlist|')).every(button => button.action.data.endsWith('|1')));
  assert.equal(saved.quickReply, undefined);
  assert.equal(saved.type, 'flex');
});

test('explicit supplemental label updates one food without adding another', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A', { meal_group_id: 'g' }));
  r.c.executeOperation({ intent: 'attach_label', target_id: 'A' }, 'u1', r.config);
  r.ai({ type: 'nutrition_label', name: 'label', confidence: 'high', uncertainty_factors: [], serving_basis: 'per_100g', total: { calories_kcal: 110, protein_g: 7, carbs_g: 10, fat_g: 4 } });
  const e = r.textEvent(''); e.message.type = 'image'; r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('MealLogs')[0].corrected_calories, 110);
  assert.equal(r.c.getConversationState('u1', r.config).nextEvidence, undefined);
  r.dispatch(r.textEvent('\u5fa9\u539f')); assert.equal(r.rows('MealLogs')[0].corrected_calories, '');
});

test('body questions are answered instead of recorded even without a question mark', () => {
  const r = runtime(); r.ai({ intent: 'answer', reply: 'Need more context.', confidence: 'high' });
  r.dispatch(r.textEvent('\u9ad4\u91cd75\u7b97\u80d6\u55ce'));
  assert.equal(r.rows('BodyMetrics').length, 0); assert.equal(r.rows('ApiUsage').length, 1);
});

test('prepared journal can recover an interrupted partial write', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  const change = r.c.recordChange('MealLogs', r.rows('MealLogs')[0], { status: 'deleted', version: 2 });
  r.seed('UndoActions', { id: 'journal', user_id: 'u1', status: 'prepared', payload_json: JSON.stringify({ changes: [change] }) });
  r.c.writeRecord('MealLogs', change.after, r.config);
  r.c.recoverPreparedChanges(); assert.equal(r.rows('MealLogs')[0].status, 'active');
  assert.equal(r.rows('UndoActions')[0].status, 'rolled_back');
});

test('model roles choose configured providers and unknown prices fail closed', () => {
  const r = runtime(); r.config.visionModel = 'vision'; r.config.chatModel = 'chat'; r.config.reportModel = 'report'; r.config.coachModel = 'coach';
  assert.equal(r.c.modelForTask('vision', r.config), 'vision'); assert.equal(r.c.modelForTask('conversation', r.config), 'chat');
  assert.equal(r.c.modelForTask('daily_memory', r.config), 'report'); assert.equal(r.c.modelForTask('coach', r.config), 'coach');
  assert.throws(() => r.c.callMeteredGemini({ taskType: 'vision', prompt: 'test' }, r.config)); assert.equal(r.requests.length, 0);
});

test('scheduled weekly delivery is not sent twice', () => {
  const r = runtime(); const memory = { weekRange: { startDate: '2026-09-14', endDate: '2026-09-20' }, markdown: 'report', file: { driveUrl: 'https://drive.test/report' } };
  r.c.deliverWeeklyMemoryOnce('u1', memory, r.config); r.c.deliverWeeklyMemoryOnce('u1', memory, r.config);
  assert.equal(r.requests.filter(x => x.url.endsWith('/push')).length, 1);
});

test('budget prevents AI but deterministic daily summary still works', () => {
  const r = runtime(); r.config.monthlyAiBudgetUsd = 0.001;
  assert.throws(() => r.c.callMeteredGemini({ prompt: 'test' }, r.config));
  r.dispatch(r.textEvent('\u4eca\u65e5')); assert.equal(r.requests.filter(x => x.url.includes('generativelanguage')).length, 0);
});

test('provider attempts include retries and report calls', () => {
  const r = runtime(); r.responses.push({ status: 503 }); r.ai('report');
  const result = r.c.callGeminiForDailyMemory([], [], [], {}, r.config);
  assert.equal(result, 'report'); assert.equal(r.rows('ApiUsage').length, 2);
  assert.equal(r.rows('ApiUsage')[1].task_type, 'daily_memory');
});

test('memory index is per user and updates instead of duplicating', () => {
  const r = runtime(); const date = r.c.todayDate(r.config);
  r.c.generateDailyMemory('u1', date, r.config); r.c.generateDailyMemory('u1', date, r.config);
  assert.equal(r.rows('MemoryIndex').length, 1); assert.equal(r.rows('MemoryIndex')[0].user_id, 'u1');
  r.c.generateDailyMemory('u2', date, r.config); assert.equal(r.rows('MemoryIndex').length, 2);
});

test('groups and disallowed users cannot access personal data', () => {
  const r = runtime(); const e = r.textEvent('\u4eca\u65e5'); e.source.type = 'group';
  r.dispatch(e); assert.equal(r.rows('ProcessedEvents').length, 0);
  r.config.allowedUserIds = ['owner']; r.dispatch(r.textEvent('\u4eca\u65e5')); assert.equal(r.rows('ProcessedEvents').length, 0);
});

test('interrupted event is flagged for review and never replays writes', () => {
  const r = runtime(); const e = r.textEvent('\u4e0d\u8a18\u9304', 'interrupted'); r.seed('MealLogs', r.meal('A'));
  r.seed('ProcessedEvents', { id: 'interrupted', user_id: 'u1', status: 'processing', retry_key: 'fixed', result_json: '[]' });
  const result = r.dispatch(e); assert.equal(result.results[0].needsReview, true); assert.equal(r.rows('MealLogs')[0].status, 'active');
});
