function verifyFavoriteUpgrade() {
  var config = getConfig();
  favoriteValidationMessages().forEach(function (message) {
    var response = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/validate/push', { method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + config.lineChannelAccessToken }, muteHttpExceptions: true, payload: stringifyJson({ messages: [message] }) });
    if (response.getResponseCode() !== 200) throw new Error('Favorite card validation: ' + response.getContentText());
  });
  var data = { today: todayDate(config), calendar_today: calendarDate(config), state: {}, foods: [], favorite_meals: [
    { id: 'synthetic-favorite', name: '阿明海南雞飯', shop: '阿明', portion: '1份', items: ['海南雞飯'] }
  ] };
  var result = understandConversation('幫我記錄阿明海南雞飯兩份', 'synthetic-user', config, data);
  if (result.intent !== 'favorite_record' || result.favorite_id !== 'synthetic-favorite' || Number(result.quantity) !== 2) throw new Error('Favorite intent verification failed');
  var question = understandConversation('晚餐想吃阿明海南雞飯，你覺得合適嗎？', 'synthetic-user', config, data);
  if (question.intent !== 'answer') throw new Error('Food question must not create a record');
  console.log('PASS: favorite cards accepted by LINE; live AI selected stored template and preserved question intent. No LINE messages or real meal records created.');
}

function activeFavorites(userId, config) {
  return readSheetRows('FavoriteMeals', config).filter(function (row) { return String(row.user_id) === String(userId) && isActiveStatus(row.status); })
    .sort(function (a, b) { return String(b.last_used_at || b.updated_at).localeCompare(String(a.last_used_at || a.updated_at)); });
}

function newFavoriteTicket(userId, kind, payload, config, tickets) {
  var ticket = { id: createUuid(), user_id: userId, kind: kind, payload_json: stringifyJson(payload), status: 'active', expires_at: new Date(Date.now() + 86400000).toISOString() };
  if (tickets) tickets.push(ticket); else appendRowObject('FavoriteTickets', ticket, config); return ticket;
}

function getFavoriteTicket(id, userId, config) {
  var ticket = ownedRecord('FavoriteTickets', id, userId, config);
  if (!ticket || !isFinite(new Date(ticket.expires_at).getTime()) || new Date(ticket.expires_at).getTime() <= Date.now()) throw new Error('這張操作卡已使用或過期，請重新開啟常用餐點；若剛剛已記錄，請勿重複新增。');
  return ticket;
}

function favoriteButton(label, action, id, value) {
  return { type: 'button', height: 'sm', style: 'secondary', action: quickPostback(label, action, id, value).action };
}

function favoriteCard(title, lines, buttons) {
  return { type: 'flex', altText: truncateText(title + '：' + lines.join('；'), 350), contents: {
    type: 'bubble', size: 'mega', header: { type: 'box', layout: 'vertical', backgroundColor: '#4C8C4A', paddingAll: '18px', contents: [flexText(title, '#FFFFFF', 'xl', 'bold', true)] },
    body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: lines.map(function (line) { return flexText(String(line), '#444444', 'sm', 'regular', true); }) },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons }
  } };
}

function favoriteSelection(favorite, quantity, omit) {
  quantity = Number(quantity);
  if (!isFinite(quantity) || quantity <= 0 || quantity > 20) throw new Error('份數請填大於0、最多20的數字。');
  var items = JSON.parse(favorite.items_json);
  if (!Array.isArray(omit) || omit.some(function (name) { return items.filter(function (item) { return item.name === name; }).length !== 1; })) throw new Error('請從套餐明細選擇要移除的項目；同名項目請用按鈕逐項選擇。');
  var selection = items.map(function (item) { return omit.indexOf(item.name) >= 0 ? 0 : quantity; });
  if (!selection.some(function (q) { return q > 0; })) throw new Error('至少保留一項食品。');
  return selection;
}

function favoriteTotals(items, selection) {
  var total = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  items.forEach(function (item, index) { Object.keys(total).forEach(function (key) { total[key] += Number(item[key]) * selection[index]; }); });
  return Math.round(total.calories) + ' kcal｜P ' + Math.round(total.protein) + ' g｜C ' + Math.round(total.carbs) + ' g｜F ' + Math.round(total.fat) + ' g';
}

function favoriteRecordCard(favorite, userId, config, tickets) {
  var items = JSON.parse(favorite.items_json), selection = favoriteSelection(favorite, 1, []);
  var ticket = newFavoriteTicket(userId, 'record', { favorite_id: favorite.id, version: favorite.version, selection: selection }, config, tickets);
  return favoriteCard(favorite.name, [favorite.shop || '未指定店家', '標準份量：' + favorite.portion, favoriteTotals(items, selection),
    '內容：' + items.map(function (item) { return item.name; }).join('、'),
    '沿用已保存數字；估算不會因重複使用而變精準。', '更新：' + String(favorite.updated_at).slice(0, 10)], [
    favoriteButton('記錄 1 份', 'favrecord', ticket.id), favoriteButton('調整後記錄', 'favadjust', ticket.id), favoriteButton('管理這個餐點', 'favmanage', favorite.id, favorite.version)
  ]);
}

// Returns the messages to reply with. Up to FAVORITE_CARD_COUNT favorites are
// shown as full record cards; more than that, every favorite is listed with its
// own 記錄 1 份 / 調整後記錄 / 管理 buttons, FAVORITE_LIST_SIZE per bubble.
var FAVORITE_CARD_COUNT = 5, FAVORITE_LIST_SIZE = 8;
// The whole reply is stored in one ProcessedEvents cell (Sheets: 50,000 chars),
// so the list stops below that and offers a "continue" button for the rest.
// Carousels are also capped by bytes because LINE's exact Flex size limit
// could not be confirmed.
var FAVORITE_REPLY_MAX_CHARS = 40000, FAVORITE_CAROUSEL_MAX_BYTES = 40000, FAVORITE_CAROUSEL_MAX_BUBBLES = 12, FAVORITE_MAX_MESSAGES = 5;

function favoriteListMessage(userId, config, start, search) {
  var rows = activeFavorites(userId, config), query = String(search || '').trim().slice(0, 60).toLowerCase(), tickets = [];
  if (query) rows = rows.filter(function (row) { return (row.name + ' ' + row.shop).toLowerCase().indexOf(query) >= 0; });
  start = Math.max(0, Math.floor(Number(start) || 0));
  if (start >= rows.length) start = 0;
  var messages;
  if (!rows.length) {
    messages = [{ type: 'text', text: query ? '找不到符合的常用餐點。可換個名稱或店家搜尋。' : '還沒有常用餐點。從餐點卡片按「設為常用」，或說「把上一筆設為常用」。' }];
  } else if (rows.length <= FAVORITE_CARD_COUNT) {
    messages = [{ type: 'flex', altText: '常用餐點：' + rows.map(function (row) { return row.name; }).join('、'),
      contents: { type: 'carousel', contents: rows.map(function (row) { return favoriteRecordCard(row, userId, config, tickets).contents; }) } }];
  } else messages = favoriteFullListMessages(rows, start, query, userId, config, tickets, createUuid().slice(0, 8));
  var items = [quickPostback('搜尋餐點', 'favsearch', '')];
  if (query || start) items.push(quickPostback('回到常用清單', 'favlist', '', 0));
  items.push(quickPostback('停用的餐點', 'favarchived', ''));
  messages[messages.length - 1].quickReply = { items: items };
  appendFavoriteTickets(tickets, config); return messages;
}

function favoriteFullListMessages(rows, start, query, userId, config, tickets, listToken) {
  var carousels = [], current = null, currentBytes = 0, totalChars = 1000; // 1000: message envelopes, quick reply, continue button
  var next = start;
  while (next < rows.length) {
    var bubble = favoriteListBubble(rows, next, start, query, listToken), json = stringifyJson(bubble), bytes = utf8Length(json);
    var newCarousel = !current || current.length >= FAVORITE_CAROUSEL_MAX_BUBBLES || currentBytes + bytes > FAVORITE_CAROUSEL_MAX_BYTES - 1000; // 1000: carousel wrapper and continue button
    if (totalChars + json.length > FAVORITE_REPLY_MAX_CHARS || (newCarousel && carousels.length >= FAVORITE_MAX_MESSAGES)) break;
    if (newCarousel) { current = []; currentBytes = 0; carousels.push(current); }
    current.push(bubble); currentBytes += bytes; totalChars += json.length;
    next += FAVORITE_LIST_SIZE;
  }
  if (next < rows.length) {
    var ticket = newFavoriteTicket(userId, 'page', { start: next, query: query }, config, tickets);
    current[current.length - 1].footer = { type: 'box', layout: 'vertical', contents: [favoriteButton('接著看第 ' + (next + 1) + ' 個起', 'favpage', ticket.id)] };
  }
  return carousels.map(function (contents, index) {
    return { type: 'flex', altText: '常用餐點清單（共 ' + rows.length + ' 個）' + (carousels.length > 1 ? ' ' + (index + 1) + '/' + carousels.length : ''),
      contents: { type: 'carousel', contents: contents } };
  });
}

// Compact JSON on purpose: every entry counts toward the 50,000-char reply cell.
// Buttons carry no ticket: favquick/favadjustq create one when tapped, so
// opening the list writes nothing. listToken makes each 記錄 1 份 single-use.
function favoriteListBubble(rows, from, listStart, query, listToken) {
  var entries = rows.slice(from, from + FAVORITE_LIST_SIZE);
  var button = function (label, displayText, data) {
    return { type: 'button', height: 'sm', style: 'secondary', action: { type: 'postback', label: label, displayText: displayText, data: data } };
  };
  var lines = entries.map(function (row) {
    var kcal = favoriteKcal(row), name = truncateText(row.name, 20), id = encodeURIComponent(row.id), version = Number(row.version || 0);
    return { type: 'box', layout: 'vertical', spacing: 'sm', paddingTop: '8px', paddingBottom: '8px', contents: [
      { type: 'box', layout: 'horizontal', contents: [
        { type: 'text', text: name + (row.shop ? '｜' + truncateText(row.shop, 10) : ''), size: 'sm', weight: 'bold', color: '#2E5E2C', flex: 1 },
        { type: 'text', text: kcal === null ? '-' : kcal + ' kcal', size: 'xs', color: '#888888', align: 'end', gravity: 'center', flex: 0 }] },
      { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
        button('記錄 1 份', '記錄 1 份：' + name, 'v2|favquick|' + listToken + '.' + id + '|' + version),
        button('調整後記錄', '調整後記錄：' + name, 'v2|favadjustq|' + id + '|' + version),
        button('管理', '管理：' + name, 'v2|favmanage|' + id + '|' + version)] }] };
  });
  var body = from === listStart && rows.length - listStart > FAVORITE_LIST_SIZE ? [flexText('左右滑看其他餐點', '#888888', 'xs', 'regular', true)] : [];
  return { type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#4C8C4A', paddingAll: '18px', contents: [
      flexText(query ? '搜尋：' + query : '常用餐點', '#FFFFFF', 'xl', 'bold', true),
      flexText('第 ' + (from + 1) + '–' + (from + entries.length) + ' 個，共 ' + rows.length + ' 個', '#E3F0E2', 'xs', 'regular', true)] },
    body: { type: 'box', layout: 'vertical', contents: body.concat(lines) } };
}

function favoriteKcal(favorite) {
  try { return Math.round(JSON.parse(favorite.items_json).reduce(function (sum, item) { return sum + toNumber(item.calories, 0); }, 0)); }
  catch (error) { return null; }
}

function utf8Length(text) {
  return encodeURIComponent(String(text)).replace(/%[0-9A-F]{2}/g, 'x').length;
}

function startFavoriteSave(food, wholeMeal, name, userId, config) {
  var foods = wholeMeal ? getActiveMealLogsByDate(userId, normalizeSheetDate(food.date, config), config).filter(function (row) { return mealGroupKey(row) === mealGroupKey(food); }) : [food];
  if (foods.length > 10) throw new Error('套餐最多保存10項食品，請分成較小的組合。');
  var items = foods.map(function (row) { return { name: row.meal_name, calories: getEffectiveMealCalories(row), protein: toNumber(row.protein_g, 0),
    carbs: toNumber(row.carbs_g, 0), fat: toNumber(row.fat_g, 0), confidence: row.confidence || 'low', uncertainty: row.uncertainty || '',
    source: { id: row.id, version: Number(row.version || 0), type: row.source_type || 'legacy', corrected: hasSheetValue(row.corrected_calories) } }; });
  var payload = { name: truncateText(name || (wholeMeal ? food.meal_name + '套餐' : food.meal_name), 60), shop: '', portion: wholeMeal ? '1 套' : '1 份', items: items,
    sources: foods.map(function (row) { return { id: row.id, version: Number(row.version || 0) }; }) };
  return favoriteSavePreview(newFavoriteTicket(userId, 'save', payload, config), config);
}

function favoriteSavePreview(ticket, config) {
  var data = JSON.parse(ticket.payload_json), duplicate = activeFavorites(ticket.user_id, config).filter(function (row) {
    return row.id !== data.edit_id && row.name.trim().toLowerCase() === data.name.trim().toLowerCase() && String(row.shop || '').trim().toLowerCase() === String(data.shop || '').trim().toLowerCase();
  })[0];
  var buttons = [favoriteButton('確認儲存', 'favcommit', ticket.id), favoriteButton('修改名稱／店家／份量', 'favrename', ticket.id)];
  if (duplicate && data.edit_id) {
    // Editing A into B's name+shop: saving always targets A, so "update the existing one" cannot work.
    return favoriteCard('已有同名餐點', [data.name, data.shop || '未指定店家', '這個名稱與店家已是另一個常用餐點，修改中的餐點不能改成相同名稱。'],
      [favoriteButton('改用其他名稱', 'favrename', ticket.id)]);
  }
  if (duplicate) {
    data.duplicate_id = duplicate.id; data.duplicate_version = duplicate.version; ticket.payload_json = stringifyJson(data); writeRecord('FavoriteTickets', ticket, config);
    buttons = [favoriteButton('更新原本的常用餐點', 'favreplace', ticket.id), favoriteButton('另存不同名稱', 'favrename', ticket.id)];
  }
  return favoriteCard(duplicate ? '已有同名餐點' : data.edit_id ? '更新常用設定（未儲存）' : '設為常用（未儲存）', [data.name, data.shop || '未指定店家',
    '標準份量：' + data.portion, favoriteTotals(data.items, data.items.map(function () { return 1; })),
    data.items.map(function (item) { return item.name; }).join('、'), '保留原估算來源。修改範本不影響歷史紀錄。'], buttons);
}

function commitFavoriteSave(ticket, replace, config) {
  var data = JSON.parse(ticket.payload_json), userId = ticket.user_id;
  if (ticket.kind !== 'save') throw new Error('操作類型不符。');
  (data.sources || []).forEach(function (source) { var row = ownedRecord('MealLogs', source.id, userId, config);
    if (!row || Number(row.version || 0) !== source.version) throw new Error('來源食物已變更，請重新設為常用。'); });
  var id = data.edit_id || (replace ? data.duplicate_id : ''), before = id ? ownedRecord('FavoriteMeals', id, userId, config) : null;
  if (id && (!before || Number(before.version) !== Number(data.edit_id ? data.edit_version : data.duplicate_version))) throw new Error('常用設定已變更，請重新開啟管理。');
  var duplicate = activeFavorites(userId, config).some(function (row) { return row.id !== id && row.name.trim().toLowerCase() === data.name.trim().toLowerCase() && String(row.shop || '').trim().toLowerCase() === String(data.shop || '').trim().toLowerCase(); });
  if (duplicate) throw new Error(data.edit_id ? '已有同名同店的常用餐點，請改用其他名稱。' : '已有同名餐點，請選擇更新原本或另存不同名稱。');
  var fields = { id: id || createUuid(), user_id: userId, name: data.name, shop: data.shop, portion: data.portion, items_json: stringifyJson(data.items),
    status: 'active', created_at: before ? before.created_at : nowIso(config), updated_at: nowIso(config) };
  ticket.status = 'processing'; writeRecord('FavoriteTickets', ticket, config);
  commitRecordChanges(userId, [recordChange('FavoriteMeals', before, fields)], '儲存常用餐點：' + data.name, config);
  ticket.status = 'used'; writeRecord('FavoriteTickets', ticket, config);
  return ownedRecord('FavoriteMeals', fields.id, userId, config);
}

function checkedFavorite(ticket, config) {
  if (ticket.kind !== 'record') throw new Error('操作類型不符。');
  var data = JSON.parse(ticket.payload_json), favorite = ownedRecord('FavoriteMeals', data.favorite_id, ticket.user_id, config);
  if (!favorite || Number(favorite.version) !== Number(data.version)) throw new Error('這份常用餐點已更新或停用，請重新開啟「常用餐點」查看最新內容。');
  return favorite;
}

function favoriteAdjustCard(ticket, config) {
  var favorite = checkedFavorite(ticket, config), data = JSON.parse(ticket.payload_json), items = JSON.parse(favorite.items_json);
  var buttons = [favoriteButton('確認記錄', 'favrecord', ticket.id), favoriteButton('修改份數／分項數字', 'favquantity', ticket.id)];
  buttons.splice(1, 0, { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [1, 2, 3].map(function (q) { return favoriteButton(q + ' 份', 'favqtyset', ticket.id, q); }) });
  items.forEach(function (item, i) { buttons.push(favoriteButton(truncateText((data.selection[i] ? '✓ ' : '＋ ') + item.name, 20), 'favtoggle', ticket.id, i)); });
  return favoriteCard('調整這次：' + favorite.name, [favoriteTotals(items, data.selection),
    items.map(function (item, i) { return item.name + ' × ' + data.selection[i]; }).join('\n'), '點項目切換保留／移除。只影響這次，不改常用設定。'], buttons);
}

function recordFavoriteTicket(event, ticket, config) {
  var performanceStarted = Date.now(), performanceMarks = {};
  var favorite = checkedFavorite(ticket, config), data = JSON.parse(ticket.payload_json), items = JSON.parse(favorite.items_json);
  if (!Array.isArray(data.selection) || data.selection.length !== items.length || data.selection.some(function (q) { return !isFinite(q) || q < 0 || q > 20; }) || !data.selection.some(function (q) { return q > 0; })) throw new Error('請至少保留一项食品，份數最多20。');
  var userId = ticket.user_id, state = getConversationState(userId, config), date = validRecordDate(data.date || (state.nextMeal && state.nextMeal.date) || eventDate(event.timestamp, config), config);
  var first = { user_id: userId, date: date, timestamp: eventTimestampIso(event.timestamp, config) }; assignMealGroup(first, config);
  var changes = [];
  items.forEach(function (item, i) {
    var q = Number(data.selection[i]); if (!q) return;
    var nutrition = validateNutritionValues({ calories_kcal: item.calories * q, protein_g: item.protein * q, carbs_g: item.carbs * q, fat_g: item.fat * q });
    changes.push(recordChange('MealLogs', null, { id: createUuid(), user_id: userId, date: date, timestamp: first.timestamp,
      meal_group_id: first.meal_group_id, meal_label: first.meal_label, meal_name: item.name + (q === 1 ? '' : ' × ' + q), ai_calories: nutrition.calories_kcal,
      protein_g: nutrition.protein_g, carbs_g: nutrition.carbs_g, fat_g: nutrition.fat_g, confidence: item.confidence, uncertainty: item.uncertainty,
      status: 'active', source_type: 'favorite', favorite_id: favorite.id, favorite_version: favorite.version,
      favorite_snapshot: stringifyJson({ name: favorite.name, shop: favorite.shop, portion: favorite.portion, item: item, multiplier: q }), user_note: '沿用常用餐點營養資料' }));
  });
  // Consume before mutations. An interrupted operation cannot be repeated by another click.
  performanceMarks.prepare_ms = Date.now() - performanceStarted;
  var commitStarted = Date.now();
  // Check and claim in one step under the write lock, so two executions that both
  // read the ticket as unused cannot both record it.
  withRecordWriteLock(function () {
    if (!ownedRecord('FavoriteTickets', ticket.id, userId, config)) throw new Error('這張操作卡已使用或過期，請重新開啟常用餐點；若剛剛已記錄，請勿重複新增。');
    ticket.status = 'processing'; writeRecord('FavoriteTickets', ticket, config);
  });
  commitRecordChanges(userId, changes, '記錄常用餐點：' + favorite.name, config);
  performanceMarks.commit_ms = Date.now() - commitStarted;
  data.record_ids = changes.map(function (change) { return change.after.id; });
  ticket.payload_json = stringifyJson(data); ticket.status = 'used'; writeRecord('FavoriteTickets', ticket, config);
  favorite.usage_count = Number(favorite.usage_count || 0) + 1; favorite.last_used_at = nowIso(config); writeRecord('FavoriteMeals', favorite, config);
  var summary = calculateDailySummary(userId, date, config);
  var message = favoriteCard('已記錄：' + favorite.name, [favoriteTotals(items, data.selection), date + ' · 已加入' + first.meal_label,
    '本日 ' + summary.mealCount + ' 餐，合計 ' + Math.round(summary.totalCalories) + ' kcal。', '使用常用餐點資料；可按「調整這次」或回覆「復原」。'], [
    favoriteButton('調整這次', 'favresult', ticket.id),
    { type: 'button', style: 'secondary', height: 'sm', action: { type: 'message', label: '復原', text: '復原' } },
    favoriteButton('再記一份', 'favagain', favorite.id, favorite.version)
  ]);
  replyMessagesToLine(event.replyToken, [message], config);
  rememberTurn(userId, '[常用餐點]', '已記錄 ' + favorite.name, config, focusMealChanges(getConversationState(userId, config), changes));
  console.log(JSON.stringify({ metric: 'favorite-record', stages: performanceMarks, total_ms: Date.now() - performanceStarted, event_age_ms: Date.now() - Number(event.timestamp), items: changes.length }));
}

function favoriteInput(userId, mode, id, config) {
  var state = getConversationState(userId, config); state.favoriteInput = { mode: mode, id: id, expiresAt: Date.now() + 10 * 60000 }; saveConversationState(userId, state, config);
}

function handleFavoriteText(event, config) {
  var text = String(event.message.text || '').trim(), userId = getEventUserId(event);
  if (matchesCompactCommand(text, ['常用', '常用餐點', '我的常用', '管理常用'])) {
    var reset = getConversationState(userId, config); if (reset.favoriteInput) { delete reset.favoriteInput; saveConversationState(userId, reset, config); }
    replyMessagesToLine(event.replyToken, favoriteListMessage(userId, config, 0), config); return true;
  }
  if (isRecordMealCommand(text)) {
    replyMessagesToLine(event.replyToken, [{ type: 'text', text: '可直接傳食物照片，或從常用餐點快速記錄。', quickReply: { items: [quickPostback('常用餐點', 'favlist', '', 0)] } }], config); return true;
  }
  if (isUndoCommand(text) || isDailySummaryCommand(text) || isWeeklyMemoryCommand(text) || isDailyMemoryCommand(text)) return false;
  var state = getConversationState(userId, config), input = state.favoriteInput;
  if (!input) return false;
  try {
    if (input.mode === 'search') {
      delete state.favoriteInput; saveConversationState(userId, state, config);
      replyMessagesToLine(event.replyToken, favoriteListMessage(userId, config, 0, text), config); return true;
    }
    var ticket = getFavoriteTicket(input.id, userId, config), data = JSON.parse(ticket.payload_json);
    if (input.mode === 'rename') {
      var fields = text.split(/[／/]/).map(function (s) { return s.trim(); });
      if (!fields[0] || fields.length > 3 || fields.some(function (s) { return s.length > 60; })) throw new Error('請輸入「名稱／店家／標準份量」，每欄最多60字。');
      data.name = fields[0]; if (fields.length > 1) data.shop = fields[1]; if (fields[2]) data.portion = fields[2];
    } else if (input.mode === 'quantity') {
      checkedFavorite(ticket, config);
      var values = text.split(/[,，\s]+/).map(Number);
      if (values.some(function (n) { return !isFinite(n) || n < 0 || n > 20; }) || (values.length !== 1 && values.length !== data.selection.length) || !values.some(function (n) { return n > 0; })) throw new Error('請輸入份數（例如2），或依明細順序輸入各項倍數（例如1,0,2），最多20。');
      data.selection = values.length === 1 ? data.selection.map(function (q) { return q ? values[0] : 0; }) : values;
    } else if (input.mode === 'nutrition') {
      var values = text.split(/[,，\s]+/).map(Number);
      if (values.length !== 5 || !Number.isInteger(values[0]) || values[0] < 1 || values[0] > data.items.length) throw new Error('請輸入「項目編號 熱量 蛋白質 碳水 脂肪」，例如1 500 30 50 20。');
      var totals = validateNutritionValues({ calories_kcal: values[1], protein_g: values[2], carbs_g: values[3], fat_g: values[4] });
      Object.assign(data.items[values[0] - 1], { calories: totals.calories_kcal, protein: totals.protein_g, carbs: totals.carbs_g, fat: totals.fat_g,
        source: { type: 'user_entered', previous: data.items[values[0] - 1].source }, confidence: 'medium' });
    }
    ticket.status = 'superseded'; writeRecord('FavoriteTickets', ticket, config);
    var next = newFavoriteTicket(userId, ticket.kind, data, config); delete state.favoriteInput; saveConversationState(userId, state, config);
    replyMessagesToLine(event.replyToken, [ticket.kind === 'save' ? favoriteSavePreview(next, config) : favoriteAdjustCard(next, config)], config);
  } catch (error) { replyConversation(event, safePublicError(error), config); }
  return true;
}

function handleFavoritePostback(event, action, id, value, config) {
  var userId = getEventUserId(event);
  try {
    var state = getConversationState(userId, config); if (state.favoriteInput) { delete state.favoriteInput; saveConversationState(userId, state, config); }
    if (action === 'favlist') { replyMessagesToLine(event.replyToken, favoriteListMessage(userId, config, value, id), config); return; }
    if (action === 'favpage') {
      var pageTicket = getFavoriteTicket(id, userId, config);
      if (pageTicket.kind !== 'page') throw new Error('無效分頁。');
      var pageData = JSON.parse(pageTicket.payload_json);
      // Older tickets stored { page } for 5-card pages; they now open the list from the top.
      replyMessagesToLine(event.replyToken, favoriteListMessage(userId, config, pageData.start || 0, pageData.query), config); return;
    }
    if (action === 'favquick' || action === 'favadjustq') { handleFavoriteListButton(event, action, id, value, userId, config); return; }
    if (action === 'favsearch') { favoriteInput(userId, 'search', '', config); replyConversation(event, '請輸入餐點名稱或店家關鍵字；可回覆「取消」。', config); return; }
    if (action === 'favarchived') {
      var rows = readSheetRows('FavoriteMeals', config).filter(function (row) { return String(row.user_id) === String(userId) && row.status === 'inactive'; }).slice(-13);
      replyMessagesToLine(event.replyToken, [{ type: 'text', text: rows.length ? '選擇要恢復的常用餐點：' : '沒有停用的常用餐點。', quickReply: rows.length ? { items: rows.map(function (row) { return quickPostback(truncateText(row.name, 18), 'favrestore', row.id, row.version); }) } : undefined }], config); return;
    }
    if (action === 'favresult') {
      var recorded = ownedRecord('FavoriteTickets', id, userId, config, true);
      if (!recorded || recorded.status !== 'used') throw new Error('找不到這次記錄，請查看今日清單。');
      var recordIds = JSON.parse(recorded.payload_json).record_ids || [];
      var foods = recordIds.map(function (recordId) { return ownedRecord('MealLogs', recordId, userId, config); }).filter(Boolean);
      if (!foods.length) throw new Error('這次記錄已刪除或復原。');
      replyMessagesToLine(event.replyToken, [buildFoodListMessage({ meals: groupMealRows(foods, config) })], config); return;
    }
    if (action === 'favsave' || action === 'favgroup' || action === 'favsingle') {
      var food = ownedRecord('MealLogs', id, userId, config);
      if (!food || Number(food.version || 0) !== Number(value)) throw new Error('食品已變更，請重新查看今日紀錄。');
      var sameMeal = getActiveMealLogsByDate(userId, normalizeSheetDate(food.date, config), config).filter(function (row) { return mealGroupKey(row) === mealGroupKey(food); });
      if (action === 'favsave' && sameMeal.length > 1) {
        replyMessagesToLine(event.replyToken, [favoriteCard('要保存哪些內容？', sameMeal.map(function (row) { return row.meal_name; }), [favoriteButton('只存這項', 'favsingle', id, value), favoriteButton('整餐存成套餐', 'favgroup', id, value)])], config); return;
      }
      replyMessagesToLine(event.replyToken, [startFavoriteSave(food, action === 'favgroup', '', userId, config)], config); return;
    }
    if (['favmanage', 'favedit', 'favcopy', 'favdisable', 'favrestore', 'favagain', 'favnutrition'].indexOf(action) >= 0) {
      var favorite = ownedRecord('FavoriteMeals', id, userId, config, action === 'favrestore');
      if (!favorite) throw new Error(action === 'favagain' || action === 'favmanage' ? '這個常用餐點已停用或刪除，請重新開啟常用清單。' : '設定已變更，請重新開啟常用清單。');
      // favagain/favmanage only open a card with the latest data; the actions on that card check the version.
      if (['favagain', 'favmanage'].indexOf(action) < 0 && Number(favorite.version) !== Number(value)) throw new Error('設定已變更，請重新開啟常用清單。');
      if (action === 'favagain') { replyMessagesToLine(event.replyToken, [favoriteRecordCard(favorite, userId, config)], config); return; }
      if (action === 'favmanage') {
        replyMessagesToLine(event.replyToken, [favoriteCard('管理：' + favorite.name, ['修改只影響未來記錄，已吃過的資料不會變。'], [
          favoriteButton('修改名稱／店家／份量', 'favedit', id, favorite.version), favoriteButton('修改標準營養', 'favnutrition', id, favorite.version),
          favoriteButton('另存新版本', 'favcopy', id, favorite.version), favoriteButton('停用', 'favdisable', id, favorite.version)])], config); return;
      }
      if (action === 'favdisable' || action === 'favrestore') {
        if (action === 'favrestore' && favorite.status !== 'inactive') throw new Error('這個餐點不是停用狀態。');
        if (action === 'favrestore' && activeFavorites(userId, config).some(function (row) { return row.name === favorite.name && String(row.shop || '') === String(favorite.shop || ''); })) throw new Error('已有同名同店的常用餐點，請先調整目前餐點名稱再恢復。');
        commitRecordChanges(userId, [recordChange('FavoriteMeals', favorite, { status: action === 'favdisable' ? 'inactive' : 'active', updated_at: nowIso(config) })], action === 'favdisable' ? '停用常用餐點' : '恢復常用餐點', config);
        replyConversation(event, '已' + (action === 'favdisable' ? '停用' : '恢復') + '「' + favorite.name + '」，歷史紀錄保留。', config); return;
      }
      var data = { name: favorite.name + (action === 'favcopy' ? '（新版本）' : ''), shop: favorite.shop, portion: favorite.portion, items: JSON.parse(favorite.items_json),
        edit_id: action === 'favcopy' ? '' : favorite.id, edit_version: favorite.version };
      var draft = newFavoriteTicket(userId, 'save', data, config);
      favoriteInput(userId, action === 'favnutrition' ? 'nutrition' : 'rename', draft.id, config);
      replyConversation(event, action === 'favnutrition' ? data.items.map(function (item, i) { return (i + 1) + '. ' + item.name; }).join('\n') + '\n請輸入「項目編號 熱量 蛋白質 碳水 脂肪」，例如1 500 30 50 20。先預覽，不立即儲存。' : '請輸入「名稱／店家／標準份量」。例如：海南雞飯／阿明／1份。只輸入名稱也可以。', config); return;
    }
    var ticket = getFavoriteTicket(id, userId, config);
    if (action === 'favcommit' || action === 'favreplace') {
      var saved = commitFavoriteSave(ticket, action === 'favreplace', config);
      replyMessagesToLine(event.replyToken, [favoriteRecordCard(saved, userId, config)], config); return;
    }
    if (action === 'favrecord') { recordFavoriteTicket(event, ticket, config); return; }
    if (action === 'favrename') { favoriteInput(userId, 'rename', id, config); replyConversation(event, '請輸入「名稱／店家／標準份量」，或只輸入名稱；可回覆「取消」。', config); return; }
    if (action === 'favquantity') { checkedFavorite(ticket, config); favoriteInput(userId, 'quantity', id, config); replyConversation(event, '請輸入整份倍數，例如2；或依卡片明細順序輸入各項倍數，例如1,0,2。飯減半只應調整獨立的白飯項目；整份餐點無法拆分時，請先記錄再修正營養數字。', config); return; }
    checkedFavorite(ticket, config);
    var data = JSON.parse(ticket.payload_json);
    if (action === 'favtoggle') { var index = Number(value); if (!Number.isInteger(index) || index < 0 || index >= data.selection.length) throw new Error('無效食品項目。'); data.selection[index] = data.selection[index] ? 0 : 1; }
    else if (action === 'favqtyset') { var q = Number(value); if ([1, 2, 3].indexOf(q) < 0) throw new Error('無效份數。'); data.selection = data.selection.map(function (old) { return old ? q : 0; }); }
    else if (action !== 'favadjust') throw new Error('未知操作。');
    ticket.status = 'superseded'; writeRecord('FavoriteTickets', ticket, config);
    replyMessagesToLine(event.replyToken, [favoriteAdjustCard(newFavoriteTicket(userId, 'record', data, config), config)], config);
  } catch (error) { replyConversation(event, safePublicError(error) + '\n輸入「常用餐點」重新選擇。', config); }
}

// 記錄 1 份 / 調整後記錄 tapped in the full list. The list showed version
// `value`; if the favorite changed since, show its latest card instead of
// recording numbers the user has not seen.
function handleFavoriteListButton(event, action, id, value, userId, config) {
  var dot = action === 'favquick' ? id.indexOf('.') : -1, favoriteId = dot >= 0 ? id.slice(dot + 1) : id;
  var favorite = ownedRecord('FavoriteMeals', favoriteId, userId, config);
  if (!favorite || (action === 'favquick' && dot < 1)) throw new Error('這個常用餐點已停用或刪除，請重新開啟常用清單。');
  // The ticket id comes from the list and favorite, so tapping the same button again finds it.
  // Its state is checked first: an earlier tap's outcome matters more than a later edit.
  var ticketId = action === 'favquick' ? 'quick:' + id.slice(0, dot) + ':' + favorite.id : '';
  var ticket = ticketId ? ownedRecord('FavoriteTickets', ticketId, userId, config, true) : null;
  // recordFavoriteTicket marks the ticket 'processing' before writing and 'used'
  // after; anything but 'used' means the outcome is unconfirmed, so never claim success.
  if (ticket && ticket.status === 'used') throw new Error('這個按鈕已記錄過「' + favorite.name + '」。要再記一份，請按記錄結果的「再記一份」，或重新開啟常用餐點。');
  if (ticket && !isActiveStatus(ticket.status)) throw new Error('「' + favorite.name + '」上次按記錄時沒有完成，無法確認是否已寫入。請先輸入「今日」查看；沒有的話，重新開啟常用餐點再記。');
  if (Number(favorite.version) !== Number(value)) {
    replyMessagesToLine(event.replyToken, [{ type: 'text', text: '「' + favorite.name + '」內容已更新，請看過最新數字再記錄。' }, favoriteRecordCard(favorite, userId, config)], config); return;
  }
  var payload = { favorite_id: favorite.id, version: favorite.version, selection: favoriteSelection(favorite, 1, []) };
  if (action === 'favadjustq') { replyMessagesToLine(event.replyToken, [favoriteAdjustCard(newFavoriteTicket(userId, 'record', payload, config), config)], config); return; }
  if (!ticket) {
    ticket = { id: ticketId, user_id: userId, kind: 'record', payload_json: stringifyJson(payload), status: 'active', expires_at: new Date(Date.now() + 86400000).toISOString() };
    appendRowObject('FavoriteTickets', ticket, config);
  }
  recordFavoriteTicket(event, ticket, config);
}

function appendFavoriteTickets(tickets, config) {
  if (!tickets.length) return;
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sheet = getSheetByName("FavoriteTickets", config), headers = SHEET_SCHEMAS.FavoriteTickets;
    var values = tickets.map(function (ticket) { return headers.map(function (key) { return ticket[key] === undefined || ticket[key] === null ? "" : ticket[key]; }); });
    sheet.getRange(sheet.getLastRow() + 1, 1, values.length, headers.length).setValues(values);
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
}
