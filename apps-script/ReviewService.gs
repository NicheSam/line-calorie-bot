// Questions outlive the short conversation window. Answers are user evidence, never AI facts.
function verifyReviewUnderstanding() {
  var config = getConfig();
  var data = { today: '2026-09-19', calendar_today: '2026-09-19', state: {}, foods: [],
    report_questions: [{ id: 'synthetic-review', date: '2026-09-18', question_rounds: 1,
      question: '9月18日的測試晚餐是當時吃還是補傳？請告訴我實際日期時間。',
      foods: [{ id: 'synthetic-food', name: '測試晚餐', uploaded_at: '2026-09-19T00:30:00+08:00', eaten_at: null }] }] };
  var result = understandConversation('這餐是9月18日晚上七點在家吃的，半夜才補傳。', 'synthetic-user', config, data);
  if (result.intent !== 'review_answer' || result.review_id !== 'synthetic-review' || result.eaten_at !== '2026-09-18T19:00:00+08:00') throw new Error('Review understanding smoke test failed');
  var chat = understandConversation('如果我下週開始游泳，你覺得如何？', 'synthetic-user', config, data);
  if (chat.intent !== 'answer') throw new Error('Unrelated chat was classified as a mutation');
  console.log('PASS: live model recognized a report answer and left unrelated chat unchanged. Synthetic data only; no LINE messages or food records.');
}

function recentReviewQuestions(userId, config, message) {
  var explicitDates = String(message || '').match(/\d{4}-\d{2}-\d{2}/g) || [];
  return readSheetRows('ReviewQuestions', config).filter(function (row) {
    return String(row.user_id) === String(userId) && isActiveStatus(row.status) &&
      (!explicitDates.length || explicitDates.indexOf(normalizeSheetDate(row.date, config)) >= 0);
  }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); }).slice(0, 7).map(function (row) {
    return { id: row.id, date: normalizeSheetDate(row.date, config), question: row.question, question_rounds: Number(row.question_rounds || 1),
      answer: row.answer || '', foods: JSON.parse(row.food_ids_json).map(function (id) {
        var food = ownedRecord('MealLogs', id, userId, config);
        return food ? { id: id, name: food.meal_name, uploaded_at: food.timestamp, eaten_at: food.eaten_at || null } : { id: id, unavailable: true };
      }) };
  });
}

function prepareDailyReview(userId, date, logs, config) {
  var existing = readSheetRows('ReviewQuestions', config).filter(function (row) {
    return String(row.user_id) === String(userId) && normalizeSheetDate(row.date, config) === date && isActiveStatus(row.status);
  })[0];
  if (existing) return existing;
  var candidates = logs.filter(function (row) { var hour = new Date(new Date(row.timestamp).getTime() + 8 * 3600000).getUTCHours(); return (!row.eaten_at && (hour < 4 || hour >= 21)) || (getEffectiveMealCalories(row) >= 850 && !row.context_json); }).sort(function (a, b) {
    function priority(row) { var hour = new Date(new Date(row.timestamp).getTime() + 8 * 3600000).getUTCHours(); return hour < 4 ? 2 : hour >= 21 ? 1 : 0; }
    return priority(b) - priority(a) || compareRecordTime(b, a);
  });
  if (!candidates.length) return null;
  var target = candidates[0];
  var foods = logs.filter(function (row) { return mealGroupKey(row) === mealGroupKey(target); });
  var names = foods.map(function (row) { return row.meal_name; }).join('、');
  var review = { id: createUuid(), user_id: userId, date: date, status: 'active', version: 1, question_rounds: 1,
    food_ids_json: stringifyJson(foods.map(function (row) { return row.id; })),
    question: date + ' 的「' + truncateText(names, 120) + '」：' + (getEffectiveMealCalories(target) >= 850 ?
      '這次份量較大，是比較餓、聚餐，還是與人分食？有吃完嗎？這會影響我對下一餐的建議。' :
      '是當時吃還是補傳？如果是較晚吃，主要是行程、運動後或肚子餓？可以一起回答，我會調整建議。') };
  appendRowObject('ReviewQuestions', review, config);
  return review;
}

function limitReviewClarification(id, userId, reply, config) {
  var review = ownedRecord('ReviewQuestions', id, userId, config);
  if (!review) return '目前無法確定對應的日報，暫時不修改紀錄。';
  if (Number(review.question_rounds || 1) >= 2) return '這部分先保持未知，不再追問，也不據此推論你的飲食習慣。之後有明確資料仍可主動補充。';
  review.question_rounds = 2;
  writeRecord('ReviewQuestions', review, config);
  return truncateText(reply, 1800);
}

function buildReviewAnswerChanges(action, userId, config) {
  var review = ownedRecord('ReviewQuestions', action.review_id, userId, config);
  if (!review) throw new Error('找不到這份日報問題，請指出要補充哪天哪一餐。');
  var answer = String(action.answer_text || '').trim();
  if (!answer) throw new Error('請提供實際補充內容。');
  var fields = {}, context = {};
  ['place', 'activity', 'context_note'].forEach(function (key) {
    if (!action[key]) return;
    var value = String(action[key]).trim();
    if (value.length > 500 || answer.indexOf(value) < 0) throw new Error('情境需要使用你明確提供的原文，請再說明實際情況。');
    context[key] = { value: value, source: 'user_reported', evidence: answer, confirmed_at: nowIso(config) };
  });
  if (action.eaten_at) {
    var time = String(action.eaten_at);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(time) || !isFinite(Date.parse(time)) || Date.parse(time) > Date.now() + 60000 ||
        eventTimestampIso(Date.parse(time), config) !== time) throw new Error('請提供有效且不在未來的實際用餐日期與時間。');
    fields.eaten_at = time;
    fields.date = validRecordDate(eventDate(Date.parse(time), config), config);
    context.eaten_at = { value: time, source: 'user_reported', evidence: answer, confirmed_at: nowIso(config) };
  }
  if (!Object.keys(context).length) throw new Error('還無法確定要更新什麼，請補充用餐時間或當次情境。');
  var ids = JSON.parse(review.food_ids_json), newGroup = createUuid();
  var changes = ids.map(function (id) {
    var food = ownedRecord('MealLogs', id, userId, config);
    if (!food) throw new Error('問題中的食物已刪除或合併，請指定目前要修正的食品。');
    var previous = food.context_json ? JSON.parse(food.context_json) : {};
    var update = Object.assign({}, fields, { context_json: stringifyJson(Object.assign(previous, context)) });
    // Do not join a different date's meal simply because its upload timestamp is close.
    if (fields.date && fields.date !== normalizeSheetDate(food.date, config)) update.meal_group_id = newGroup;
    return recordChange('MealLogs', food, update);
  });
  changes.push(recordChange('ReviewQuestions', review, { answer: answer, answered_at: nowIso(config) }));
  return changes;
}

function reportReviewEvidence(userId, start, end, config) {
  return readSheetRows('ReviewQuestions', config).filter(function (row) {
    return String(row.user_id) === String(userId) && isActiveStatus(row.status) && row.answer && isDateInRange(row.date, start, end, config);
  }).map(function (row) { return { date: normalizeSheetDate(row.date, config), question: row.question, user_answer: row.answer }; });
}

function buildBehaviorEvidence(userId, range, config) {
  var start = addDaysToDateString(range.startDate, -21, config);
  var logs = getActiveMealLogsByDateRange(userId, start, range.endDate, config);
  var body = getBodyMetricsByDateRange(userId, start, range.endDate, config);
  var weeks = [];
  for (var offset = -21; offset <= 0; offset += 7) {
    var first = addDaysToDateString(range.startDate, offset, config), last = addDaysToDateString(first, 6, config);
    var foods = logs.filter(function (row) { return isDateInRange(row.date, first, last, config); });
    var dailyWeight = {};
    body.forEach(function (row) {
      if (!isDateInRange(row.date, first, last, config) || !hasSheetValue(row.weight_kg) || Number(row.weight_kg) <= 0) return;
      var date = normalizeSheetDate(row.date, config);
      if (!dailyWeight[date] || compareRecordTime(row, dailyWeight[date]) > 0) dailyWeight[date] = row;
    });
    var weights = Object.keys(dailyWeight).map(function (date) { return Number(dailyWeight[date].weight_kg); });
    weeks.push({ start: first, end: last, food_count: foods.length, confirmed_time_foods: foods.filter(function (row) { return Boolean(row.eaten_at); }).length,
      measured_days: weights.length, average_weight_kg: weights.length >= 3 ? Math.round(weights.reduce(function (a, b) { return a + b; }, 0) / weights.length * 100) / 100 : null,
      weight_measurements: Object.keys(dailyWeight).sort().map(function (date) { var row = dailyWeight[date]; return { date: date, recorded_at: row.timestamp, weight_kg: Number(row.weight_kg) }; }) });
  }
  return { weeks: weeks, notes: 'Actual eating times are unknown unless eaten_at is set. Measurements are self-reported; recorded_at is not necessarily measurement time. Missing days are not zero. Food names do not establish micronutrient amounts.',
    total_food_rows: logs.length, supplied_food_rows: Math.min(logs.length, 180), truncated: logs.length > 180,
    foods: logs.slice().sort(compareRecordTime).slice(-180).map(function (row) { return {
      id: row.id, date: normalizeSheetDate(row.date, config), group: mealGroupKey(row), name: row.meal_name,
      uploaded_at: row.timestamp, eaten_at: row.eaten_at || null, confirmed_context: row.context_json || null,
      nutrition_source: row.source_type || null, favorite_snapshot: row.favorite_snapshot || null,
      calories: getEffectiveMealCalories(row), protein: row.protein_g, carbs: row.carbs_g, fat: row.fat_g,
      confidence: row.confidence, uncertainty: row.uncertainty };
    }), answers: reportReviewEvidence(userId, start, range.endDate, config) };
}

function reportDataHash(userId, endDate, config, tables) {
  // Ignore journal versions and UI bookkeeping, but include all factual inputs used by reports.
  var data = ['MealLogs', 'BodyMetrics', 'ReviewQuestions', 'UserProfile'].map(function (table) {
    return (tables ? tables[table] : readSheetRows(table, config)).filter(function (row) {
      return String(row.user_id) === String(userId) && (!row.date || normalizeSheetDate(row.date, config) <= endDate) &&
        (table === 'UserProfile' || isActiveStatus(row.status));
    }).map(function (row) {
      var value = backupSheetRecord(row, table);
      ['version', 'updated_at', 'question_rounds', 'answered_at'].forEach(function (key) { delete value[key]; });
      return value;
    }).sort(function (a, b) { return String(a.id || a.user_id).localeCompare(String(b.id || b.user_id)); });
  });
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, stringifyJson(data)));
}

function captureReportBaselines(userId, config, changes) {
  var result = {}, byEnd = {}, tables = {};
  var dates = changes.reduce(function (all, change) { return all.concat([change.before, change.after]); }, []).filter(function (row) { return row && row.date; }).map(function (row) { return normalizeSheetDate(row.date, config); });
  var memories = readSheetRows('MemoryIndex', config).filter(function (row) {
    return String(row.user_id) === String(userId) && dates.some(function (date) { return isDateInRange(date,
      row.memory_type === 'weekly' ? addDaysToDateString(normalizeSheetDate(row.period_start, config), -21, config) : row.period_start, row.period_end, config); });
  });
  if (!memories.length) return result;
  ['MealLogs', 'BodyMetrics', 'ReviewQuestions', 'UserProfile'].forEach(function (table) { tables[table] = readSheetRows(table, config); });
  memories.forEach(function (row) {
    var end = normalizeSheetDate(row.period_end, config);
    result[row.id] = byEnd[end] || (byEnd[end] = reportDataHash(userId, end, config, tables));
  });
  return result;
}

function queueReportRefresh(memory, config, baselineHash, baselineFingerprint) {
  if (['daily', 'weekly'].indexOf(memory.memory_type) < 0) return;
  var id = memory.memory_type + ':' + memory.user_id + ':' + normalizeSheetDate(memory.period_start, config);
  var current = readSheetRows('ReportRefresh', config).filter(function (row) { return row.id === id; })[0];
  var pending = current && current.status === 'pending';
  writeRecord('ReportRefresh', Object.assign({}, current || {}, { id: id, user_id: memory.user_id,
    date: normalizeSheetDate(memory.period_start, config), status: 'pending', attempts: 0, error: '', revision: createUuid(), previous_conclusion: '', baseline_set: '',
    due_at: new Date(Date.now() + 10 * 60000).toISOString(),
    baseline_hash: pending ? current.baseline_hash : baselineHash || '',
    baseline_fingerprint: pending ? current.baseline_fingerprint : baselineFingerprint || '' }), config);
}

function isCurrentReportRefresh(job, config) {
  var current = readSheetRows('ReportRefresh', config).filter(function (row) { return row.id === job.id; })[0];
  return current && current.status === 'pending' && current.revision === job.revision;
}

function assertReportRefreshCurrent(config) {
  if (config.refreshJob && !isCurrentReportRefresh(config.refreshJob, config)) throw new Error('Report refresh superseded by a newer edit');
}

function reportConclusion(markdown) {
  var match = /## 一句話結論\s*\n([\s\S]*?)(?=\n## |$)/.exec(markdown || '');
  return match ? match[1].replace(/\*\*/g, '').trim() : '';
}

// Background refresh keeps the webhook fast; updates the existing Drive file and sends a short correction.
function processReportRefresh(config) {
  var jobs = readSheetRows('ReportRefresh', config).filter(function (row) { return row.status === 'pending' && Number(row.attempts || 0) < 3 && (!row.due_at || Date.parse(row.due_at) <= Date.now()); }).slice(0, 2);
  jobs.forEach(function (job) {
    if (!withRecordWriteLock(function () {
      if (!isCurrentReportRefresh(job, config)) return false;
      job.attempts = Number(job.attempts || 0) + 1; writeRecord('ReportRefresh', job, config); return true;
    })) return;
    try {
      var receiptId = 'refresh:' + job.id + ':' + job.revision;
      var receipt = readSheetRows('ProcessedEvents', config).filter(function (row) { return row.id === receiptId; })[0];
      if (receipt) {
        return withRecordWriteLock(function () {
        if (!isCurrentReportRefresh(job, config)) return;
        if (!deliverStoredEvent(receipt, {}, config)) throw new Error('Report correction delivery pending');
        job.status = 'done'; job.error = ''; writeRecord('ReportRefresh', job, config); return;
        });
      }
      var weekly = job.id.indexOf('weekly:') === 0, date = normalizeSheetDate(job.date, config);
      var old = readSheetRows('MemoryIndex', config).filter(function (row) { return String(row.user_id) === String(job.user_id) && row.memory_type === (weekly ? 'weekly' : 'daily') && normalizeSheetDate(row.period_start, config) === date; })[0];
      if (old && job.baseline_hash && job.baseline_hash === reportDataHash(job.user_id, normalizeSheetDate(old.period_end, config), config)) {
        return withRecordWriteLock(function () {
        if (!isCurrentReportRefresh(job, config)) return;
        old.fingerprint = job.baseline_fingerprint || ''; writeRecord('MemoryIndex', old, config);
        job.status = 'done'; job.error = ''; writeRecord('ReportRefresh', job, config); return;
        });
      }
      var previous = old ? DriveApp.getFileById(old.drive_file_id).getBlob().getDataAsString('UTF-8') : '';
      if (!job.baseline_set) {
        job.previous_conclusion = reportConclusion(previous); job.baseline_set = 'yes';
        withRecordWriteLock(function () { if (isCurrentReportRefresh(job, config)) writeRecord('ReportRefresh', job, config); });
      }
      var refreshConfig = Object.assign({}, config, { refreshJob: job });
      var memory = weekly ? generateWeeklyMemory(job.user_id, date, refreshConfig) : generateDailyMemory(job.user_id, date, refreshConfig);
      withRecordWriteLock(function () {
      if (!isCurrentReportRefresh(job, config)) return;
      var conclusion = reportConclusion(memory.markdown);
      if (!weekly || conclusion !== job.previous_conclusion) {
        deliverReportOnce(receiptId, job.user_id, { type: 'text', text:
          date + (weekly ? ' 週報已依最新紀錄修正。' : ' 日報已依你的補充更新。') +
          (conclusion ? '\n更新後判斷：' + truncateText(conclusion, 500) : '') + '\n完整回顧：' + memory.file.driveUrl }, config);
      }
      job.status = 'done'; job.error = '';
      writeRecord('ReportRefresh', job, config);
      });
    } catch (error) {
      job.error = truncateText(error.message || String(error), 500);
      if (job.attempts >= 3) job.status = 'failed';
      appendSystemEvent({ user_id: job.user_id, action_taken: 'report_refresh', success: false, error: job.error }, config);
    }
    withRecordWriteLock(function () { if (isCurrentReportRefresh(job, config)) writeRecord('ReportRefresh', job, config); });
  });
}
