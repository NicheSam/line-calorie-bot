// Test 10: fixed operations skip the queue while a photo is being read. Loaded by tests/harness.js.
test(10, 'fast lane: 今日/常用 answered while a photo holds the queue; fallback, reclaim, photo keeps newer state', () => {
  const U = 'U';
  const mk = () => {
    const cx = makeContext(); cx.ensureSheets(config); cx.__props.SCHEMA_VERSION = cx.SCHEMA_VERSION;
    const full = Object.assign({}, config, { lineChannelSecret: 's', lineChannelAccessToken: 't' }), key = cx.directWebhookKey(full);
    const sent = [];
    cx.UrlFetchApp.fetch = (url, opt) => { sent.push(JSON.parse(opt.payload).messages); return { getResponseCode: () => 200, getContentText: () => '' }; };
    const ev = (id, extra) => Object.assign({ webhookEventId: id, timestamp: Date.now(), source: { type: 'user', userId: U }, replyToken: 'r-' + id }, extra);
    const text = (id, t) => ev(id, { type: 'message', message: { type: 'text', id: 'm' + id, text: t } });
    const image = id => ev(id, { type: 'message', message: { type: 'image', id: 'm' + id } });
    const post = (id, data) => ev(id, { type: 'postback', postback: { data } });
    const hook = (...events) => cx.processDirectWebhook({ parameter: { key }, postData: { contents: JSON.stringify({ events }) } }, full);
    const inbox = id => cx.readSheetRows('WebhookInbox', config).find(r => r.id === id);
    // another execution is reading a photo: it holds the lease, its row is still pending
    const busy = () => { cx.__props.INBOX_LEASE = JSON.stringify({ token: 'photo-run', until: Date.now() + 60000 });
      cx.appendRowObject('WebhookInbox', { id: 'photo1', user_id: U, timestamp: cx.nowIso(config), event_json: JSON.stringify(image('photo1')), status: 'pending', attempts: 1 }, config); };
    return { cx, full, sent, text, image, post, hook, inbox, busy };
  };

  // A. 今日 while a photo is in progress: answered now, with a note that the photo is not counted yet
  { const t = mk(); t.busy();
    t.hook(t.text('today1', '今日'));
    assert.strictEqual(t.inbox('today1').status, 'done');
    assert.strictEqual(t.inbox('photo1').status, 'pending', 'the photo is left to its own run');
    const msgs = t.sent[0]; assert(msgs && msgs.length >= 2, JSON.stringify(msgs));
    assert.strictEqual(msgs[msgs.length - 1].text, '還有 1 張照片辨識中，今日累計尚未包含，完成後會另外回覆。');
    assert(t.cx.__logs.some(l => /"lane":"fast"/.test(l))); }

  // B. 常用 and a favorites button: answered now, no note; a photo or free text in the same state waits
  { const t = mk(); t.busy();
    t.hook(t.text('fav1', '常用'), t.post('fav2', 'v2|favlist||0'), t.image('photo2'), t.text('ai1', '晚餐吃了牛肉麵'));
    assert.strictEqual(t.inbox('fav1').status, 'done'); assert.strictEqual(t.inbox('fav2').status, 'done');
    assert.strictEqual(t.inbox('photo2').status, 'pending'); assert.strictEqual(t.inbox('ai1').status, 'pending');
    assert(t.sent.every(m => !m.some(x => /辨識中/.test(x.text || '')))); }

  // C. order-dependent actions stay in the queue
  { const t = mk();
    ['v2|edit|x|1', 'v2|imgnew|x|', 'v2|split|x|1'].forEach(d => assert.strictEqual(t.cx.fastLaneKind(t.post('p', d)), '', d));
    ['復原', 'C改130', '改昨天晚上10點', '2'].forEach(s => assert.strictEqual(t.cx.fastLaneKind(t.text('p', s)), '', s));
    assert.strictEqual(t.cx.fastLaneKind(t.post('p', 'v2|favrecord|x|')), 'totals'); assert.strictEqual(t.cx.fastLaneKind(t.post('p', 'v2|delete|x|1')), 'plain'); }

  // D. event lock still busy after the wait: falls back to the queue instead of running alongside it
  { const t = mk(); t.busy(); t.cx.FAST_LANE_LOCK_WAIT_MS = 50;
    t.cx.__props.EVENT_LOCK = JSON.stringify({ token: 'queued-photo', until: Date.now() + 60000 });
    t.hook(t.text('today2', '今日'));
    assert.strictEqual(t.inbox('today2').status, 'pending'); assert.strictEqual(t.sent.length, 0);
    t.cx.__props.EVENT_LOCK = '{}'; t.cx.__props.INBOX_LEASE = '{}';
    t.cx.processDurableEvent = e => ({ id: e.webhookEventId, delivered: true });
    t.cx.drainWebhookInbox(config); assert.strictEqual(t.inbox('today2').status, 'done'); }

  // E. a claimed row whose execution died is picked up by the queue only after 6 min
  { const t = mk(); const seen = [];
    t.cx.processDurableEvent = e => { seen.push(e.webhookEventId); return { id: e.webhookEventId, delivered: true }; };
    const claim = (id, ageMin) => t.cx.appendRowObject('WebhookInbox', { id, user_id: U, timestamp: new Date(Date.now() - ageMin * 60000), event_json: JSON.stringify(t.text(id, '今日')), status: 'claimed', attempts: 0 }, config);
    claim('dead', 7); claim('running', 1);
    t.cx.drainWebhookInbox(config);
    assert.deepStrictEqual(seen, ['dead']); assert.strictEqual(t.inbox('running').status, 'claimed'); }

  // F. a photo finishing after a fast operation keeps that operation's state (here: waiting for a quantity)
  { const t = mk(), cx = t.cx;
    cx.getLineMessageContent = () => ({});
    cx.saveFoodPhotoToDrive = () => ({ fileId: 'f', driveUrl: 'u' });
    cx.readUnifiedImage = () => {
      const s = cx.getConversationState(U, config); s.favoriteInput = { mode: 'quantity', id: 'ticket', expiresAt: Date.now() + 600000 }; cx.saveConversationState(U, s, config);
      return { type: 'meal_photo', name: '雞腿便當', total: { calories_kcal: 700, protein_g: 35, carbs_g: 80, fat_g: 25 }, confidence: 'medium', usage: 'new', estimated_fields: [] };
    };
    t.hook(t.image('photo3'));
    assert.strictEqual(t.inbox('photo3').status, 'done', JSON.stringify(plain(t.inbox('photo3'))));
    const state = cx.getConversationState(U, config);
    assert(state.favoriteInput && state.favoriteInput.mode === 'quantity', 'favoriteInput set during the photo must survive');
    assert(state.focusFoodId, 'the photo still becomes the focus'); }
  // Another execution inside this VM: its own ACTIVE_EVENT and lock token, like a separate Apps Script run.
  const other = (cx, fn) => { const saved = [cx.ACTIVE_EVENT, cx.EVENT_LOCK_TOKEN]; cx.ACTIVE_EVENT = null; cx.EVENT_LOCK_TOKEN = null;
    try { return fn(); } finally { cx.ACTIVE_EVENT = saved[0]; cx.EVENT_LOCK_TOKEN = saved[1]; } };

  // G. Codex 11/25 #1: a fast operation runs during the Gemini wait; one arriving after it
  //    (photo already re-reading/saving state) waits, so the photo cannot overwrite it
  { const t = mk(), cx = t.cx; cx.FAST_LANE_LOCK_WAIT_MS = 50; const order = [];
    cx.getLineMessageContent = () => ({}); cx.saveFoodPhotoToDrive = () => ({ fileId: 'f', driveUrl: 'u' });
    cx.readUnifiedImage = () => cx.withoutEventLock(() => {
      other(cx, () => t.hook(t.post('srch1', 'v2|favsearch||')));
      order.push('during-gemini:' + t.inbox('srch1').status);
      return { type: 'meal_photo', name: '雞腿便當', total: { calories_kcal: 700, protein_g: 35, carbs_g: 80, fat_g: 25 }, confidence: 'medium', usage: 'new', estimated_fields: [] };
    });
    const realCard = cx.buildRecordedFoodMessage; let once = false;
    cx.buildRecordedFoodMessage = (...a) => {
      if (!once && cx.ACTIVE_EVENT && cx.ACTIVE_EVENT.id === 'photo4') { once = true;
        // between the photo's state re-read and its save
        cx.saveConversationState(U, Object.assign(cx.getConversationState(U, config), { favoriteInput: null }), config);
        other(cx, () => t.hook(t.post('srch2', 'v2|favsearch||'))); order.push('after-gemini:' + t.inbox('srch2').status); }
      return realCard(...a);
    };
    t.hook(t.image('photo4'));
    assert.deepStrictEqual(order, ['during-gemini:done', 'after-gemini:pending']);
    ['photo4', 'srch1', 'srch2'].forEach(id => assert.strictEqual(t.inbox(id).status, 'done', id));
    const state = cx.getConversationState(U, config);
    assert(state.favoriteInput && state.favoriteInput.mode === 'search', 'the later operation is not overwritten by the photo');
    assert(state.focusFoodId, 'the photo is still the focus'); }

  // H. Codex 11/25 #2: the same 記錄 1 份 ticket from the queue and the fast lane records once
  { const t = mk(), cx = t.cx; cx.FAST_LANE_LOCK_WAIT_MS = 50;
    cx.appendRowObject('FavoriteMeals', { id: 'fav-s', user_id: U, name: '無糖豆漿', shop: '', portion: '1 份', items_json: JSON.stringify([{ name: '無糖豆漿', calories: 150, protein: 12, carbs: 8, fat: 7, confidence: 'medium' }]), status: 'active', version: 1, created_at: '2026-11-01', updated_at: '2026-11-01' }, config);
    const ticket = cx.newFavoriteTicket(U, 'record', { favorite_id: 'fav-s', version: 1, selection: [1] }, config), data = 'v2|favrecord|' + ticket.id + '|';
    cx.appendRowObject('WebhookInbox', { id: 'rec1', user_id: U, timestamp: cx.nowIso(config), event_json: JSON.stringify(t.post('rec1', data)), status: 'pending', attempts: 0 }, config);
    const realGroup = cx.assignMealGroup; let once = false;
    cx.assignMealGroup = (...a) => { if (!once && cx.ACTIVE_EVENT && cx.ACTIVE_EVENT.id === 'rec1') { once = true; other(cx, () => t.hook(t.post('rec2', data))); } return realGroup(...a); };
    cx.drainWebhookInbox(config);
    const soy = cx.readSheetRows('MealLogs', config).filter(r => r.meal_name === '無糖豆漿' && r.status === 'active');
    assert.strictEqual(soy.length, 1, 'recorded ' + soy.length + ' times');
    assert.strictEqual(t.inbox('rec2').status, 'done');
    // and the claim itself is atomic: a stale copy of the ticket cannot be recorded again
    assert.throws(() => cx.recordFavoriteTicket(t.post('rec3', data), ticket, config), /已使用或過期/); }

  // I. the note leaves out a waiting photo whose food is already written (reply not sent yet)
  { const t = mk(); t.busy();
    t.cx.appendRowObject('UndoActions', { id: 'j1', timestamp: t.cx.nowIso(config), user_id: U, action_type: 'record_change', payload_json: '{}', status: 'committed', event_id: 'photo1' }, config);
    t.hook(t.text('today3', '今日'));
    assert(t.sent[0].every(m => !/辨識中/.test(m.text || '')), JSON.stringify(t.sent[0].map(m => m.text))); }
  // J. after Gemini the lock cannot be taken back: the event stops (queue retries), no unlocked second attempt
  { const t = mk(), cx = t.cx; let calls = 0; cx.EVENT_LOCK_REACQUIRE_MS = 50;
    cx.UrlFetchApp.fetch = () => { calls++; cx.__props.EVENT_LOCK = JSON.stringify({ token: 'fast', until: Date.now() + 60000 }); return { getResponseCode: () => 503, getContentText: () => '' }; };
    assert(cx.acquireEventLock(10));
    assert.throws(() => cx.callMeteredGemini({ prompt: 'hi', taskType: 'conversation' }, config), /系統忙碌/);
    assert.strictEqual(calls, 1); assert.strictEqual(cx.EVENT_LOCK_TOKEN, null); }
  // K. Codex 11/25-2 #1: lock not regained after Gemini -> nothing written, no reply, event kept for retry
  const steal = cx => { cx.__props.EVENT_LOCK = JSON.stringify({ token: 'someone-else', until: Date.now() + 60000 }); };
  { const t = mk(), cx = t.cx; cx.EVENT_LOCK_REACQUIRE_MS = 50; let geminiCalls = 0;
    cx.getLineMessageContent = () => ({}); cx.saveFoodPhotoToDrive = () => ({ fileId: 'f', driveUrl: 'u' });
    cx.readUnifiedImage = () => cx.withoutEventLock(() => { geminiCalls++; if (geminiCalls === 1) steal(cx);
      return { type: 'meal_photo', name: '雞腿便當', total: { calories_kcal: 700, protein_g: 35, carbs_g: 80, fat_g: 25 }, confidence: 'medium', usage: 'new', estimated_fields: [] }; });
    t.hook(t.image('photo5'));
    const pe = () => cx.readSheetRows('ProcessedEvents', config).find(r => r.id === 'photo5');
    assert.strictEqual(pe().status, 'retryable'); assert.strictEqual(t.inbox('photo5').status, 'pending'); assert(t.inbox('photo5').event_json, 'event kept');
    assert.strictEqual(cx.readSheetRows('MealLogs', config).length, 0, 'no record written without the lock');
    assert.strictEqual(t.sent.length, 0, 'no reply');
    assert(cx.__logs.some(l => /event-lock-lost/.test(l)));
    // lock free again: the queue finishes it, using the saved photo result (no second Gemini call)
    cx.__props.EVENT_LOCK = '{}'; cx.drainWebhookInbox(config);
    assert.strictEqual(t.inbox('photo5').status, 'done'); assert.strictEqual(cx.readSheetRows('MealLogs', config).length, 1); assert.strictEqual(geminiCalls, 1); }

  // L. same, on a text path whose catch tries to reply and save state: still nothing written
  { const t = mk(), cx = t.cx; cx.EVENT_LOCK_REACQUIRE_MS = 50;
    cx.commitRecordChanges(U, [cx.recordChange('MealLogs', null, { id: 'noodle', user_id: U, date: cx.todayDate(config), timestamp: cx.nowIso(config), meal_group_id: 'g', meal_label: '用餐', meal_name: '牛肉麵', ai_calories: 600, protein_g: 30, carbs_g: 70, fat_g: 20, status: 'active', source_type: 'meal_photo' })], 't', config);
    let once = true;
    cx.callJsonTask = () => cx.withoutEventLock(() => { if (once) { once = false; steal(cx); }
      return { intent: 'correct_food', confidence: 'high', reply: '', target_id: 'noodle', target_ids: [], date: null, calories: 500 }; });
    const stateBefore = JSON.stringify(plain(cx.readSheetRows('ConversationState', config)));
    t.hook(t.text('txt1', '牛肉麵改500卡'));
    assert.strictEqual(Number(cx.ownedRecord('MealLogs', 'noodle', U, config).ai_calories), 600);
    assert.strictEqual(cx.ownedRecord('MealLogs', 'noodle', U, config).corrected_calories, '');
    assert.strictEqual(JSON.stringify(plain(cx.readSheetRows('ConversationState', config))), stateBefore, 'state untouched');
    assert.strictEqual(cx.readSheetRows('ProcessedEvents', config).find(r => r.id === 'txt1').status, 'retryable');
    assert.strictEqual(t.sent.length, 0);
    cx.__props.EVENT_LOCK = '{}'; cx.drainWebhookInbox(config);
    assert.strictEqual(Number(cx.ownedRecord('MealLogs', 'noodle', U, config).corrected_calories), 500); assert.strictEqual(t.inbox('txt1').status, 'done'); }

  // M. Codex 11/25-2 #2: the holder renews before expiry, and stops once the lock is someone else's
  { const t = mk(), cx = t.cx;
    assert(cx.acquireEventLock(10));
    cx.EVENT_LOCK_UNTIL = Date.now() + 30000; // under a minute left
    cx.readSheetRows('MealLogs', config);
    assert(JSON.parse(cx.__props.EVENT_LOCK).until > Date.now() + 2 * 60000, 'renewed'); assert.strictEqual(cx.EVENT_LOCK_LOST, false);
    cx.EVENT_LOCK_UNTIL = Date.now() - 1; steal(cx); // ran out and was taken over
    assert.throws(() => cx.readSheetRows('MealLogs', config), /系統忙碌/); assert.strictEqual(cx.EVENT_LOCK_LOST, true);
    cx.readSheetRows('ProcessedEvents', config); // own bookkeeping still allowed
    cx.releaseEventLock(); assert.strictEqual(JSON.parse(cx.__props.EVENT_LOCK).token, 'someone-else', 'the new owner keeps it'); }
});
