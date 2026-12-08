// Keep actual eating time separate from upload time and the nutrition-day boundary.
function mealTimeFields(food, action, config) {
  var fields = {}, oldDate = normalizeSheetDate(food.date, config);
  if (action.eaten_at) {
    var time = String(action.eaten_at);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(time) || !isFinite(Date.parse(time)) ||
        Date.parse(time) > Date.now() + 60000 || eventTimestampIso(Date.parse(time), config) !== time) {
      throw new Error('請提供有效且不在未來的實際用餐日期與時間。');
    }
    fields.eaten_at = time;
    fields.date = validRecordDate(eventDate(Date.parse(time), config), config);
  } else if (action.date) {
    fields.date = validRecordDate(action.date, config);
    if (fields.date !== oldDate) fields.eaten_at = '';
  }
  if (Object.prototype.hasOwnProperty.call(fields, 'eaten_at')) {
    var context = food.context_json ? JSON.parse(food.context_json) : {};
    delete context.eaten_at;
    if (fields.eaten_at) context.eaten_at = { value: fields.eaten_at, source: 'user_reported' };
    fields.context_json = stringifyJson(context);
  }
  if (fields.date && fields.date !== oldDate) fields.meal_group_id = createUuid();
  // Foods moved to the same eaten_at belong to the same meal (one at a time or in a batch).
  if (fields.eaten_at && !action.group_id && !action.label) {
    var sameTime = getActiveMealLogsByDate(food.user_id, fields.date || oldDate, config).filter(function (row) {
      return row.id !== food.id && row.eaten_at && eventTimestampIso(Date.parse(row.eaten_at), config) === fields.eaten_at;
    })[0];
    if (sameTime) { fields.meal_group_id = mealGroupKey(sameTime); fields.meal_label = sameTime.meal_label || '用餐'; }
  }
  if (action.group_id) {
    var group = getActiveMealLogsByDate(food.user_id, fields.date || oldDate, config).filter(function (row) { return mealGroupKey(row) === action.group_id; })[0];
    if (!group) throw new Error('找不到指定日期的餐次。');
    fields.meal_group_id = mealGroupKey(group); fields.meal_label = group.meal_label || '用餐';
  } else if (action.label) {
    fields.meal_label = truncateText(action.label, 30);
    if (action.intent === 'move_food') fields.meal_group_id = createUuid();
  }
  return fields;
}

function focusMealChanges(state, changes) {
  var foods = changes.filter(function (change) { return change.table === 'MealLogs' && isActiveStatus(change.after.status); });
  if (foods.length) {
    state.focusFoodId = foods[foods.length - 1].after.id;
    state.focusFoodIds = foods.map(function (change) { return change.after.id; });
    state.focusUpdatedAt = Date.now();
    state.pendingMacroEdit = null;
    // The edit lock is created only by 修正這筆 (or a direct macro edit). Saving the
    // locked food keeps it current; any other change (a new photo, another food) ends it.
    // Locking after every photo blocked multi-food requests for 30 minutes.
    var locked = state.editFoodTarget && foods.filter(function (change) { return change.after.id === state.editFoodTarget.id; })[0];
    // null, not delete: rememberTurn merges this object into the stored state, where a
    // missing key would keep the old lock (and the old clarification).
    if (locked) state.editFoodTarget = { id: locked.after.id, version: Number(locked.after.version || 0), expiresAt: Date.now() + 30 * 60000 };
    else state.editFoodTarget = null;
    state.clarification = null;
  }
  return state;
}

// Merge compatible edits before reading/writing the row so one request has one undo snapshot.
function combineMealEdits(operations) {
  var result = [], positions = {};
  operations.forEach(function (operation) {
    if (operation.target_ids && operation.target_ids.some(function (id, index, ids) { return ids.indexOf(id) !== index; })) throw new Error('同一筆紀錄重複指定。');
    var expanded = operation.target_ids && operation.target_ids.length ? operation.target_ids.map(function (id) {
      var copy = Object.assign({}, operation, { target_id: id }); delete copy.target_ids; return copy;
    }) : [operation];
    expanded.forEach(function (item) {
      if (!item.target_id || ['correct_food', 'move_food'].indexOf(item.intent) < 0) { result.push(item); return; }
      var prior = positions[item.target_id];
      if (!prior) { prior = Object.assign({}, item); positions[item.target_id] = prior; result.push(prior); return; }
      Object.keys(item).forEach(function (key) {
        if (key === 'intent' || key === 'target_ids' || !hasSheetValue(item[key])) return;
        if (hasSheetValue(prior[key]) && stringifyJson(prior[key]) !== stringifyJson(item[key])) throw new Error('同一筆餐點收到不同的' + key + '，請指定要採用的值。');
        prior[key] = item[key];
      });
      prior.intent = 'correct_food';
    });
  });
  return result;
}

function undoSelectedMealAction(action, userId, config) {
  var undo = getLatestUndoAction(userId, config);
  if (!undo || undo.action_type !== 'record_change') return '沒有可復原的動作。';
  var ids = action.target_ids && action.target_ids.length ? action.target_ids : action.target_id ? [action.target_id] : [];
  var changes = extractJsonObject(undo.payload_json).changes;
  if (ids.length && (ids.some(function (id) { return !changes.some(function (c) { return c.table === 'MealLogs' && c.after.id === id; }); }) ||
      changes.some(function (c) { return c.table === 'MealLogs' && ids.indexOf(c.after.id) < 0; }))) {
    return '這些餐點不完全對應上一個操作，尚未復原。請從餐點卡片指定要修正的內容。';
  }
  return undoRecordChange(userId, undo, config);
}

function safeConversationAnswer(text) {
  // A conversational answer has no mutation result and must never claim one.
  if (/(?:已|幫你|幫您|為你|為您).{0,18}(?:記錄|紀錄|新增|修改|更新|刪除|復原|移動|調整為)/.test(text || '')) {
    return '這次尚未修改紀錄。請直接說要改哪一筆及內容，例如「這份改成晚上7點」。';
  }
  return text;
}

function currentMealFocus(state, userId, config) {
  if (state.editFoodTarget) { state.focusFoodId = state.editFoodTarget.id; state.focusFoodIds = [state.editFoodTarget.id]; return state; }
  var latest = findLatestActiveMealLog(userId, config);
  if (!latest) return state;
  if (!state.focusFoodId || !ownedRecord('MealLogs', state.focusFoodId, userId, config) || !state.focusUpdatedAt || Date.parse(latest.timestamp) > Number(state.focusUpdatedAt)) {
    if (state.focusFoodId && state.focusFoodId !== latest.id) delete state.clarification;
    state.focusFoodId = latest.id; state.focusFoodIds = [latest.id];
    state.focusUpdatedAt = Date.now();
  }
  return state;
}

function normalizeMealRelativeDates(action, text, calendarToday, config) {
  if (/\d{4}-\d{2}-\d{2}|\d{1,2}[月/]\d{1,2}|(?:星期|週|周)[一二三四五六日天]/.test(text)) return action;
  var mentions = String(text).match(/今天|今日|昨天|昨日|前天/g) || [];
  var offsets = { '今天': 0, '今日': 0, '昨天': -1, '昨日': -1, '前天': -2 };
  var unique = mentions.reduce(function (all, word) { all[offsets[word]] = true; return all; }, {});
  // Multiple source/destination days need the semantic parser; do not flatten them.
  if (Object.keys(unique).length !== 1) return action;
  var actualDate = addDaysToDateString(calendarToday, Number(Object.keys(unique)[0]), config);
  function normalize(operation) {
    if (operation.intent === 'batch') { (operation.operations || []).forEach(normalize); return; }
    if (['correct_food', 'move_food', 'review_answer'].indexOf(operation.intent) < 0) return;
    if (operation.eaten_at && /^\d{4}-\d{2}-\d{2}T/.test(operation.eaten_at)) {
      operation.eaten_at = actualDate + operation.eaten_at.slice(10);
      operation.date = eventDate(Date.parse(operation.eaten_at), config);
    } else if (operation.date) operation.date = actualDate;
  }
  normalize(action);
  return action;
}

// Real provider, synthetic records only. Never writes food, reports, or sends LINE messages.
function verifyMealEditUnderstanding() {
  var config = getConfig();
  var data = { today: '2026-10-03', calendar_today: '2026-10-03',
    state: { focusFoodId: 'new-food', focusFoodIds: ['new-food'], focusUpdatedAt: Date.now(), history: [] },
    foods: [
      { id: 'old-food', name: '炸雞排', date: '2026-09-24', uploaded_at: '2026-09-24T18:00:00+08:00', eaten_at: null, calories: 500, protein: 30, carbs: 30, fat: 25 },
      { id: 'new-food', name: '炸黑輪串', date: '2026-10-02', uploaded_at: '2026-10-02T21:58:00+08:00', eaten_at: null, calories: 300, protein: 12, carbs: 30, fat: 14 }
    ], report_questions: [{ id: 'old-review', date: '2026-09-24', question: '炸雞排是幾點吃的？', foods: [{ id: 'old-food', name: '炸雞排' }] }],
    body: [], memories: [], favorite_meals: [] };
  var cases = [
    { text: '這份是中午12點的', check: function (a) { return a.intent === 'correct_food' && a.target_id === 'new-food' && a.eaten_at === '2026-10-02T12:00:00+08:00'; } },
    { text: '這個是炸雞肉串跟炸雞塊 重新評估', check: function (a) { return a.intent === 'correct_food' && a.target_id === 'new-food' && a.name && a.name.indexOf('雞') >= 0 && ['calories', 'protein', 'carbs', 'fat'].every(function (key) { return hasSheetValue(a[key]); }); } },
    { text: '這份改成昨天晚上7點，700卡', check: function (a) { var ops = a.intent === 'batch' ? combineMealEdits(a.operations) : [a]; return ops.length === 1 && ops[0].target_id === 'new-food' && ops[0].eaten_at === '2026-10-02T19:00:00+08:00' && ops[0].calories === 700; } },
    { text: '炸黑輪串復原', check: function (a) { return a.intent === 'undo'; } }
  ];
  cases.forEach(function (scenario, index) {
    var result = understandConversation(scenario.text, 'synthetic-user', config, data);
    if (result.confidence !== 'high' || !scenario.check(result)) throw new Error('Synthetic context case ' + (index + 1) + ' failed: ' + stringifyJson(result));
    console.log('PASS synthetic context case ' + (index + 1));
  });
  console.log('PASS: meal context, re-estimation, combined time/calorie edit and undo. No personal records changed.');
}

// Live AI, synthetic data only (no records, no LINE messages): the food chosen with
// 修正這筆 wins over an older record with the same name (2026-11-21 conversation).
function verifyEditTargetUnderstanding() {
  var config = getConfig();
  var data = { today: '2026-11-21', calendar_today: '2026-11-21',
    state: { focusFoodId: 'duck-new', focusFoodIds: ['duck-new'], focusUpdatedAt: Date.now(), history: [] },
    editing: { id: 'duck-new', name: '鴨肉飯便當', date: '2026-11-21' },
    foods: [
      { id: 'duck-old', name: '鴨肉飯便當', date: '2026-11-15', uploaded_at: '2026-11-15T12:10:00+08:00', eaten_at: null, calories: 600, protein: 25, carbs: 78, fat: 20 },
      { id: 'duck-new', name: '鴨肉飯便當', date: '2026-11-21', uploaded_at: '2026-11-21T14:03:00+08:00', eaten_at: null, calories: 580, protein: 24, carbs: 75, fat: 20 },
      { id: 'soup', name: '當歸鴨肉湯', date: '2026-11-21', uploaded_at: '2026-11-21T14:04:00+08:00', eaten_at: null, calories: 280, protein: 22, carbs: 10, fat: 16 }
    ], report_questions: [], body: [], memories: [], favorite_meals: [] };
  ['改昨天晚上10點', '鴨肉飯便當改昨天晚上10點'].forEach(function (text, index) {
    var result = understandConversation(text, 'synthetic-user', config, data);
    var ops = result.intent === 'batch' ? result.operations : [result];
    if (ops.length !== 1 || ['correct_food', 'move_food'].indexOf(ops[0].intent) < 0 || ops[0].target_id !== 'duck-new' ||
        ops[0].eaten_at !== '2026-11-20T22:00:00+08:00') throw new Error('Edit target case ' + (index + 1) + ' failed: ' + stringifyJson(result));
    console.log('PASS edit target case ' + (index + 1));
  });
  console.log('PASS: the food being edited wins over an older namesake. No personal records changed.');
}

function verifyMealEditStorage() {
  var config = getConfig();
  var headers = getSheetByName('ReportRefresh', config).getRange(1, 1, 1, SHEET_SCHEMAS.ReportRefresh.length).getValues()[0];
  ['due_at', 'baseline_hash', 'baseline_fingerprint'].forEach(function (field) {
    if (headers.indexOf(field) < 0) throw new Error('Missing report refresh field: ' + field);
  });
  var triggers = ScriptApp.getProjectTriggers().map(function (trigger) { return trigger.getHandlerFunction(); });
  if (triggers.indexOf('scheduledDailyMemoryJob') < 0 || triggers.indexOf('scheduledWebhookInboxJob') < 0) throw new Error('Required scheduler missing');
  console.log('PASS: report debounce columns and existing report/inbox schedulers are present.');
}

function simpleMealTimeEdit(text, userId, config) {
  // Narrow shortcut: no food names, report answers or nutrition edits are swallowed here.
  var match = /^(?:(?:這份|這個|這筆)(?:是|的時間)?|時間)?\s*(?:改成?|改為|改到|是)?\s*(今天|今日|昨天|昨日|前天)?\s*的?\s*(早上|上午|中午|下午|晚上|晚間|凌晨)\s*(\d{1,2})\s*[點时時:：](?:(半)|(\d{1,2})(?:分)?)?\s*(?:的|吃的)?[。！!\s]*$/.exec(text);
  if (!match) return null;
  var state = currentMealFocus(getConversationState(userId, config), userId, config);
  var food = state.focusFoodId ? ownedRecord('MealLogs', state.focusFoodId, userId, config) : null;
  if (!food) return null;
  // Without 修正這筆, "the latest food" is only unambiguous when it is alone in its meal;
  // otherwise let the intent parser decide (it may mean the whole meal).
  if (!state.editFoodTarget && getActiveMealLogsByDate(userId, normalizeSheetDate(food.date, config), config).filter(function (row) {
    return mealGroupKey(row) === mealGroupKey(food);
  }).length > 1) return null;
  var hour = Number(match[3]), minute = match[4] ? 30 : Number(match[5] || 0);
  if (hour > 12 || hour < 1 || minute > 59) return null;
  if (/下午|晚上|晚間/.test(match[2]) && hour < 12) hour += 12;
  if (/早上|上午|凌晨/.test(match[2]) && hour === 12) hour = 0;
  if (match[2] === '中午' && hour < 11) hour += 12;
  // 昨天/前天 are calendar days (like the intent parser); without one, keep the food's own day.
  var offsets = { '今天': 0, '今日': 0, '昨天': -1, '昨日': -1, '前天': -2 };
  var date = match[1] ? addDaysToDateString(calendarDate(config), offsets[match[1]], config) :
    food.eaten_at ? eventTimestampIso(Date.parse(food.eaten_at), config).slice(0, 10) : normalizeSheetDate(food.date, config);
  var time = date + 'T' + ('0' + hour).slice(-2) + ':' + ('0' + minute).slice(-2) + ':00+08:00';
  return { intent: 'correct_food', target_id: food.id, eaten_at: time };
}
