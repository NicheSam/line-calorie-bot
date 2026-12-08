function getImageReference(id, userId, config) {
  var row = ownedRecord('ImageReferences', id, userId, config);
  if (!row || new Date(row.expires_at).getTime() <= Date.now()) throw new Error('這份圖片資訊已到期，請重新提供。');
  return row;
}

function imageReferenceData(userId, config) {
  var state = getConversationState(userId, config);
  if (!state.imageReferenceId) return null;
  try { var row = getImageReference(state.imageReferenceId, userId, config); return { id: row.id, data: JSON.parse(row.payload_json) }; }
  catch (error) { return null; }
}

function handleImageReference(event, parsed, state, config) {
  var userId = getEventUserId(event), targetId = state.nextEvidence ? state.nextEvidence.id : state.focusFoodId;
  var target = targetId ? ownedRecord('MealLogs', targetId, userId, config) : null;
  var id = 'image:' + event.message.id;
  var payload = { parsed: parsed, date: state.nextMeal ? state.nextMeal.date : eventDate(event.timestamp, config),
    target_id: target ? target.id : null, target_version: target ? target.version : null, message_id: event.message.id };
  writeRecord('ImageReferences', { id: id, user_id: userId, payload_json: stringifyJson(payload), status: 'active', expires_at: new Date(Date.now() + 24 * 3600000).toISOString() }, config);
  // Save into the latest state: a fixed operation may have changed it while the image was read.
  var latest = getConversationState(userId, config); latest.imageReferenceId = id; saveConversationState(userId, latest, config);
  var description = '已讀取「' + (parsed.name || '營養資訊') + '」\n' + truncateText(parsed.reference_text || '', 1400);
  if (parsed.ranges) description += '\n估算範圍：' + truncateText(parsed.ranges, 500);
  if (parsed.total) description += '\n' + [['calories_kcal', '熱量'], ['protein_g', '蛋白質'], ['carbs_g', '碳水'], ['fat_g', '脂肪']].map(function (field) { return field[1] + ': ' + (hasSheetValue(parsed.total[field[0]]) ? parsed.total[field[0]] : '未知'); }).join(' · ');
  rememberTurn(userId, '[營養截圖]', description, config);
  if ((parsed.usage === 'update' || state.nextEvidence) && target) {
    return applyImageReference(event, id, 'update', config);
  }
  if (parsed.usage !== 'reference') return applyImageReference(event, id, 'new', config);
  var buttons = [quickPostback('記為一餐', 'imgnew', id)];
  if (target) buttons.push(quickPostback('更新上一筆', 'imgupdate', id));
  buttons.push(quickPostback('僅供參考', 'imgreference', id));
  replyMessagesToLine(event.replyToken, [{ type: 'text', text: truncateText(description + '\n尚未新增攝取量。' + (target ? '可更新「' + target.meal_name + '」。' : '') +
    '已保留作為對話參考。', 4500), quickReply: { items: buttons } }], config);
}

function applyImageReference(event, id, mode, config) {
  var userId = getEventUserId(event), reference = getImageReference(id, userId, config), data = JSON.parse(reference.payload_json), parsed = data.parsed;
  if (mode === 'reference') { replyConversation(event, '已保留圖片資訊作為參考，沒有新增攝取量。', config); return; }
  if (reference.status !== 'active') throw new Error('這份圖片已套用，沒有重複新增。');
  var total;
  try { total = validateNutritionValues(parsed.total || {}); }
  catch (error) { replyConversation(event, '已保留「' + (parsed.name || '這張圖片') + '」的可讀資訊，但還無法合理估算攝取量。告訴我食物名稱或大約份量即可，不必重拍；目前尚未新增餐點。', config); return; }
  var target = mode === 'update' ? ownedRecord('MealLogs', data.target_id, userId, config) : null;
  if (mode === 'update' && (!target || Number(target.version) !== Number(data.target_version))) throw new Error('原餐點已改變，請重新指定要更新的餐點。');
  var row = { id: target ? target.id : createUuid(), user_id: userId, date: target ? target.date : validRecordDate(data.date, config),
    timestamp: target ? target.timestamp : eventTimestampIso(event.timestamp, config), line_message_id: target ? target.line_message_id : data.message_id,
    meal_name: target ? target.meal_name : parsed.name || '餐點總計', status: 'active',
    protein_g: total.protein_g, carbs_g: total.carbs_g, fat_g: total.fat_g,
    user_note: '圖片參考：' + truncateText(parsed.reference_text || '', 800) + (parsed.ranges ? '；依範圍估算：' + parsed.ranges : ''), confidence: parsed.ranges || parsed.type === 'nutrition_reference' ? 'low' : parsed.confidence || 'medium',
    uncertainty: (parsed.uncertainty_factors || []).join('；') };
  if (target) { row.corrected_calories = total.calories_kcal; row.evidence_json = stringifyJson(parsed); }
  else { row.ai_calories = total.calories_kcal; row.source_type = parsed.type; row.raw_json = stringifyJson(parsed); assignMealGroup(row, config); }
  reference.status = 'processing'; writeRecord('ImageReferences', reference, config);
  var changes = [recordChange('MealLogs', target, row)];
  commitRecordChanges(userId, changes, mode === 'update' ? '依圖片修正' : '記錄圖片總計', config);
  reference.status = 'used'; writeRecord('ImageReferences', reference, config);
  var state = focusMealChanges(getConversationState(userId, config), changes); delete state.nextEvidence; delete state.imageReferenceId; saveConversationState(userId, state, config);
  replyMessagesToLine(event.replyToken, [buildRecordedFoodMessage(changes[0].after, calculateDailySummary(userId, row.date, config), target ? '已更新原食品' : '已記錄')], config);
}

function handleImageReferencePostback(event, action, id, config) {
  try { applyImageReference(event, id, action === 'imgnew' ? 'new' : action === 'imgupdate' ? 'update' : 'reference', config); }
  catch (error) { replyConversation(event, safePublicError(error), config); }
}
