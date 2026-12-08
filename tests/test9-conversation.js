// Test 9: the 2026-11-21 time-move conversation. Loaded by tests/harness.js.
test(9, 'conversation: no lock after photos, named multi-food edits, edit target beats a namesake, same time = same meal', () => {
  const U = 'U';
  const mk = () => {
    const cx = makeContext(); cx.ensureSheets(config); cx.__props.SCHEMA_VERSION = cx.SCHEMA_VERSION;
    const out = { cx, texts: [], aiCalls: [], ai: null };
    cx.replyMessagesToLine = (t, m) => out.texts.push(...plain(m).map(x => x.text || x.altText || ''));
    cx.callJsonTask = (task, prompt) => { out.aiCalls.push(prompt); if (!out.ai) throw new Error('AI must not be called here'); return JSON.parse(JSON.stringify(typeof out.ai === 'function' ? out.ai(prompt) : out.ai)); };
    const today = cx.todayDate(config), cal = cx.calendarDate(config);
    out.yesterday22 = cx.addDaysToDateString(cal, -1, config) + 'T22:00:00+08:00';
    out.yesterday19 = cx.addDaysToDateString(cal, -1, config) + 'T19:00:00+08:00';
    // older namesake six days ago
    cx.commitRecordChanges(U, [cx.recordChange('MealLogs', null, { id: 'duck-old', user_id: U, date: cx.addDaysToDateString(today, -6, config), timestamp: cx.nowIso(config), meal_group_id: 'g-old', meal_label: '用餐', meal_name: '鴨肉飯便當', ai_calories: 600, protein_g: 25, carbs_g: 78, fat_g: 20, status: 'active', source_type: 'meal_photo' })], 't', config);
    // four photos of one meal, recorded the way handleUnifiedImage does
    [['duck', '鴨肉飯便當', 580, 24, 75, 20], ['soup', '當歸鴨肉湯', 280, 22, 10, 16], ['wing', '炸雞翅', 220, 14, 12, 13], ['cheese', '起司條', 180, 8, 14, 11]].forEach(([id, name, kcal, p, cb, f]) => {
      const changes = [cx.recordChange('MealLogs', null, { id, user_id: U, date: today, timestamp: cx.nowIso(config), meal_group_id: 'g-today', meal_label: '用餐', meal_name: name, ai_calories: kcal, protein_g: p, carbs_g: cb, fat_g: f, status: 'active', source_type: 'meal_photo' })];
      cx.commitRecordChanges(U, changes, 't', config);
      const state = cx.getConversationState(U, config); cx.focusMealChanges(state, changes); cx.saveConversationState(U, state, config);
    });
    out.row = id => cx.ownedRecord('MealLogs', id, U, config);
    out.say = text => { out.texts.length = 0; cx.handleUpgradeText({ type: 'message', source: { type: 'user', userId: U }, replyToken: 'r', timestamp: Date.now(), message: { type: 'text', text } }, config); return out.texts.join('\n'); };
    out.edit = id => { out.texts.length = 0; cx.handleUpgradePostback({ type: 'postback', source: { type: 'user', userId: U }, replyToken: 'r', timestamp: Date.now(), postback: { data: 'v2|edit|' + id + '|' + out.row(id).version } }, config); return out.texts.join('\n'); };
    return out;
  };
  const op = (id, eaten_at) => ({ intent: 'correct_food', target_id: id, target_ids: [], date: null, eaten_at });

  // A. After 4 photos there is no edit lock; the named 4-food request moves all of them into ONE meal
  { const t = mk();
    assert(!t.cx.getConversationState(U, config).editFoodTarget, 'photos must not create an edit lock');
    t.ai = { intent: 'batch', confidence: 'high', reply: '', target_id: null, target_ids: [], date: null, operations: ['duck', 'soup', 'wing', 'cheese'].map(id => op(id, t.yesterday22)) };
    const reply = t.say('鴨肉飯便當\n當歸鴨肉湯\n炸雞翅\n起司條\n\n都改成昨天晚上10點');
    assert(/^已完成/.test(reply), reply);
    const rows = ['duck', 'soup', 'wing', 'cheese'].map(t.row);
    assert(rows.every(r => r.eaten_at === t.yesterday22));
    assert.strictEqual(new Set(rows.map(r => r.meal_group_id)).size, 1, 'one meal, not four');
    assert(!/kcal/.test(reply), 'time-only edit shows no unchanged kcal line: ' + reply);
    assert.strictEqual(t.row('duck-old').eaten_at, '', 'older namesake untouched'); }

  // B. 修正這筆 on 鴨肉飯便當, then "改昨天晚上10點": handled without AI
  { const t = mk();
    assert(/目前編輯：鴨肉飯便當/.test(t.edit('duck')));
    const reply = t.say('改昨天晚上10點');
    assert(/^已完成/.test(reply) && t.aiCalls.length === 0, reply);
    assert.strictEqual(t.row('duck').eaten_at, t.yesterday22);
    // C. next food, same time -> joins the same meal (one at a time)
    t.edit('soup'); t.say('改昨天晚上10點');
    assert.strictEqual(t.row('soup').meal_group_id, t.row('duck').meal_group_id, 'sequential moves to the same time share a meal');
    assert.strictEqual(t.row('wing').meal_group_id, 'g-today'); }

  // D. Lock on today's 鴨肉飯便當; AI picks the older namesake -> redirected to the locked one
  { const t = mk(); t.edit('duck');
    t.ai = op('duck-old', t.yesterday22); Object.assign(t.ai, { confidence: 'high', reply: '' });
    const reply = t.say('鴨肉飯便當改昨天晚上10點');
    assert(/^已完成/.test(reply), reply);
    assert.strictEqual(t.row('duck').eaten_at, t.yesterday22); assert.strictEqual(t.row('duck-old').eaten_at, '');
    assert(/"editing":\{"id":"duck"/.test(t.aiCalls[0]), 'AI is told which food is being edited'); }

  // E. Lock on 鴨肉飯便當; message names two other foods -> allowed, lock released
  { const t = mk(); t.edit('duck');
    t.ai = { intent: 'batch', confidence: 'high', reply: '', target_id: null, target_ids: [], date: null, operations: [op('wing', t.yesterday22), op('cheese', t.yesterday22)] };
    const reply = t.say('炸雞翅、起司條改昨天晚上10點');
    assert(/^已完成/.test(reply), reply);
    assert.strictEqual(t.row('wing').meal_group_id, t.row('cheese').meal_group_id);
    assert(!t.cx.getConversationState(U, config).editFoodTarget, 'editing other foods ends the lock'); }

  // F. Lock on 鴨肉飯便當; AI targets another food the message never names -> still refused
  { const t = mk(); t.edit('duck');
    t.ai = Object.assign(op('wing', t.yesterday22), { confidence: 'high', reply: '' });
    const reply = t.say('那個改昨天晚上10點');
    assert(/與目前編輯不同/.test(reply), reply); assert.strictEqual(t.row('wing').eaten_at, ''); }

  // G. No lock, latest food shares its meal with others: "改晚上7點" is left to the intent parser
  { const t = mk(); t.ai = { intent: 'clarify', confidence: 'medium', reply: '要改哪一項？', target_id: null, target_ids: [], date: null };
    t.say('改昨天晚上7點'); assert.strictEqual(t.aiCalls.length, 1, 'shortcut does not guess inside a multi-food meal'); }

  // H. A new photo after 修正這筆 ends the lock
  { const t = mk(); t.edit('duck');
    const changes = [t.cx.recordChange('MealLogs', null, { id: 'tea', user_id: U, date: t.cx.todayDate(config), timestamp: t.cx.nowIso(config), meal_group_id: 'g-x', meal_label: '用餐', meal_name: '奶茶', ai_calories: 200, protein_g: 3, carbs_g: 30, fat_g: 7, status: 'active' })];
    t.cx.commitRecordChanges(U, changes, 't', config);
    const st = t.cx.getConversationState(U, config); t.cx.focusMealChanges(st, changes);
    assert(!st.editFoodTarget); }


  // --- Codex review 2026-11-24 ---
  const addFood = (t, id, name, date, group, extra) => t.cx.commitRecordChanges(U, [t.cx.recordChange('MealLogs', null, Object.assign({ id, user_id: U, date, timestamp: t.cx.nowIso(config), meal_group_id: group, meal_label: '用餐', meal_name: name, ai_calories: 300, protein_g: 10, carbs_g: 40, fat_g: 10, status: 'active', source_type: 'meal_photo' }, extra || {}))], 't', config);

  // R1. 修正這筆 on A, then record favorite B: the old lock must not come back through rememberTurn; "C改130" edits B
  { const t = mk(); t.edit('duck');
    t.cx.appendRowObject('FavoriteMeals', { id: 'fav-b', user_id: U, name: '無糖豆漿', shop: '', portion: '1 份', items_json: JSON.stringify([{ name: '無糖豆漿', calories: 150, protein: 12, carbs: 8, fat: 7, confidence: 'medium' }]), status: 'active', version: 1, created_at: '2026-11-01', updated_at: '2026-11-01' }, config);
    const ticket = t.cx.newFavoriteTicket(U, 'record', { favorite_id: 'fav-b', version: 1, selection: [1] }, config);
    t.cx.recordFavoriteTicket({ source: { type: 'user', userId: U }, replyToken: 'r', timestamp: Date.now() }, ticket, config);
    assert(!t.cx.getConversationState(U, config).editFoodTarget, 'lock on A must not survive recording B');
    const duckBefore = plain(t.row('duck'));
    t.say('C改130');
    const soy = t.cx.readSheetRows('MealLogs', config).find(r => r.meal_name === '無糖豆漿');
    assert.strictEqual(Number(soy.carbs_g), 130, 'C改130 goes to the favorite just recorded');
    assert.strictEqual(Number(t.row('duck').carbs_g), Number(duckBefore.carbs_g), 'A untouched'); }

  // R2. Lock on duck; AI answers with target_ids:['duck-old'] -> redirected, the old namesake untouched
  { const t = mk(); t.edit('duck');
    t.ai = { intent: 'correct_food', confidence: 'high', reply: '', target_id: null, target_ids: ['duck-old'], date: null, eaten_at: t.yesterday22 };
    const reply = t.say('鴨肉飯便當改昨天晚上10點');
    assert(/^已完成/.test(reply), reply);
    assert.strictEqual(t.row('duck').eaten_at, t.yesterday22); assert.strictEqual(t.row('duck-old').eaten_at, ''); }

  // R3. "炸雞翅…" does not name an older food called 雞翅
  { const t = mk(); addFood(t, 'wing-short', '雞翅', t.cx.addDaysToDateString(t.cx.todayDate(config), -3, config), 'g-w'); t.edit('duck');
    t.ai = Object.assign(op('wing-short', t.yesterday22), { confidence: 'high', reply: '' });
    assert(/與目前編輯不同/.test(t.say('炸雞翅改昨天晚上10點')), 'substring of a longer known name must not pass');
    assert.strictEqual(t.row('wing-short').eaten_at, '');
    t.ai = Object.assign(op('wing', t.yesterday22), { confidence: 'high', reply: '' });
    assert(/^已完成/.test(t.say('炸雞翅改昨天晚上10點'))); assert.strictEqual(t.row('wing').eaten_at, t.yesterday22);
    // the short name on its own still counts
    t.edit('duck'); t.ai = Object.assign(op('wing-short', t.yesterday19), { confidence: 'high', reply: '' });
    assert(/^已完成/.test(t.say('雞翅改昨天晚上7點'))); }

  // R4. Two meals on the same day set to the same time -> one meal (batch, and one by one)
  { const t = mk(), y = t.cx.addDaysToDateString(t.cx.calendarDate(config), -1, config);
    addFood(t, 'm1', '牛肉麵', y, 'g-1'); addFood(t, 'm2', '燙青菜', y, 'g-2'); addFood(t, 'm3', '滷蛋', y, 'g-3');
    t.ai = { intent: 'batch', confidence: 'high', reply: '', target_id: null, target_ids: [], date: null, operations: [op('m1', t.yesterday22), op('m2', t.yesterday22)] };
    assert(/^已完成/.test(t.say('牛肉麵、燙青菜都是昨天晚上10點吃的')));
    assert.strictEqual(t.row('m1').meal_group_id, t.row('m2').meal_group_id, 'same day, same new time -> same meal (batch)');
    t.ai = Object.assign(op('m3', t.yesterday22), { confidence: 'high', reply: '' });
    assert(/^已完成/.test(t.say('滷蛋也是昨天晚上10點')));
    assert.strictEqual(t.row('m3').meal_group_id, t.row('m1').meal_group_id, 'same day, same time -> same meal (one by one)'); }

  // --- Codex review 2026-11-25 ---
  // R5. Editing an older food (outside the 14-day name list) whose name contains a recent food's name
  { const t = mk(), today = t.cx.todayDate(config);
    addFood(t, 'fried-old', '鹽酥雞排', t.cx.addDaysToDateString(today, -20, config), 'g-f'); addFood(t, 'cutlet', '雞排', t.cx.addDaysToDateString(today, -3, config), 'g-c');
    t.edit('fried-old'); t.ai = Object.assign(op('cutlet', t.yesterday22), { confidence: 'high', reply: '' });
    assert(/與目前編輯不同/.test(t.say('鹽酥雞排改昨天晚上10點')), 'the selected old food name must count as a longer name');
    assert.strictEqual(t.row('cutlet').eaten_at, ''); }

  // R6. Two meals that already share a time, set to that time again: one meal, not swapped
  { const t = mk(), y = t.cx.addDaysToDateString(t.cx.calendarDate(config), -1, config);
    addFood(t, 'a1', '水餃', y, 'g-a', { eaten_at: t.yesterday22 }); addFood(t, 'b1', '酸辣湯', y, 'g-b', { eaten_at: t.yesterday22 });
    t.ai = { intent: 'batch', confidence: 'high', reply: '', target_id: null, target_ids: [], date: null, operations: [op('a1', t.yesterday22), op('b1', t.yesterday22)] };
    assert(/^已完成/.test(t.say('水餃、酸辣湯都是昨天晚上10點')));
    assert.strictEqual(t.row('a1').meal_group_id, t.row('b1').meal_group_id, 'same time -> one meal: ' + t.row('a1').meal_group_id + ' / ' + t.row('b1').meal_group_id); }

});
