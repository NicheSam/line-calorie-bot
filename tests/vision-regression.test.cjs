const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');
const total = { calories_kcal: 300, protein_g: 18, carbs_g: 12, fat_g: 20 };
test('vision schema cannot omit the entire nutrition total', () => {
  const r = runtime(); assert.ok(r.c.imageResultSchema().required.includes('total'));
});
test('recognized food with missing totals is repaired once instead of requesting another photo', () => {
  const r = runtime(); r.ai({ type: 'meal_photo', name: 'Tofu', confidence: 'medium', uncertainty_factors: [] });
  r.ai({ usable: true, total, uncertainty_factors: ['Estimated visible plate'], confidence: 'low' });
  const e = r.textEvent(''); e.message.type = 'image'; r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 2);
  r.dispatch(e); assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 2);
});
test('stable-id write does not reread every field in the entire table', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A')); const row = r.rows('MealLogs')[0];
  const read = r.c.readSheetRows; let fullReads = 0; r.c.readSheetRows = (...args) => { fullReads++; return read(...args); };
  row.meal_name = 'Updated'; r.c.writeRecord('MealLogs', row, r.config); assert.equal(fullReads, 0);
});
test('spreadsheet handle is reused within one execution', () => {
  const r = runtime(); const open = r.c.SpreadsheetApp.openById; let count = 0;
  r.c.SpreadsheetApp.openById = (...args) => { count++; return open(...args); };
  for (let i = 0; i < 10; i++) r.c.getSheetByName('MealLogs', r.config);
  assert.ok(count <= 1);
});

test('complete item nutrients recover missing total without a second model call', () => {
  const r = runtime(); r.ai({ type: 'meal_photo', name: 'Tofu', confidence: 'medium', uncertainty_factors: [], items: [{ name: 'Tofu', ...total }] });
  const e = r.textEvent(''); e.message.type = 'image'; r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 1);
});
test('partial label repair preserves readable numbers and visibly marks estimates', () => {
  const r = runtime(); r.ai({ type: 'nutrition_label', name: 'Food', confidence: 'high', serving_basis: 'per_serving', uncertainty_factors: [], total: { calories_kcal: 217, protein_g: null, carbs_g: null, fat_g: 18.5 } });
  r.ai({ usable: true, total, confidence: 'low', uncertainty_factors: ['Estimated macros'] });
  const e = r.textEvent(''); e.message.type = 'image'; r.dispatch(e);
  const row = r.rows('MealLogs')[0]; assert.equal(row.ai_calories, 217); assert.equal(row.fat_g, 18.5); assert.equal(row.confidence, 'low');
});
test('unusable repair stops once, preserves reference, and never writes zeros for unknown food', () => {
  const r = runtime(); r.ai({ type: 'meal_photo', name: 'Food', confidence: 'low', uncertainty_factors: [] });
  r.ai({ usable: false, total: { calories_kcal: null, protein_g: null, carbs_g: null, fat_g: null }, confidence: 'low', uncertainty_factors: [] });
  const e = r.textEvent(''); e.message.type = 'image'; r.dispatch(e); r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 0); assert.equal(r.rows('ApiUsage').length, 2); assert.equal(r.rows('ImageReferences').length, 1);
});
