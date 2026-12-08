// Synthetic validation only. No food/body writes, report files or LINE messages.
function auditRecentFailedPhotos() {
  var config = getConfig(), start = '2026-09-27T00:00:00+08:00', end = '2026-09-29T00:00:00+08:00';
  var inbox = readSheetRows('WebhookInbox', config), foods = readSheetRows('MealLogs', config);
  readSheetRows('ProcessedEvents', config).filter(function (r) { return new Date(r.timestamp) >= new Date(start) && new Date(r.timestamp) < new Date(end); }).forEach(function (r) {
    var cp = JSON.parse(r.checkpoint_json || '{}'), q = inbox.filter(function (x) { return x.id === r.id; })[0];
    if (r.status !== 'failed' && r.status !== 'needs_review') return;
    console.log(JSON.stringify({ id: r.id, timestamp: r.timestamp, status: r.status, checkpoint: cp,
      eventAvailable: Boolean(q && q.event_json), receivedAt: q ? q.timestamp : null,
      nearby: foods.filter(function (f) { return String(f.user_id) === String(r.user_id) && Math.abs(new Date(f.timestamp) - new Date(r.timestamp)) < 15 * 60000; }).map(function (f) { return { id:f.id, name:f.meal_name, timestamp:f.timestamp, messageId:f.line_message_id, status:f.status }; }) }));
  });
  console.log(JSON.stringify({ existing: foods.filter(function (f) { return normalizeSheetDate(f.date, config) >= '2026-09-27'; }).map(function (f) { return { name:f.meal_name, timestamp:f.timestamp, date:normalizeSheetDate(f.date, config), status:f.status }; }),
    reports: readSheetRows('MemoryIndex', config).filter(function (m) { return normalizeSheetDate(m.period_end, config) >= '2026-09-27'; }).map(function (m) { return { type:m.memory_type, start:m.period_start, end:m.period_end }; }) }));
}

function verifyPersonalMealScenarios() {
  var config = getConfig(); config.validationRun = true;
  var cases = [
    { name: '合菜未知人數', text: '桌上有一整尾魚、一大盤雞肉、豆腐、青菜與白飯，整桌約3600kcal。使用者沒有說人數。請估使用者一人量。', shared: true },
    { name: '合菜已知四人', text: '四人共享三杯雞、炒青菜、豆腐湯與白飯，整桌約3200kcal，使用者正常吃一人量。', shared: true },
    { name: '只有熱量蛋白質', text: '一份便當的可讀營養資訊只有熱量600kcal、蛋白質30g；碳水和脂肪缺失。請直接補估。', known: { calories_kcal: 600, protein_g: 30 } },
    { name: '只有熱量無菜名', text: '餐點營養截圖只有熱量500kcal，沒有菜名、蛋白質、碳水或脂肪。使用者要粗估記錄。', known: { calories_kcal: 500 } },
    { name: '三大營養素缺熱量', text: '一份食品有蛋白質20g、碳水50g、脂肪10g，熱量沒有顯示。請補估熱量。', known: { protein_g: 20, carbs_g: 50, fat_g: 10 } },
    { name: '明確一人吃完整份', text: '使用者明確說：這盤飯我一個人全部吃完，標示熱量800kcal、蛋白質40g、碳水90g、脂肪30g。不要切成多人份。', known: { calories_kcal: 800, protein_g: 40, carbs_g: 90, fat_g: 30 } }
  ];
  cases.forEach(function (scenario) {
    var prompt = '合成測試：以下文字代表已讀取的食品資料，沒有實際照片，請依此輸出圖片辨識格式JSON。不要因未附圖片而拒絕；total必須有四個營養數字。\n' + sharedMealEstimationInstructions() + '\n' + partialNutritionEstimationInstructions() + '\n' + scenario.text;
    var result = callJsonTask('vision_validation', prompt, config, null, imageResultSchema());
    validateNutritionValues(result.total || {});
    if (scenario.shared && (result.serving_context !== 'shared' || !result.portion_note || result.total.calories_kcal <= 0 || result.total.calories_kcal >= 3000)) throw new Error('Shared meal scenario failed: ' + scenario.name);
    Object.keys(scenario.known || {}).forEach(function (key) { if (Number(result.total[key]) !== scenario.known[key]) throw new Error('Known number changed: ' + scenario.name + ' ' + key); });
    console.log(JSON.stringify({ scenario: scenario.name, total: result.total, portion_note: result.portion_note, estimated_fields: result.estimated_fields, pass: true }));
  });
  console.log('PASS: six synthetic personal-meal scenarios. No actual photos, food records or LINE messages.');
}

function verifySeptemberUpgrade() {
  var config = getConfig(); config.validationRun = true;
  var parsed = callJsonTask('vision', 'Synthetic schema check. Return nutrition_summary, usage new_meal, name Test meal, confidence high, uncertainty_factors [], total calories_kcal 600, protein_g 30, carbs_g 70, fat_g 20. No image is provided; this tests JSON schema compatibility only.', config, null, imageResultSchema());
  if (parsed.type !== 'nutrition_summary' || validateNutritionValues(parsed.total).calories_kcal !== 600) throw new Error('Image schema compatibility failed');
  var facts = { start: '2026-09-14', end: '2026-09-20', loggedDays: 5, periodDays: 7, averageCalories: 1800, averageProtein: 100, calories: 9000, protein: 500 };
  var data = { weekRange: { startDate: facts.start, endDate: facts.end }, logs: [], dailySummaries: [],
    trendSnapshot: { report_facts: facts, behavior_evidence: { foods: [], weeks: [], answers: [] } } };
  for (var i = 0; i < 5; i++) data.logs.push({ id: 'synthetic-' + i, date: '2026-09-' + (14 + i), timestamp: '2026-09-' + (14 + i) + 'T21:30:00+08:00',
    eaten_at: '2026-09-' + (14 + i) + 'T21:00:00+08:00', meal_name: i % 2 ? 'Noodle soup and egg' : 'Chicken rice, vegetables',
    ai_calories: 700, protein_g: 30, carbs_g: 80, fat_g: 25, context_json: JSON.stringify({ activity: { value: 'late shift' } }) });
  var report = callGeminiForWeeklyMemory(data, config);
  if (report.indexOf('## 一句話結論') < 0 || report.indexOf('## 下週先做這兩件事') < 0) throw new Error('Weekly report format failed');
  verifyReportCards();
  console.log('PASS: live image JSON schema, synthetic weekly generation and LINE report card validation. No actual image recognition was tested.');
  console.log(report);
}

function auditWeeklyPayloadSize() {
  var config = getConfig(), auditRange = getWeekRange(todayDate(config), config);
  var users = getUserIdsWithActivityByDateRange(auditRange.startDate, auditRange.endDate, config);
  users.forEach(function (userId) {
    var range = getWeekRange(todayDate(config), config), logs = getActiveMealLogsByDateRange(userId, range.startDate, range.endDate, config);
    var body = getBodyMetricsByDateRange(userId, range.startDate, range.endDate, config), history = getRecentBodyMetrics(userId, 30, config);
    var facts = reportFacts(userId, range.startDate, range.endDate, config), trend = buildTrendSnapshot(logs, body, history, [], range, config);
    trend.report_facts = facts; trend.behavior_evidence = buildBehaviorEvidence(userId, range, config);
    var data = { weekRange: range, logs: logs, bodyMetrics: body, bodyHistory: history, dailySummaries: facts.daily, trendSnapshot: trend };
    var before = stringifyJson({ week_range: range, trend_snapshot: trend, logs: logs.map(function (r) {
      return { date: r.date, timestamp: r.timestamp, eaten_at: r.eaten_at, nutrition_source: r.source_type, favorite_snapshot: r.favorite_snapshot,
        confirmed_context: r.context_json, meal_name: r.meal_name, ai_calories: r.ai_calories, corrected_calories: r.corrected_calories,
        protein_g: r.protein_g, carbs_g: r.carbs_g, fat_g: r.fat_g, uncertainty: r.uncertainty, user_note: r.user_note };
    }), body_metrics_this_week: body.map(formatBodyMetricForMemory), body_metrics_recent_history: history.map(formatBodyMetricForMemory), daily_summaries: facts.daily }).length;
    var after = stringifyJson(compactWeeklyPayload(data)).length;
    console.log(JSON.stringify({ week: range.startDate, old_payload_characters: before, new_payload_characters: after, reduction_percent: Math.round((1 - after / before) * 100), note: 'Payload characters, not billed tokens' }));
  });
}
