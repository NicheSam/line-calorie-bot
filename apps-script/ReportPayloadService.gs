// Keep meaningful food/context data once, without IDs, snapshots or duplicate totals.
function compactReportFood(row) {
  var context = row.confirmed_context || row.context_json || null;
  try { context = typeof context === 'string' ? JSON.parse(context) : context; } catch (error) { /* Keep readable context. */ }
  if (context && typeof context === 'object') {
    var values = {}; Object.keys(context).forEach(function (key) { values[key] = context[key] && context[key].value !== undefined ? context[key].value : context[key]; }); context = values;
  }
  var raw = {};
  try { raw = JSON.parse(row.evidence_json || row.raw_json || '{}'); } catch (error) { /* Legacy data. */ }
  var nutrition = raw.raw || raw;
  return [row.date || null, row.eaten_at || null, row.uploaded_at || row.timestamp || null,
    row.name || row.meal_name, hasSheetValue(row.calories) ? row.calories : getEffectiveMealCalories(row),
    row.protein !== undefined ? row.protein : row.protein_g, row.carbs !== undefined ? row.carbs : row.carbs_g,
    row.fat !== undefined ? row.fat : row.fat_g, context, row.nutrition_source || row.source_type || null,
    truncateText([row.uncertainty, row.user_note].filter(Boolean).join('; '), 400), nutrition.sodium_mg == null ? null : nutrition.sodium_mg];
}

function reportFoodColumns() {
  return ['date', 'actual_eating_time', 'upload_time', 'food', 'kcal', 'protein_g', 'carbs_g', 'fat_g', 'confirmed_context', 'source', 'notes', 'sodium_mg'];
}

function compactWeeklyPayload(data) {
  var trend = data.trendSnapshot || {}, behavior = trend.behavior_evidence || {};
  var foods = (behavior.foods || []).slice();
  // Use current records for this week so supplementary nutrition and notes survive.
  foods = foods.filter(function (row) { return !data.logs.some(function (log) { return log.id === row.id; }); }).concat(data.logs);
  var groups = [];
  var foodData = foods.map(function (row) {
    var group = row.group || mealGroupKey(row);
    if (groups.indexOf(group) < 0) groups.push(group);
    return compactReportFood(row).concat([groups.indexOf(group) + 1]);
  });
  return { week_range: data.weekRange, report_facts: trend.report_facts || data.dailySummaries,
    previous_week_advice: trend.previous_week_advice || null, food_columns: reportFoodColumns().concat(['meal_group']), foods: foodData,
    coverage: { total_food_rows: behavior.total_food_rows || foods.length, truncated: Boolean(behavior.truncated), notes: behavior.notes },
    body_weeks: behavior.weeks || [], body_trend: trend.body_this_week || null,
    body_recent_history: trend.body_recent_history || null, user_answers: behavior.answers || [] };
}
