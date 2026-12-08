// Persistent IDs are the only mutation targets. Legacy rows remain ungrouped.
function positiveOrDefault(value, fallback) {
  return hasSheetValue(value) && isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
}

function compareRecordTime(a, b) {
  return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime() || Number(a._rowNumber || 0) - Number(b._rowNumber || 0);
}

function writeRecord(table, record, config) {
  var sheet = getSheetByName(table, config);
  var values = valuesForSheetRecord(record, table);
  var key = table === 'ApiUsage' ? 'attempt_id' : table === 'UserProfile' || table === 'ConversationState' ? 'user_id' : 'id';
  var existing = [], lastRow = sheet.getLastRow(), keyColumn = SHEET_SCHEMAS[table].indexOf(key) + 1;
  if (record[key] && keyColumn > 0 && lastRow > 1) {
    sheet.getRange(2, keyColumn, lastRow - 1, 1).getValues().forEach(function (value, index) {
      if (String(value[0]) === String(record[key])) existing.push({ _rowNumber: index + 2 });
    });
  }
  if (existing.length > 1) throw new Error('偵測到重複識別碼，已停止寫入以保護紀錄。');
  if (existing.length) sheet.getRange(existing[0]._rowNumber, 1, 1, values.length).setValues([values]);
  else if (record._rowNumber && !record[key]) sheet.getRange(record._rowNumber, 1, 1, values.length).setValues([values]);
  else sheet.appendRow(values);
  SpreadsheetApp.flush();
}

function ownedRecord(table, id, userId, config, includeDeleted) {
  return readSheetRows(table, config).filter(function (row) {
    return String(row.id) === String(id) && String(row.user_id) === String(userId) && (includeDeleted || isActiveStatus(row.status));
  })[0] || null;
}

function mealGroupKey(row) {
  return row.meal_group_id || 'legacy:' + row.id;
}

function countMealGroups(rows) {
  var ids = {};
  rows.forEach(function (row) { ids[mealGroupKey(row)] = true; });
  return Object.keys(ids).length;
}

function groupMealRows(rows, config) {
  var groups = {};
  rows.slice().sort(compareRecordTime).forEach(function (row) {
    var key = mealGroupKey(row);
    if (!groups[key]) groups[key] = { id: key, label: row.meal_label || '舊紀錄', date: normalizeSheetDate(row.date, config), calories: 0, foods: [] };
    groups[key].calories += getEffectiveMealCalories(row);
    groups[key].foods.push({ id: row.id, name: row.meal_name, calories: getEffectiveMealCalories(row), version: Number(row.version || 0) });
  });
  return Object.keys(groups).map(function (key) { return groups[key]; });
}

function assignMealGroup(record, config) {
  if (record.meal_group_id) return;
  var state = getConversationState(record.user_id, config);
  var anchors = {};
  getActiveMealLogsByDate(record.user_id, record.date, config).forEach(function (row) {
    if (row.meal_group_id && (!anchors[row.meal_group_id] || compareRecordTime(row, anchors[row.meal_group_id]) < 0)) anchors[row.meal_group_id] = row;
  });
  var candidates = Object.keys(anchors).map(function (id) { return anchors[id]; }).filter(function (row) {
    return Math.abs(new Date(record.timestamp) - new Date(row.timestamp)) <= config.mealWindowMinutes * 60000;
  }).sort(function (a, b) {
    return Math.abs(new Date(record.timestamp) - new Date(a.timestamp)) - Math.abs(new Date(record.timestamp) - new Date(b.timestamp));
  });
  if (state.nextMeal && state.nextMeal.date === record.date) {
    record.meal_group_id = state.nextMeal.id;
    record.meal_label = state.nextMeal.label;
  } else if (candidates.length) {
    record.meal_group_id = candidates[0].meal_group_id;
    record.meal_label = candidates[0].meal_label;
  } else {
    record.meal_group_id = createUuid();
    record.meal_label = '用餐';
  }
}

function refreshRecordDates(records, userId, config, baselines) {
  var dates = {};
  records.forEach(function (row) { if (row && row.date) dates[normalizeSheetDate(row.date, config)] = true; });
  Object.keys(dates).forEach(function (date) { upsertDailySummary(calculateDailySummary(userId, date, config), config); });
  // Saved reports remain available, but are marked stale until regenerated.
  readSheetRows('MemoryIndex', config).forEach(function (row) {
    if (String(row.user_id) !== String(userId)) return;
    if (Object.keys(dates).some(function (date) { return isDateInRange(date,
      row.memory_type === 'weekly' ? addDaysToDateString(normalizeSheetDate(row.period_start, config), -21, config) : row.period_start, row.period_end, config); })) {
      var originalFingerprint = row.fingerprint;
      row.fingerprint = '';
      writeRecord('MemoryIndex', row, config);
      queueReportRefresh(row, config, baselines && baselines[row.id], originalFingerprint);
    }
  });
}

function invalidateUserPending(userId, config) {
  ['operation', 'meal_correction'].forEach(function (kind) { clearPendingActions(userId, kind, config); });
}

function withRecordWriteLock(work) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('資料正在更新，請稍後重試。');
  try { return work(); } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
}

function commitRecordChanges(userId, changes, description, config) {
  return withRecordWriteLock(function () { return commitRecordChangesLocked(userId, changes, description, config); });
}

function commitRecordChangesLocked(userId, changes, description, config) {
  if (!changes.length) throw new Error('沒有可修改的資料。');
  var baselines = captureReportBaselines(userId, config, changes);
  changes.forEach(function (change) {
    if (['MealLogs', 'BodyMetrics', 'UserProfile', 'ReviewQuestions', 'FavoriteMeals'].indexOf(change.table) < 0) throw new Error('Unsupported table');
    if (String(change.after.user_id) !== String(userId)) throw new Error('Record ownership mismatch');
    if (change.before && String(change.before.user_id) !== String(userId)) throw new Error('Record ownership mismatch');
    if (change.before) {
      var current = change.table === 'UserProfile' ? getUserProfile(userId, config) : ownedRecord(change.table, change.before.id, userId, config, true);
      if (!current || stringifyJson(backupSheetRecord(current, change.table)) !== stringifyJson(backupSheetRecord(change.before, change.table))) throw new Error('資料剛有更新，請重新提出這次修改。');
    }
    change.after.version = Number(change.before && change.before.version || 0) + 1;
  });
  var journal = { id: createUuid(), timestamp: nowIso(config), user_id: userId, action_type: 'record_change',
    payload_json: stringifyJson({ changes: changes, description: description }), status: 'prepared', event_id: ACTIVE_EVENT ? ACTIVE_EVENT.id : '' };
  if (journal.payload_json.length > 45000) throw new Error('這次修改資料過多，請分筆操作。');
  appendUndoAction(journal, config);
  try {
    changes.forEach(function (change) { writeRecord(change.table, change.after, config); });
    SpreadsheetApp.flush();
  } catch (error) {
    // Keep the prepared journal if rollback itself fails, for explicit recovery.
    rollbackPreparedChanges(userId, changes, config);
    var failedJournal = readSheetRows('UndoActions', config).filter(function (row) { return row.id === journal.id; })[0];
    resolveUndoAction(failedJournal._rowNumber, 'rolled_back', config);
    throw error;
  }
  var savedJournal = readSheetRows('UndoActions', config).filter(function (row) { return row.id === journal.id; })[0];
  resolveUndoAction(savedJournal._rowNumber, 'active', config);
  invalidateUserPending(userId, config);
  refreshRecordDates(changes.reduce(function (all, change) { return all.concat([change.before, change.after]); }, []), userId, config, baselines);
  return changes.map(function (change) { return change.after; });
}

function recordChange(table, before, fields) {
  return { table: table, before: before ? backupSheetRecord(before, table) : null,
    after: Object.assign({}, before || {}, fields) };
}

function rollbackPreparedChanges(userId, changes, config) {
  changes.slice().reverse().forEach(function (change) {
    var current = change.table === 'UserProfile' ? getUserProfile(userId, config) : ownedRecord(change.table, change.after.id, userId, config, true);
    if (!current) return;
    var snapshot = stringifyJson(backupSheetRecord(current, change.table));
    if (change.before && snapshot === stringifyJson(change.before)) return;
    if (snapshot !== stringifyJson(backupSheetRecord(change.after, change.table))) throw new Error('資料已變更，需要人工檢查中斷紀錄。');
    var restored = Object.assign({}, current, change.before || (change.table === 'UserProfile' ? { target_calories: '', protein_target_g: '' } : { status: 'deleted' }));
    // Row positions can change; never reuse a historical position.
    restored._rowNumber = current._rowNumber;
    writeRecord(change.table, restored, config);
  });
  refreshRecordDates(changes.reduce(function (all, change) { return all.concat([change.before, change.after]); }, []), userId, config);
}

// Run manually in Apps Script after inspecting prepared UndoActions and ProcessedEvents.
function recoverPreparedChanges() {
  var config = getConfig(), lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) throw new Error('系統忙碌，請稍後重試。');
  try {
    readSheetRows('UndoActions', config).filter(function (row) { return row.status === 'prepared'; }).forEach(function (row) {
      rollbackPreparedChanges(row.user_id, extractJsonObject(row.payload_json).changes, config);
      resolveUndoAction(row._rowNumber, 'rolled_back', config);
    });
  } finally { lock.releaseLock(); }
}

function undoRecordChange(userId, undo, config) {
  var payload = extractJsonObject(undo.payload_json);
  var inverse = [];
  payload.changes.forEach(function (change) {
    var current = change.table === 'UserProfile' ? getUserProfile(userId, config) : ownedRecord(change.table, change.after.id, userId, config, true);
    if (!current || stringifyJson(backupSheetRecord(current, change.table)) !== stringifyJson(backupSheetRecord(change.after, change.table))) {
      throw new Error('資料已變更，無法直接復原這次操作，請指定要修正的紀錄。');
    }
  });
  payload.changes.slice().reverse().forEach(function (change) {
    var current = change.table === 'UserProfile' ? getUserProfile(userId, config) : ownedRecord(change.table, change.after.id, userId, config, true);
    if (!current) throw new Error('無法復原：原資料已不存在。');
    if (change.table === 'UserProfile') {
      inverse.push(recordChange(change.table, current, change.before || { target_calories: '', protein_target_g: '' }));
    } else {
      var restored = Object.assign({}, current, change.before || { status: 'deleted' });
      restored._rowNumber = current._rowNumber;
      inverse.push(recordChange(change.table, current, restored));
    }
  });
  commitRecordChanges(userId, inverse, '復原：' + payload.description, config);
  resolveUndoAction(getLatestUndoAction(userId, config)._rowNumber, 'undo_completed', config);
  resolveUndoAction(undo._rowNumber, 'undone', config);
  rebaseUndoVersions(userId, payload.changes, inverse, config);
  saveConversationState(userId, focusMealChanges(getConversationState(userId, config), inverse), config);
  return '已復原\n' + describeChanges(inverse);
}

function rebaseUndoVersions(userId, originals, restoredChanges, config) {
  // Only advance a prior journal that exactly matches the snapshot we restored.
  // External edits still fail the normal full-snapshot validation.
  readSheetRows('UndoActions', config).filter(function (row) {
    return String(row.user_id) === String(userId) && row.status === 'active' && row.action_type === 'record_change';
  }).forEach(function (row) {
    var payload = extractJsonObject(row.payload_json), changed = false;
    payload.changes.forEach(function (prior) {
      originals.forEach(function (original) {
        if (prior.table !== original.table || !original.before ||
            stringifyJson(backupSheetRecord(prior.after, prior.table)) !== stringifyJson(original.before)) return;
        var restored = restoredChanges.filter(function (item) {
          return item.table === original.table && (item.table === 'UserProfile' || item.after.id === original.after.id);
        })[0];
        if (restored) { prior.after.version = restored.after.version; changed = true; }
      });
    });
    if (changed) { row.payload_json = stringifyJson(payload); writeRecord('UndoActions', row, config); }
  });
}

function validRecordDate(value, config) {
  var text = String(value || todayDate(config));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || isNaN(Date.parse(text)) || new Date(text + 'T12:00:00Z').toISOString().slice(0, 10) !== text || text > calendarDate(config)) {
    throw new Error('日期無效，請指定今天或過去的日期。');
  }
  return text;
}

function validateBodyValues(metrics) {
  var ranges = { weight_kg: [1, 500], body_fat_percent: [0.1, 75], muscle_mass_kg: [0.1, 250], bmi: [1, 150],
    visceral_fat: [0, 100], basal_metabolic_rate_kcal: [100, 10000], body_age: [1, 150], water_percent: [1, 100], bone_mass_kg: [0.1, 30], inbody_score: [0, 100] };
  var result = {};
  Object.keys(ranges).forEach(function (key) {
    if (!hasSheetValue(metrics[key])) return;
    var number = Number(metrics[key]);
    if (!isFinite(number) || number < ranges[key][0] || number > ranges[key][1]) throw new Error('身體數據超出可接受範圍：' + key);
    result[key] = number;
  });
  if (!Object.keys(result).length) throw new Error('沒有讀到可用的身體數據，請重拍或輸入體重。');
  return result;
}

function validateNutritionValues(total) {
  ['calories_kcal', 'protein_g', 'carbs_g', 'fat_g'].forEach(function (key) {
    if (!hasSheetValue(total[key]) || !isFinite(Number(total[key])) || Number(total[key]) < 0 || Number(total[key]) > 10000) {
      throw new Error('營養資料不完整，請重拍清楚的照片。');
    }
  });
  return total;
}
