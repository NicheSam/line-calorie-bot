var SHEET_SCHEMAS = {
  MealLogs: [
    'id',
    'timestamp',
    'date',
    'user_id',
    'line_message_id',
    'drive_file_id',
    'drive_url',
    'meal_name',
    'ai_calories',
    'corrected_calories',
    'protein_g',
    'carbs_g',
    'fat_g',
    'confidence',
    'uncertainty',
    'user_note',
    'model_used',
    'raw_json',
    'status',
    'rule_matches',
    'risk_tags',
    'adjustment_reasons',
    'meal_group_id', 'meal_label', 'version', 'source_type', 'evidence_json', 'eaten_at', 'context_json', 'favorite_id', 'favorite_version', 'favorite_snapshot'
  ],
  UserProfile: [
    'user_id',
    'timezone',
    'goal',
    'target_calories',
    'protein_target_g',
    'estimated_tdee',
    'accuracy_mode',
    'created_at',
    'updated_at'
  ],
  FoodRules: [
    'food_keyword',
    'portion_unit',
    'calories_per_unit',
    'protein_per_unit',
    'carbs_per_unit',
    'fat_per_unit',
    'note',
    'enabled',
    'updated_at',
    'category',
    'risk_tags',
    'correction_policy',
    'priority'
  ],
  BodyMetrics: [
    'id',
    'timestamp',
    'date',
    'user_id',
    'source_type',
    'line_message_id',
    'drive_file_id',
    'drive_url',
    'weight_kg',
    'body_fat_percent',
    'muscle_mass_kg',
    'bmi',
    'visceral_fat',
    'basal_metabolic_rate_kcal',
    'body_age',
    'water_percent',
    'bone_mass_kg',
    'inbody_score',
    'confidence',
    'uncertainty',
    'user_note',
    'model_used',
    'raw_json',
    'status', 'version'
  ],
  SystemEvents: [
    'timestamp',
    'user_id',
    'message_type',
    'event_type',
    'action_taken',
    'success',
    'error',
    'raw_event'
  ],
  ApiUsage: [
    'timestamp',
    'model',
    'task_type',
    'input_tokens',
    'output_tokens',
    'estimated_cost_usd',
    'line_message_id',
    'success',
    'error', 'attempt_id', 'duration_ms', 'thinking_tokens', 'reserved_cost_usd', 'usage_origin', 'http_status'
  ],
  MemoryIndex: [
    'id',
    'memory_type',
    'date',
    'period_start',
    'period_end',
    'drive_file_id',
    'drive_url',
    'title',
    'summary',
    'tags',
    'created_at',
    'updated_at',
    'source_logs_range', 'user_id', 'fingerprint'
  ],
  DailySummary: [
    'date',
    'user_id',
    'total_calories',
    'total_protein',
    'total_carbs',
    'total_fat',
    'meal_count',
    'target_calories',
    'protein_target',
    'calorie_gap',
    'protein_gap', 'food_count'
  ],
  PendingActions: [
    'id',
    'timestamp',
    'expires_at',
    'user_id',
    'action_type',
    'payload_json',
    'status'
  ],
  UndoActions: [
    'id',
    'timestamp',
    'user_id',
    'action_type',
    'payload_json',
    'status', 'event_id'
  ],
  ConversationState: ['user_id', 'expires_at', 'state_json'],
  ImageReferences: ['id', 'user_id', 'payload_json', 'status', 'expires_at'],
  FavoriteMeals: ['id', 'user_id', 'name', 'shop', 'portion', 'items_json', 'status', 'version', 'created_at', 'updated_at', 'usage_count', 'last_used_at'],
  FavoriteTickets: ['id', 'user_id', 'kind', 'payload_json', 'status', 'expires_at'],
  ReviewQuestions: ['id', 'user_id', 'date', 'question', 'food_ids_json', 'answer', 'answered_at', 'status', 'version', 'question_rounds'],
  ReportRefresh: ['id', 'user_id', 'date', 'status', 'attempts', 'error', 'revision', 'previous_conclusion', 'baseline_set', 'due_at', 'baseline_hash', 'baseline_fingerprint'],
  ProcessedEvents: ['id', 'user_id', 'timestamp', 'status', 'result_json', 'delivery_status', 'retry_key', 'checkpoint_json'],
  WebhookInbox: ['id', 'user_id', 'timestamp', 'event_json', 'status', 'attempts', 'error'],
  WebhookDebug: [
    'timestamp',
    'stage',
    'raw_body',
    'error'
  ]
};

var SPREADSHEET_HANDLES = {};
function getSpreadsheet(config) {
  if (!SPREADSHEET_HANDLES[config.sheetId]) SPREADSHEET_HANDLES[config.sheetId] = SpreadsheetApp.openById(config.sheetId);
  return SPREADSHEET_HANDLES[config.sheetId];
}

function getSheetByName(sheetName, config) {
  checkEventLock(sheetName);
  var spreadsheet = getSpreadsheet(config);
  var sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(sheetName);
  }

  return sheet;
}

function ensureSheets(config) {
  Object.keys(SHEET_SCHEMAS).forEach(function (sheetName) {
    var sheet = getSheetByName(sheetName, config);
    var expected = SHEET_SCHEMAS[sheetName];
    if (sheet.getMaxColumns() < expected.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), expected.length - sheet.getMaxColumns());
    var current = sheet.getRange(1, 1, 1, expected.length).getValues()[0];

    current.forEach(function (header, index) {
      if (header && header !== expected[index]) throw new Error('Schema mismatch: ' + sheetName + ', column ' + (index + 1));
    });
    if (current.join('\u0000') !== expected.join('\u0000')) {
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
    }
  });
}

function appendRowObject(sheetName, record, config) {
  var sheet = getSheetByName(sheetName, config);
  var headers = SHEET_SCHEMAS[sheetName];
  var row = headers.map(function (header) {
    return record[header] === undefined || record[header] === null ? '' : record[header];
  });
  sheet.appendRow(row);
  SpreadsheetApp.flush();
}

function appendMealLog(record, config) {
  assignMealGroup(record, config);
  record.version = 1;
  appendRowObject('MealLogs', record, config);
}

function appendBodyMetric(record, config) {
  appendRowObject('BodyMetrics', record, config);
}

function appendSystemEvent(record, config) {
  appendRowObject('SystemEvents', {
    timestamp: record.timestamp || nowIso(config),
    user_id: record.user_id || '',
    message_type: record.message_type || '',
    event_type: record.event_type || '',
    action_taken: record.action_taken || '',
    success: record.success ? 'TRUE' : 'FALSE',
    error: record.error || '',
    raw_event: record.raw_event || ''
  }, config);
}

function appendApiUsage(record, config) {
  // Actual provider attempts are logged centrally; ignore legacy feature counters.
  if (!record.attempt_id) return null;
  var row = {
    timestamp: record.timestamp || nowIso(config),
    model: record.model || '',
    task_type: record.task_type || '',
    input_tokens: record.input_tokens || 0,
    output_tokens: record.output_tokens || 0,
    estimated_cost_usd: record.estimated_cost_usd || 0,
    line_message_id: record.line_message_id || '',
    success: record.success ? 'TRUE' : 'FALSE',
    error: record.error || '',
    attempt_id: record.attempt_id,
    duration_ms: record.duration_ms || 0,
    thinking_tokens: record.thinking_tokens || 0,
    reserved_cost_usd: record.reserved_cost_usd || 0,
    usage_origin: record.usage_origin || '', http_status: record.http_status || ''
  };
  appendRowObject('ApiUsage', row, config);
  return row; // Callers update this object instead of re-reading the whole sheet.
}

function appendMemoryIndex(record, config) {
  if (!record.user_id) throw new Error('Memory requires user_id');
  var existing = readSheetRows('MemoryIndex', config).filter(function (row) {
    return String(row.user_id) === String(record.user_id) && row.memory_type === record.memory_type &&
      normalizeSheetDate(row.period_start, config) === record.period_start && normalizeSheetDate(row.period_end, config) === record.period_end;
  })[0];
  if (existing) {
    record.id = existing.id;
    record.created_at = existing.created_at;
    writeRecord('MemoryIndex', Object.assign({}, existing, record), config);
  } else appendRowObject('MemoryIndex', record, config);
}

function appendWebhookDebug(record, config) {
  appendRowObject('WebhookDebug', {
    timestamp: record.timestamp || nowIso(config),
    stage: record.stage || '',
    raw_body: record.raw_body || '',
    error: record.error || ''
  }, config);
}

function appendPendingAction(record, config) {
  appendRowObject('PendingActions', {
    id: record.id,
    timestamp: record.timestamp || nowIso(config),
    expires_at: record.expires_at || '',
    user_id: record.user_id || '',
    action_type: record.action_type || '',
    payload_json: record.payload_json || '',
    status: record.status || 'pending'
  }, config);
}

function appendUndoAction(record, config) {
  appendRowObject('UndoActions', {
    id: record.id,
    timestamp: record.timestamp || nowIso(config),
    user_id: record.user_id || '',
    action_type: record.action_type || '',
    payload_json: record.payload_json || '',
    status: record.status || 'active', event_id: record.event_id || ''
  }, config);
}

// Per-event counters of whole-sheet reads (readSheetRows only; range reads and
// key-column scans are not counted). Reported in the dialogue-latency log line.
var SHEET_READ_STATS = { count: 0, ms: 0 };

function readSheetRows(sheetName, config) {
  var sheet = getSheetByName(sheetName, config);
  var readStarted = Date.now();
  var values = sheet.getDataRange().getValues();
  SHEET_READ_STATS.count += 1; SHEET_READ_STATS.ms += Date.now() - readStarted;

  if (values.length <= 1) {
    return [];
  }

  var headers = values[0];

  return values.slice(1).map(function (row, rowIndex) {
    var record = { _rowNumber: rowIndex + 2 };
    headers.forEach(function (header, columnIndex) {
      record[header] = row[columnIndex];
    });
    return record;
  });
}

function findLatestActiveMealLog(userId, config) {
  var rows = readSheetRows('MealLogs', config).sort(compareRecordTime);

  for (var index = rows.length - 1; index >= 0; index -= 1) {
    if (String(rows[index].user_id) === String(userId) && isActiveStatus(rows[index].status)) {
      return rows[index];
    }
  }

  return null;
}

function updateLastMealCalories(userId, calories, note, config) {
  return updateLastMealNutrition(userId, {
    calories: calories
  }, note, config);
}

function updateLastMealNutrition(userId, correction, note, config) {
  var row = findLatestActiveMealLog(userId, config);

  if (!row) {
    return null;
  }

  return applyMealNutritionCorrectionById(row.id, userId, Number(row.version || 0), correction || {}, note, config);
}

function applyMealNutritionCorrectionByRow(rowNumber, correction, note, config) {
  throw new Error('Row-number mutations are disabled; use a stable record ID.');
}

function applyMealNutritionCorrectionById(mealId, userId, version, correction, note, config) {
  var target = ownedRecord('MealLogs', mealId, userId, config);
  if (!target || Number(target.version || 0) !== Number(version)) return null;
  var nutrition = deriveCorrectedNutrition(target, correction);
  var change = recordChange('MealLogs', target, { corrected_calories: nutrition.calories, protein_g: nutrition.protein,
    carbs_g: nutrition.carbs, fat_g: nutrition.fat, user_note: note });
  commitRecordChanges(userId, [change], '修正食物', config);
  change.after._beforeNutrition = nutrition.before;
  change.after._afterNutrition = nutrition.after;
  change.after._correctionMeta = nutrition.meta;
  return change.after;
}


function deriveCorrectedNutrition(row, correction) {
  var before = {
    calories: getEffectiveMealCalories(row),
    protein: toNumber(row.protein_g, 0),
    carbs: toNumber(row.carbs_g, 0),
    fat: toNumber(row.fat_g, 0)
  };
  var hasCalories = hasSheetValue(correction.calories);
  var hasProtein = hasSheetValue(correction.protein);
  var hasCarbs = hasSheetValue(correction.carbs);
  var hasFat = hasSheetValue(correction.fat);
  var lockCalories = Boolean(correction.lockCalories) && !hasCalories;
  var protein = hasProtein ? Number(correction.protein) : before.protein;
  var carbs = hasCarbs ? Number(correction.carbs) : before.carbs;
  var fat = hasFat ? Number(correction.fat) : before.fat;
  var calories = hasCalories ? Number(correction.calories) : null;
  var meta = [];

  if (hasCalories && !hasProtein && !hasCarbs && !hasFat) {
    var calorieOnly = rebalanceMacrosToCalories({
      protein: protein,
      carbs: carbs,
      fat: fat
    }, calories, {
      protein: true,
      carbs: Boolean(correction.lockCarbs),
      fat: Boolean(correction.lockFat)
    }, inferMealCorrectionPolicy(row));

    protein = calorieOnly.protein;
    carbs = calorieOnly.carbs;
    fat = calorieOnly.fat;
    calories = calorieOnly.calories;
    meta.push('僅修正熱量，蛋白質先維持原值，熱量差額優先分配到碳水與脂肪');
  } else if (hasCalories) {
    var mixedCorrection = rebalanceMacrosToCalories({
      protein: protein,
      carbs: carbs,
      fat: fat
    }, calories, {
      protein: hasProtein || Boolean(correction.lockProtein) || (!hasProtein && (hasCarbs || hasFat)),
      carbs: hasCarbs || Boolean(correction.lockCarbs),
      fat: hasFat || Boolean(correction.lockFat)
    }, inferMealCorrectionPolicy(row));

    protein = mixedCorrection.protein;
    carbs = mixedCorrection.carbs;
    fat = mixedCorrection.fat;
    calories = mixedCorrection.calories;

    if (mixedCorrection.conflict) {
      meta.push('指定營養素換算熱量已高於指定熱量，改以營養素換算熱量為準');
    } else {
      meta.push('指定熱量與部分營養素，其餘熱量差額優先由未指定的碳水與脂肪調整');
    }
  } else if (hasProtein || hasCarbs || hasFat) {
    if (lockCalories) {
      calories = before.calories;
      meta.push('指定營養素後，熱量依使用者要求維持原值，不用 4/4/9 重新計算');
    } else {
      calories = macroCalories(protein, carbs, fat);
      meta.push('指定營養素後，熱量依 4/4/9 公式重新計算');
    }
  } else {
    calories = before.calories;
  }

  return {
    calories: roundNonNegative(calories),
    protein: roundNonNegative(protein),
    carbs: roundNonNegative(carbs),
    fat: roundNonNegative(fat),
    before: before,
    after: {
      calories: roundNonNegative(calories),
      protein: roundNonNegative(protein),
      carbs: roundNonNegative(carbs),
      fat: roundNonNegative(fat)
    },
    meta: meta
  };
}

function macroCalories(protein, carbs, fat) {
  return toNumber(protein, 0) * 4 + toNumber(carbs, 0) * 4 + toNumber(fat, 0) * 9;
}

function rebalanceMacrosToCalories(macros, targetCalories, locked, policy) {
  var result = {
    protein: Math.max(0, toNumber(macros.protein, 0)),
    carbs: Math.max(0, toNumber(macros.carbs, 0)),
    fat: Math.max(0, toNumber(macros.fat, 0)),
    calories: roundNonNegative(targetCalories),
    conflict: false
  };
  var target = Math.max(0, toNumber(targetCalories, 0));
  var delta = target - macroCalories(result.protein, result.carbs, result.fat);

  if (Math.abs(delta) <= 1) {
    return result;
  }

  if (delta > 0) {
    addMacroEnergy(result, delta, locked, policy);
  } else {
    removeMacroEnergy(result, Math.abs(delta), locked);
  }

  var finalCalories = macroCalories(result.protein, result.carbs, result.fat);

  if (Math.abs(finalCalories - target) > 2) {
    result.calories = roundNonNegative(finalCalories);
    result.conflict = true;
  }

  return result;
}

function addMacroEnergy(result, energy, locked, policy) {
  var shares = getUnlockedEnergyShares(locked, policy);

  if (shares.carbs > 0) {
    result.carbs += (energy * shares.carbs) / 4;
  }

  if (shares.fat > 0) {
    result.fat += (energy * shares.fat) / 9;
  }

  if (shares.protein > 0) {
    result.protein += (energy * shares.protein) / 4;
  }
}

function removeMacroEnergy(result, energy, locked) {
  var remaining = energy;
  remaining = reduceMacro(result, 'carbs', 4, remaining, locked.carbs);
  remaining = reduceMacro(result, 'fat', 9, remaining, locked.fat);
  remaining = reduceMacro(result, 'protein', 4, remaining, locked.protein);
}

function reduceMacro(result, key, kcalPerGram, energy, locked) {
  if (locked || energy <= 0) {
    return energy;
  }

  var currentEnergy = result[key] * kcalPerGram;
  var removed = Math.min(currentEnergy, energy);
  result[key] = Math.max(0, result[key] - removed / kcalPerGram);
  return energy - removed;
}

function getUnlockedEnergyShares(locked, policy) {
  var carbShare = locked.carbs ? 0 : policy.carbShare;
  var fatShare = locked.fat ? 0 : policy.fatShare;
  var proteinShare = locked.protein ? 0 : policy.proteinShare;
  var total = carbShare + fatShare + proteinShare;

  if (total <= 0 && !locked.protein) {
    return { protein: 1, carbs: 0, fat: 0 };
  }

  if (total <= 0 && !locked.carbs) {
    return { protein: 0, carbs: 1, fat: 0 };
  }

  if (total <= 0 && !locked.fat) {
    return { protein: 0, carbs: 0, fat: 1 };
  }

  if (total <= 0) {
    return { protein: 0, carbs: 0, fat: 0 };
  }

  return {
    protein: proteinShare / total,
    carbs: carbShare / total,
    fat: fatShare / total
  };
}

function inferMealCorrectionPolicy(row) {
  var text = [
    row.meal_name || '',
    row.uncertainty || '',
    row.raw_json || ''
  ].join(' ');

  if (/(炸|酥|雞排|炸雞|薯條|年糕|起司|芝士|奶油|白醬|青醬|漢堡|披薩|蛋塔|甜點|塔|派|醬)/.test(text)) {
    return { proteinShare: 0, carbShare: 0.35, fatShare: 0.65 };
  }

  if (/(飯|麵|義大利麵|炒飯|炒麵|米粉|冬粉|麵包|吐司|貝果|地瓜|馬鈴薯|玉米|粥)/.test(text)) {
    return { proteinShare: 0, carbShare: 0.65, fatShare: 0.35 };
  }

  return { proteinShare: 0, carbShare: 0.5, fatShare: 0.5 };
}

function previewMealNutritionCorrection(userId, correction, config) {
  var row = findLatestActiveMealLog(userId, config);

  if (!row) {
    return null;
  }

  var nutrition = deriveCorrectedNutrition(row, correction || {});
  row._beforeNutrition = nutrition.before;
  row._afterNutrition = {
    calories: nutrition.calories,
    protein: nutrition.protein,
    carbs: nutrition.carbs,
    fat: nutrition.fat
  };
  row._correctionMeta = nutrition.meta;
  return {
    row: row,
    nutrition: nutrition
  };
}

function cancelLastMealLog(userId, note, config) {
  var latest = findLatestActiveMealLog(userId, config);
  if (!latest) return null;
  var changes = [recordChange('MealLogs', latest, { status: 'deleted', user_note: note })];
  commitRecordChanges(userId, changes, '刪除食物', config);
  return changes[0].after;
}


function getUserIdsWithActiveLogsByDate(date, config) {
  var rows = readSheetRows('MealLogs', config);
  var userIds = {};

  rows.forEach(function (row) {
    if (isSameSheetDate(row.date, date, config) && isActiveStatus(row.status) && row.user_id) {
      userIds[String(row.user_id)] = true;
    }
  });

  return Object.keys(userIds);
}

function getUserIdsWithActivityByDate(date, config) {
  var userIds = {};

  readSheetRows('MealLogs', config).forEach(function (row) {
    if (isSameSheetDate(row.date, date, config) && isActiveStatus(row.status) && row.user_id) {
      userIds[String(row.user_id)] = true;
    }
  });

  getBodyMetricsByDate('', date, config).forEach(function (row) {
    if (row.user_id) {
      userIds[String(row.user_id)] = true;
    }
  });

  return Object.keys(userIds);
}

function getUserIdsWithActivityByDateRange(startDate, endDate, config) {
  var userIds = {};

  readSheetRows('MealLogs', config).forEach(function (row) {
    if (isDateInRange(row.date, startDate, endDate, config) && isActiveStatus(row.status) && row.user_id) {
      userIds[String(row.user_id)] = true;
    }
  });

  getBodyMetricsByDateRange('', startDate, endDate, config).forEach(function (row) {
    if (row.user_id) {
      userIds[String(row.user_id)] = true;
    }
  });

  return Object.keys(userIds);
}

function getActiveMealLogsByDate(userId, date, config) {
  return readSheetRows('MealLogs', config).filter(function (row) {
    return (!userId || String(row.user_id) === String(userId)) &&
      isSameSheetDate(row.date, date, config) &&
      isActiveStatus(row.status);
  });
}

function getActiveMealLogsByDateRange(userId, startDate, endDate, config) {
  return readSheetRows('MealLogs', config).filter(function (row) {
    return (!userId || String(row.user_id) === String(userId)) &&
      isDateInRange(row.date, startDate, endDate, config) &&
      isActiveStatus(row.status);
  });
}

function getCorrectedMealLogsByDateRange(userId, startDate, endDate, config) {
  return getActiveMealLogsByDateRange(userId, startDate, endDate, config).filter(function (row) {
    return hasSheetValue(row.corrected_calories);
  });
}

function getLatestPendingAction(userId, actionType, config) {
  var rows = readSheetRows('PendingActions', config);

  for (var index = rows.length - 1; index >= 0; index -= 1) {
    if (String(rows[index].user_id) === String(userId) &&
      String(rows[index].action_type) === String(actionType) &&
      String(rows[index].status) === 'pending' &&
      !isPendingActionExpired(rows[index], config)) {
      return rows[index];
    }
  }

  return null;
}

function getLatestUndoAction(userId, config) {
  var rows = readSheetRows('UndoActions', config);

  for (var index = rows.length - 1; index >= 0; index -= 1) {
    if (String(rows[index].user_id) === String(userId) &&
      String(rows[index].status) === 'active') {
      return rows[index];
    }
  }

  return null;
}

function resolveUndoAction(rowNumber, status, config) {
  var sheet = getSheetByName('UndoActions', config);
  sheet.getRange(rowNumber, 6).setValue(status);
  SpreadsheetApp.flush();
}

function undoLastAction(userId, config) {
  var undo = getLatestUndoAction(userId, config);

  if (!undo) {
    return null;
  }

  var payload = extractJsonObject(undo.payload_json);
  var meal = payload.meal || {};
  var actionType = String(undo.action_type || '');
  var restored;

  if (actionType === 'meal_correction') {
    restored = restoreMealLogRecord(meal, config);
    resolveUndoAction(undo._rowNumber, restored ? 'undone' : 'failed', config);
    return restored ? {
      actionType: actionType,
      meal: restored
    } : null;
  }

  if (actionType === 'delete_meal') {
    restored = restoreDeletedMealLog(meal, config);
    resolveUndoAction(undo._rowNumber, restored ? 'undone' : 'failed', config);
    return restored ? {
      actionType: actionType,
      meal: restored
    } : null;
  }

  resolveUndoAction(undo._rowNumber, 'unsupported', config);
  return null;
}

function backupSheetRecord(row, sheetName) {
  var headers = SHEET_SCHEMAS[sheetName];
  var backup = {};

  headers.forEach(function (header) {
    backup[header] = row[header] === undefined || row[header] === null ? '' : row[header];
    if (backup[header] !== '' && /^(date|period_start|period_end)$/.test(header)) backup[header] = normalizeSheetDate(backup[header], { timezone: 'Asia/Taipei' });
    if (backup[header] !== '' && /^(timestamp|eaten_at|created_at|updated_at|answered_at|expires_at|due_at)$/.test(header) && isFinite(new Date(backup[header]).getTime())) backup[header] = eventTimestampIso(new Date(backup[header]).getTime(), { timezone: 'Asia/Taipei' });
  });

  return backup;
}

function valuesForSheetRecord(record, sheetName) {
  return SHEET_SCHEMAS[sheetName].map(function (header) {
    return record[header] === undefined || record[header] === null ? '' : record[header];
  });
}

function findMealLogById(mealId, config) {
  if (!mealId) {
    return null;
  }

  return readSheetRows('MealLogs', config).filter(function (row) {
    return String(row.id) === String(mealId);
  })[0] || null;
}

function restoreMealLogRecord(meal, config) {
  if (!meal || !meal.id) {
    return null;
  }

  var sheet = getSheetByName('MealLogs', config);
  var existing = findMealLogById(meal.id, config);
  meal.version = Number(existing && existing.version || 0) + 1;
  var values = valuesForSheetRecord(meal, 'MealLogs');

  if (existing) {
    sheet.getRange(existing._rowNumber, 1, 1, values.length).setValues([values]);
  } else {
    sheet.appendRow(values);
  }

  if (meal.drive_file_id) {
    try {
      restoreDriveFileById(meal.drive_file_id);
    } catch (error) {
      meal._driveRestoreError = error.message || String(error);
    }
  }

  SpreadsheetApp.flush();
  var result = findMealLogById(meal.id, config) || meal;
  result._driveRestoreError = meal._driveRestoreError;
  return result;
}

function restoreDeletedMealLog(meal, config) {
  if (!meal || !meal.id) {
    return null;
  }

  var existing = findMealLogById(meal.id, config);

  if (existing && isActiveStatus(existing.status)) {
    return existing;
  }

  meal.status = meal.status || 'active';
  return restoreMealLogRecord(meal, config);
}

function resolvePendingAction(rowNumber, status, config) {
  var sheet = getSheetByName('PendingActions', config);
  sheet.getRange(rowNumber, 7).setValue(status);
  SpreadsheetApp.flush();
}

function clearPendingActions(userId, actionType, config) {
  readSheetRows('PendingActions', config).forEach(function (row) {
    if (String(row.user_id) === String(userId) &&
      String(row.action_type) === String(actionType) &&
      String(row.status) === 'pending') {
      resolvePendingAction(row._rowNumber, 'cancelled', config);
    }
  });
}

function isPendingActionExpired(row, config) {
  var expires = new Date(row.expires_at).getTime();
  return !row.expires_at || !isFinite(expires) || expires < Date.now();
}

function getBodyMetricsByDate(userId, date, config) {
  return readSheetRows('BodyMetrics', config).filter(function (row) {
    return (!userId || String(row.user_id) === String(userId)) &&
      isSameSheetDate(row.date, date, config) &&
      isActiveStatus(row.status);
  });
}

function getBodyMetricsByDateRange(userId, startDate, endDate, config) {
  return readSheetRows('BodyMetrics', config).filter(function (row) {
    return (!userId || String(row.user_id) === String(userId)) &&
      isDateInRange(row.date, startDate, endDate, config) &&
      isActiveStatus(row.status);
  });
}

function getDailySummariesByDateRange(userId, startDate, endDate, config) {
  return readSheetRows('DailySummary', config).filter(function (row) {
    return (!userId || String(row.user_id) === String(userId)) &&
      isDateInRange(row.date, startDate, endDate, config);
  });
}

function getApiUsageSummary(date, config) {
  var rows = readSheetRows('ApiUsage', config);
  var today = normalizeSheetDate(date, config);
  var todayRows = rows.filter(function (row) {
    return normalizeSheetDate(row.timestamp, config) === today;
  });
  var totalRows = rows;

  return {
    date: today,
    todayCalls: todayRows.length,
    todaySuccessfulCalls: countSuccessfulApiUsage(todayRows),
    todayEstimatedCostUsd: sumApiUsageCost(todayRows),
    totalCalls: totalRows.length,
    totalSuccessfulCalls: countSuccessfulApiUsage(totalRows),
    totalEstimatedCostUsd: sumApiUsageCost(totalRows)
  };
}

function countSuccessfulApiUsage(rows) {
  return rows.filter(function (row) {
    return String(row.success).toUpperCase() === 'TRUE';
  }).length;
}

function sumApiUsageCost(rows) {
  return rows.reduce(function (sum, row) {
    return sum + toNumber(row.estimated_cost_usd, 0);
  }, 0);
}

function findLatestBodyMetric(userId, config) {
  var rows = readSheetRows('BodyMetrics', config).sort(compareRecordTime);

  for (var index = rows.length - 1; index >= 0; index -= 1) {
    if (String(rows[index].user_id) === String(userId) && isActiveStatus(rows[index].status)) {
      return rows[index];
    }
  }

  return null;
}

function getRecentBodyMetrics(userId, limit, config) {
  var maxRows = limit || 30;
  var rows = readSheetRows('BodyMetrics', config).filter(function (row) {
    return String(row.user_id) === String(userId) && isActiveStatus(row.status);
  });

  return rows.sort(compareRecordTime).slice(Math.max(0, rows.length - maxRows));
}

function isActiveStatus(status) {
  var normalized = String(status || '').trim().toLowerCase();
  return normalized === '' || normalized === 'active' || normalized === 'true';
}

function normalizeSheetDate(value, config) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, config.timezone, 'yyyy-MM-dd');
  }

  var text = String(value || '').trim();
  // JSON serializes sheet Date cells as UTC instants. Restore the calendar day in the sheet timezone.
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    var instant = new Date(text);
    if (!isNaN(instant.getTime())) return Utilities.formatDate(instant, config.timezone, 'yyyy-MM-dd');
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    return text.slice(0, 10);
  }

  return text;
}

function isSameSheetDate(value, expectedDate, config) {
  return normalizeSheetDate(value, config) === normalizeSheetDate(expectedDate, config);
}

function isDateInRange(value, startDate, endDate, config) {
  var normalized = normalizeSheetDate(value, config);
  var start = normalizeSheetDate(startDate, config);
  var end = normalizeSheetDate(endDate, config);

  return normalized >= start && normalized <= end;
}

function getUserProfile(userId, config) {
  return readSheetRows('UserProfile', config).filter(function (row) {
    return String(row.user_id) === String(userId);
  })[0] || null;
}

function getEnabledFoodRules(config) {
  return readSheetRows('FoodRules', config).filter(function (row) {
    return String(row.enabled).trim().toUpperCase() !== 'FALSE' && String(row.food_keyword || '').trim();
  }).map(function (row) {
    return {
      food_keyword: String(row.food_keyword || '').trim(),
      portion_unit: String(row.portion_unit || '').trim(),
      calories_per_unit: toNumber(row.calories_per_unit, 0),
      protein_per_unit: toNumber(row.protein_per_unit, 0),
      carbs_per_unit: toNumber(row.carbs_per_unit, 0),
      fat_per_unit: toNumber(row.fat_per_unit, 0),
      note: String(row.note || '').trim(),
      category: String(row.category || '').trim(),
      risk_tags: String(row.risk_tags || '').trim(),
      correction_policy: String(row.correction_policy || '').trim(),
      priority: toNumber(row.priority, 0)
    };
  });
}

function appendDefaultFoodRulesIfEmpty(config) {
  var sheet = getSheetByName('FoodRules', config);

  if (sheet.getLastRow() > 1) {
    return;
  }

  var now = nowIso(config);
  var defaults = typeof getDefaultFoodRules === 'function'
    ? getDefaultFoodRules(config)
    : [
      ['蒸餃', '顆', 55, 2.5, 6, 2.2, '一般台式蒸餃粗估', 'TRUE', now],
      ['水餃', '顆', 50, 2.5, 6, 1.8, '一般水餃粗估', 'TRUE', now]
    ];

  sheet.getRange(2, 1, defaults.length, defaults[0].length).setValues(defaults);
  SpreadsheetApp.flush();
}

function calculateDailySummary(userId, date, config) {
  var logs = getActiveMealLogsByDate(userId, date, config);
  var profile = getUserProfile(userId, config);
  var targetCalories = positiveOrDefault(profile && profile.target_calories, config.defaultTargetCalories);
  var proteinTarget = positiveOrDefault(profile && profile.protein_target_g, config.defaultProteinTargetG);

  var summary = logs.reduce(function (acc, row) {
    acc.totalCalories += getEffectiveMealCalories(row);
    acc.totalProtein += toNumber(row.protein_g, 0);
    acc.totalCarbs += toNumber(row.carbs_g, 0);
    acc.totalFat += toNumber(row.fat_g, 0);
    acc.mealCount += 1;
    return acc;
  }, {
    date: date,
    userId: userId,
    totalCalories: 0,
    totalProtein: 0,
    totalCarbs: 0,
    totalFat: 0,
    mealCount: 0,
    targetCalories: targetCalories,
    proteinTarget: proteinTarget
  });

  summary.calorieGap = summary.targetCalories - summary.totalCalories;
  summary.foodCount = logs.length;
  summary.mealCount = countMealGroups(logs);
  summary.meals = groupMealRows(logs, config);
  summary.proteinGap = summary.proteinTarget - summary.totalProtein;
  return summary;
}

function getEffectiveMealCalories(row) {
  if (hasSheetValue(row.corrected_calories)) {
    return toNumber(row.corrected_calories, 0);
  }

  return toNumber(row.ai_calories, 0);
}

function hasSheetValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function upsertDailySummary(summary, config) {
  var sheet = getSheetByName('DailySummary', config);
  var rows = readSheetRows('DailySummary', config);
  var existing = rows.filter(function (row) {
    return isSameSheetDate(row.date, summary.date, config) && String(row.user_id) === String(summary.userId);
  })[0];
  var values = [
    summary.date,
    summary.userId,
    Math.round(summary.totalCalories),
    Math.round(summary.totalProtein),
    Math.round(summary.totalCarbs),
    Math.round(summary.totalFat),
    summary.mealCount,
    summary.targetCalories,
    summary.proteinTarget,
    Math.round(summary.calorieGap),
    Math.round(summary.proteinGap),
    summary.foodCount
  ];

  if (existing) {
    sheet.getRange(existing._rowNumber, 1, 1, values.length).setValues([values]);
  } else {
    sheet.appendRow(values);
  }
}
