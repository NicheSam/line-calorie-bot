const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');
function upload(r, parsed, repair) {
  r.ai(parsed); if (repair) r.ai(repair);
  const e = r.textEvent(''); e.message.type = 'image'; r.dispatch(e);
  return r.rows('MealLogs')[0];
}
const base = { type: 'nutrition_label', name: 'Lunch', confidence: 'high', serving_basis: 'per_serving', uncertainty_factors: [] };
test('calories and protein alone record with estimated carbs and fat, without confirmation', () => {
  const r = runtime(); const row = upload(r, { ...base, total: { calories_kcal: 600, protein_g: 30, carbs_g: null, fat_g: null } },
    { usable: true, total: { calories_kcal: null, protein_g: null, carbs_g: 75, fat_g: 20 }, confidence: 'low', uncertainty_factors: [] });
  assert.equal(row.ai_calories, 600); assert.equal(row.protein_g, 30); assert.equal(row.carbs_g, 75); assert.equal(row.fat_g, 20);
  assert.equal(r.rows('PendingActions').length, 0); assert.match(row.uncertainty, /補估/);
});
test('known zero and decimal values survive even if the repair model proposes different numbers', () => {
  const r = runtime(); const row = upload(r, { ...base, total: { calories_kcal: 122.5, protein_g: 0, carbs_g: null, fat_g: null } },
    { usable: true, total: { calories_kcal: 130, protein_g: 2, carbs_g: 15, fat_g: 7 }, confidence: 'low', uncertainty_factors: [] });
  assert.equal(row.ai_calories, 122.5); assert.equal(row.protein_g, 0);
});
test('shared table personal estimate is stored once and not inflated by whole-dish guardrails', () => {
  const r = runtime(); const row = upload(r, { type: 'meal_photo', name: '雞腿、魚、豆腐合菜', serving_context: 'shared', confidence: 'medium',
    total: { calories_kcal: 650, protein_g: 14, carbs_g: 70, fat_g: 28 }, portion_note: '合菜按一人份估算，約一碗飯與少量各道菜', uncertainty_factors: [] });
  assert.equal(row.ai_calories, 650); assert.equal(row.protein_g, 14); assert.equal(row.confidence, 'low'); assert.match(row.user_note, /一人份/);
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('ApiUsage').length, 1);
});
test('complete estimated screenshot needs only one call and labels the estimated fields', () => {
  const r = runtime(); const row = upload(r, { ...base, type: 'nutrition_summary', usage: 'new_meal', total: { calories_kcal: 600, protein_g: 30, carbs_g: 75, fat_g: 20 }, estimated_fields: ['carbs_g', 'fat_g'] });
  assert.equal(r.rows('ApiUsage').length, 1); assert.match(row.uncertainty, /碳水、脂肪/); assert.equal(row.confidence, 'low');
});
test('all three macros can be retained while the model supplies missing calories', () => {
  const r = runtime(); const row = upload(r, { ...base, total: { calories_kcal: null, protein_g: 20, carbs_g: 50, fat_g: 10 } },
    { usable: true, total: { calories_kcal: 370, protein_g: null, carbs_g: null, fat_g: null }, confidence: 'low', uncertainty_factors: [] });
  assert.equal(row.ai_calories, 370); assert.equal(row.protein_g, 20); assert.equal(row.carbs_g, 50); assert.equal(row.fat_g, 10);
});
