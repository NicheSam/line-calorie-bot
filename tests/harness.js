// Local regression tests for the Apps Script source. NOT part of the Apps Script project.
// Minimal mocks of Sheets / Properties / Lock / Utilities run the real .gs files in a VM.
// Usage: node tests/harness.js <folder with .gs files>
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert'), crypto = require('crypto');
const SRC = process.argv[2] || path.join(__dirname, '..');
const CELL_LIMIT = 50000; // Google Sheets: characters per cell

function makeContext() {
  const sheets = {}, props = {};
  const checkCell = x => { if (typeof x === 'string' && x.length > CELL_LIMIT) throw new Error('Your input contains more than the maximum of 50000 characters in a single cell.'); };
  class Range {
    constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
    getValues() {
      const out = [];
      for (let i = 0; i < this.nr; i++) { const row = this.sheet.rows[this.r - 1 + i] || []; const o = []; for (let j = 0; j < this.nc; j++) o.push(row[this.c - 1 + j] === undefined ? '' : row[this.c - 1 + j]); out.push(o); }
      return out;
    }
    setValue(x) { this.setValues([[x]]); }
    setValues(v) { v.forEach(r => r.forEach(checkCell)); v.forEach((vals, i) => { const idx = this.r - 1 + i; this.sheet.rows[idx] = this.sheet.rows[idx] || []; vals.forEach((x, j) => { this.sheet.rows[idx][this.c - 1 + j] = x; }); }); }
  }
  class Sheet {
    constructor(name) { this.name = name; this.rows = []; }
    getLastRow() { return this.rows.length; }
    getMaxColumns() { return 40; }
    insertColumnsAfter() {}
    getDataRange() { return new Range(this, 1, 1, this.rows.length, Math.max(1, ...this.rows.map(r => r.length))); }
    getRange(r, c, nr, nc) { if (nr <= 0) throw new Error('bad range rows ' + nr); return new Range(this, r, c, nr || 1, nc || 1); }
    appendRow(v) { v.forEach(checkCell); this.rows.push(v.slice()); }
    deleteRows(start, n) { if (start < 2) throw new Error('delete header'); if (n >= this.rows.length - 1) throw new Error('cannot delete all non-frozen rows'); this.rows.splice(start - 1, n); }
  }
  const ss = { getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet(n)) };
  const pad = n => String(n).padStart(2, '0');
  const tp = d => { const x = new Date(d.getTime() + 8 * 3600e3); return { y: x.getUTCFullYear(), M: pad(x.getUTCMonth() + 1), d: pad(x.getUTCDate()), H: x.getUTCHours(), m: pad(x.getUTCMinutes()), s: pad(x.getUTCSeconds()) }; };
  let lockHeld = false, userHeld = false;
  const lock = () => ({ tryLock() { if (lockHeld) return false; lockHeld = true; return true; }, waitLock() { if (lockHeld) throw new Error('lock timeout'); lockHeld = true; }, releaseLock() { lockHeld = false; } });
  const ctx = {
    console: { log: (...a) => ctx.__logs.push(a.join(' ')) }, __logs: [],
    SpreadsheetApp: { openById: () => ss, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    LockService: { getScriptLock: lock, getUserLock: () => ({ tryLock() { if (userHeld) return false; userHeld = true; return true; }, releaseLock() { userHeld = false; } }) },
    Utilities: {
      formatDate(d, tz, f) { const t = tp(d); if (f === 'yyyy-MM-dd') return `${t.y}-${t.M}-${t.d}`; if (f === 'H') return String(t.H); if (f === 'yyyy') return String(t.y); if (f === 'MM') return t.M;
        if (f === "yyyy-MM-dd'T'HH:mm:ssXXX") return `${t.y}-${t.M}-${t.d}T${pad(t.H)}:${t.m}:${t.s}+08:00`; throw new Error('fmt ' + f); },
      getUuid: () => crypto.randomUUID(), sleep() {}, base64Encode: s => Buffer.from(String(s)).toString('base64'), computeHmacSha256Signature: (a, b) => a + b,
    },
    UrlFetchApp: { fetch: () => { throw new Error('no network'); } },
    ContentService: {}, ScriptApp: { getProjectTriggers: () => [] },
    __sheets: sheets, __props: props,
  };
  vm.createContext(ctx);
  for (const f of fs.readdirSync(SRC).filter(f => f.endsWith('.gs'))) vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f });
  return ctx;
}

const config = { sheetId: 'x', timezone: 'Asia/Taipei', contextMinutes: 120, mealWindowMinutes: 90, monthlyAiBudgetUsd: 5, modelPrices: { m: { input: 0.25, output: 1.5 } }, chatModel: 'm', visionModel: 'm', geminiModel: 'm', allowedUserIds: [] };
const plain = x => JSON.parse(JSON.stringify(x)); // values created inside the VM have another realm's prototypes
let passed = 0; const ok = name => { passed++; console.log('PASS', name); };
const only = process.env.ONLY ? process.env.ONLY.split(',').map(Number) : null;
const test = (n, name, fn) => { if (only && only.indexOf(n) < 0) return; fn(); ok(n + '. ' + name); };

test(1, 'queue: events arriving during processing are handled in the same run; a failed event is tried once', () => {
  const c = makeContext(); c.ensureSheets(config);
  const add = id => c.appendRowObject('WebhookInbox', { id, user_id: 'U', timestamp: c.nowIso(config), event_json: JSON.stringify({ id }), status: 'pending', attempts: 0 }, config);
  add('e1'); add('bad');
  const seen = [];
  c.processDurableEvent = ev => { seen.push(ev.id); if (ev.id === 'e1') add('e2'); if (ev.id === 'bad') throw new Error('boom'); return { id: ev.id, delivered: true }; };
  const r = c.drainWebhookInbox(config);
  assert.deepStrictEqual(seen, ['e1', 'bad', 'e2']);
  const rows = c.readSheetRows('WebhookInbox', config);
  assert.strictEqual(rows.find(x => x.id === 'bad').status, 'pending'); assert.strictEqual(rows.find(x => x.id === 'bad').attempts, 1);
  assert.strictEqual(rows.find(x => x.id === 'e2').status, 'done');
  assert.strictEqual(JSON.parse(c.__props.INBOX_LEASE).token, undefined); assert.strictEqual(r.ok, false);
  c.__props.INBOX_LEASE = JSON.stringify({ token: 'other', until: Date.now() + 60000 });
  seen.length = 0; add('e3');
  assert.strictEqual(c.drainWebhookInbox(config).queued, true); assert.deepStrictEqual(seen, []);
});

test(2, 'lease is released even when the script lock is busy', () => {
  const c = makeContext(); c.ensureSheets(config);
  const token = c.acquireInboxLease(); c.LockService.getScriptLock().tryLock();
  c.releaseInboxLease(token); assert.strictEqual(c.__props.INBOX_LEASE, '{}');
});

test(3, 'monthly AI spend matches a full scan, uses the cached start row, self-corrects', () => {
  const c = makeContext(); c.ensureSheets(config); const sheet = c.__sheets.ApiUsage;
  const add = (ts, est, res) => c.appendApiUsage({ attempt_id: 'a' + sheet.rows.length, timestamp: ts, estimated_cost_usd: est, reserved_cost_usd: res }, config);
  for (let i = 0; i < 50; i++) add('2026-10-' + String(1 + (i % 28)).padStart(2, '0') + 'T10:00:00+08:00', 0.01, 0);
  add('2026-10-31T23:30:00+08:00', 0.02, 0);
  for (let i = 0; i < 10; i++) add(new Date(Date.UTC(2026, 10, 2 + i, 3)), 0.03, i === 0 ? 0.05 : 0);
  const naive = c.readSheetRows('ApiUsage', config).filter(r => c.normalizeSheetDate(r.timestamp, config).slice(0, 7) === '2026-11')
    .reduce((s, r) => s + Math.max(c.toNumber(r.estimated_cost_usd, 0), c.toNumber(r.reserved_cost_usd, 0)), 0);
  assert(Math.abs(c.monthlyAiSpend('2026-11', config) - naive) < 1e-9);
  assert.deepStrictEqual(JSON.parse(c.__props.API_USAGE_MONTH_START), { month: '2026-11', row: 53 });
  const orig = sheet.getRange.bind(sheet); let startRead; sheet.getRange = (r, ...rest) => { startRead = r; return orig(r, ...rest); };
  assert(Math.abs(c.monthlyAiSpend('2026-11', config) - naive) < 1e-9); assert.strictEqual(startRead, 52);
  sheet.rows.splice(1, 5);
  assert(Math.abs(c.monthlyAiSpend('2026-11', config) - naive) < 1e-9); assert.strictEqual(JSON.parse(c.__props.API_USAGE_MONTH_START).row, 48);
  assert.strictEqual(c.monthlyAiSpend('2026-12', config), 0);
});

test(4, 'AI call updates its own usage row; budget still enforced', () => {
  const c = makeContext(); c.ensureSheets(config);
  c.UrlFetchApp.fetch = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200 }, candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }) });
  c.appendApiUsage({ attempt_id: 'old', timestamp: '2026-11-01T10:00:00+08:00', estimated_cost_usd: 0.5 }, config);
  c.callMeteredGemini({ prompt: 'hi', taskType: 'conversation' }, config);
  const r = c.readSheetRows('ApiUsage', config)[1];
  assert.strictEqual(r.success, 'TRUE'); assert.strictEqual(r.input_tokens, 1000); assert.strictEqual(r.reserved_cost_usd, 0);
  c.appendApiUsage({ attempt_id: 'big', timestamp: c.nowIso(config), estimated_cost_usd: 5 }, config);
  assert.throws(() => c.callMeteredGemini({ prompt: 'hi', taskType: 'conversation' }, config), /預算/);
});

test(5, 'pruning removes only finished old LINE rows; keeps receipts, open events, the last row', () => {
  const c = makeContext(); c.ensureSheets(config);
  const old = '2026-11-01T10:00:00+08:00', fresh = c.nowIso(config);
  const pe = (id, ts, status, ds, rj) => c.appendRowObject('ProcessedEvents', { id, user_id: 'U', timestamp: ts, status, result_json: rj || '[{"x":1}]', delivery_status: ds }, config);
  pe('o1', old, 'done', 'sent'); pe('o2', new Date(Date.parse(old)), 'failed', 'sent'); pe('daily:U:2026-10-30', old, 'done', 'sent');
  pe('o3', old, 'done', '', '[{"x":1}]'); pe('o4', old, 'processing', ''); pe('o5', old, 'done', '', '[]'); pe('n1', fresh, 'done', 'sent'); pe('o6', old, 'done', 'sent');
  const wi = (id, ts, status) => c.appendRowObject('WebhookInbox', { id, user_id: 'U', timestamp: ts, status, attempts: 1 }, config);
  wi('o1', old, 'done'); wi('o2', old, 'needs_review'); wi('o3', old, 'done'); wi('n1', fresh, 'done');
  assert.deepStrictEqual(plain(c.pruneWebhookTables(config)), { ok: true, webhookInboxDeleted: 2, processedEventsDeleted: 2 });
  assert.deepStrictEqual(c.readSheetRows('ProcessedEvents', config).map(x => x.id), ['o2', 'daily:U:2026-10-30', 'o3', 'o4', 'n1', 'o6']);
  assert.deepStrictEqual(c.readSheetRows('WebhookInbox', config).map(x => x.id), ['o2', 'n1']);
  const c2 = makeContext(); c2.ensureSheets(config);
  ['a', 'b', 'c'].forEach(id => c2.appendRowObject('WebhookInbox', { id, user_id: 'U', timestamp: old, status: 'done' }, config));
  assert.deepStrictEqual(plain(c2.pruneWebhookTables(config)), { ok: true, webhookInboxDeleted: 2, processedEventsDeleted: 0 });
  const c3 = makeContext(); c3.ensureSheets(config);
  const H = Number(c3.Utilities.formatDate(new Date(), 'x', 'H'));
  const ul = c3.LockService.getUserLock(); ul.tryLock();
  const d1 = c3.pruneWebhookTablesDaily(config);
  if (H >= 3) { assert.strictEqual(d1.reason, 'report job busy'); assert.strictEqual(c3.__props.INBOX_LEASE, '{}'); }
  ul.releaseLock();
  const d2 = c3.pruneWebhookTablesDaily(config);
  if (H >= 3) { assert.strictEqual(d2.ok, true); assert.strictEqual(c3.pruneWebhookTablesDaily(config), 'Already pruned today'); } else assert.strictEqual(d2, 'Waiting for 03:00');
});

test(6, 'an open inbox event keeps its completion proof and is not re-executed', () => {
  const c = makeContext(); c.ensureSheets(config); c.__props.SCHEMA_VERSION = c.SCHEMA_VERSION;
  const old = '2026-11-01T10:00:00+08:00';
  const ev = { type: 'message', webhookEventId: 'p1', timestamp: Date.now(), source: { type: 'user', userId: 'U' }, message: { type: 'text', id: 'm1', text: 'x' }, replyToken: 'r' };
  c.appendRowObject('WebhookInbox', { id: 'p1', user_id: 'U', timestamp: old, event_json: JSON.stringify(ev), status: 'pending', attempts: 1 }, config);
  c.appendRowObject('ProcessedEvents', { id: 'p1', user_id: 'U', timestamp: old, status: 'done', result_json: '[{"type":"text","text":"ok"}]', delivery_status: 'sent', retry_key: 'k' }, config);
  c.appendRowObject('ProcessedEvents', { id: 'filler', user_id: 'U', timestamp: c.nowIso(config), status: 'done', delivery_status: 'sent' }, config);
  assert.strictEqual(plain(c.pruneWebhookTables(config)).processedEventsDeleted, 0);
  let handled = 0; c.processLineEvent = () => { handled++; };
  c.drainWebhookInbox(config);
  assert.strictEqual(handled, 0); assert.strictEqual(c.readSheetRows('WebhookInbox', config)[0].status, 'done');
});

test(7, 'stale redeliveries are ignored, fresh events processed', () => {
  const c = makeContext(); c.ensureSheets(config); c.__props.SCHEMA_VERSION = c.SCHEMA_VERSION;
  const full = Object.assign({}, config, { lineChannelSecret: 's' }), key = c.directWebhookKey(full);
  const mk = (id, ageDays) => ({ type: 'message', webhookEventId: id, timestamp: Date.now() - ageDays * 86400e3, source: { type: 'user', userId: 'U' }, message: { type: 'text', id: 'm' + id, text: 'x' }, replyToken: 'r' });
  const handled = []; c.processLineEvent = e => handled.push(e.webhookEventId);
  c.processDirectWebhook({ parameter: { key }, postData: { contents: JSON.stringify({ events: [mk('old', 2.5), mk('new', 0)] }) } }, full);
  assert.deepStrictEqual(handled, ['new']); assert.deepStrictEqual(c.readSheetRows('WebhookInbox', config).map(r => r.id), ['new']);
});

test(8, 'favorites (option A): full list with 3 buttons, reply fits a cell, single-use record, latest data, rename clash', () => {
  makeContext().verifyFavoriteFastPath(); // the project's own validation
  const LONG = '測試餐點名稱很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長';
  const fav = (i, long) => ({ id: 'f' + i, user_id: 'U', name: long ? (LONG.slice(0, 50) + i).slice(-60) : '雞胸便當' + i, shop: i % 2 ? (long ? '店家名稱也很長很長很長很長很長' + i : '自助餐') : '', portion: '1 份', items_json: JSON.stringify([{ name: 'a', calories: 100 + i, protein: 1, carbs: 1, fat: 1, confidence: 'medium' }, { name: 'b', calories: 50, protein: 1, carbs: 1, fat: 1, confidence: 'medium' }]), status: 'active', version: 3, created_at: '2026-11-01', updated_at: '2026-11-01', last_used_at: new Date(Date.UTC(2026, 10, 1) - i * 60000).toISOString() });
  const setup = (N, long) => { const cx = makeContext(); cx.ensureSheets(config); cx.__props.SCHEMA_VERSION = cx.SCHEMA_VERSION; for (let i = 0; i < N; i++) cx.appendRowObject('FavoriteMeals', fav(i, long), config); const replies = [], said = []; cx.replyMessagesToLine = (t, m) => replies.push(plain(m)); cx.replyConversation = (e, t) => said.push(t); return { cx, replies, said }; };
  const ev = { source: { type: 'user', userId: 'U' }, replyToken: 'r', timestamp: Date.now() };
  const entriesOf = msgs => msgs.flatMap(m => m.type === 'flex' ? m.contents.contents.flatMap(b => b.body.contents.filter(n => n.type === 'box')) : []);
  const buttonsOf = e => e.contents[1].contents.map(b => b.action);
  const tap = (cx, data) => { const [, action, id, ver] = data.split('|'); cx.handleFavoritePostback(ev, action, decodeURIComponent(id), ver, config); };
  const checkReply = msgs => {
    assert(msgs.length <= 5);
    const stored = JSON.stringify(msgs.slice(0, 5)); assert(stored.length < CELL_LIMIT, 'stored chars ' + stored.length);
    msgs.forEach(m => { if (m.type === 'flex') { assert(m.contents.contents.length <= 12); assert(Buffer.byteLength(JSON.stringify(m.contents)) <= 40000); } });
    entriesOf(msgs).forEach(e => buttonsOf(e).forEach(a => { assert(a.label.length <= 20); assert(a.data.length <= 300); }));
  };
  const walk = (N, long) => {
    const { cx, replies } = setup(N, long);
    let msgs = plain(cx.favoriteListMessage('U', config, 0)), seen = [];
    for (;;) {
      checkReply(msgs); seen.push(...entriesOf(msgs).map(e => buttonsOf(e)[1].data.split('|')[2]));
      const last = msgs[msgs.length - 1].contents.contents.slice(-1)[0];
      if (!last.footer) break;
      tap(cx, last.footer.contents[0].action.data); msgs = replies[replies.length - 1];
    }
    assert.deepStrictEqual(seen, Array.from({ length: N }, (_, i) => 'f' + i));
  };
  walk(30, false); walk(100, true); walk(600, false);
  const { cx, replies, said } = setup(30, false);
  const list = plain(cx.favoriteListMessage('U', config, 0));
  assert.strictEqual(cx.readSheetRows('FavoriteTickets', config).length, 0);
  const meals = () => cx.readSheetRows('MealLogs', config).filter(r => r.status === 'active');
  const e7 = entriesOf(list)[7], [rec, adj, man] = buttonsOf(e7);
  tap(cx, rec.data); assert.strictEqual(meals().length, 2);
  tap(cx, rec.data); assert.strictEqual(meals().length, 2); assert(/已記錄過/.test(said[said.length - 1]));
  // write fails -> not "已記錄過"; and the warning survives a later edit of the favorite
  const e9 = buttonsOf(entriesOf(list)[9])[0].data, n0 = meals().length;
  const real = cx.commitRecordChanges; cx.commitRecordChanges = () => { throw new Error('simulated'); }; tap(cx, e9); cx.commitRecordChanges = real;
  const sheet = cx.__sheets.FavoriteMeals, hdr = cx.SHEET_SCHEMAS.FavoriteMeals, rowOf = id => sheet.rows.find(r => r[0] === id), col = k => hdr.indexOf(k);
  rowOf('f9')[col('version')] = 5;
  const nReplies = replies.length; tap(cx, e9);
  assert(/沒有完成/.test(said[said.length - 1]) && replies.length === nReplies && meals().length === n0);
  tap(cx, adj.data); assert(/^調整這次：雞胸便當7/.test(replies[replies.length - 1][0].contents.header.contents[0].text));
  rowOf('f12')[col('name')] = '雞胸便當12（新）'; rowOf('f12')[col('version')] = 4;
  const e12 = entriesOf(list).find(e => buttonsOf(e)[1].data.includes('|f12|')), before = meals().length;
  tap(cx, buttonsOf(e12)[0].data); assert.strictEqual(meals().length, before); assert(/內容已更新/.test(replies[replies.length - 1][0].text));
  tap(cx, buttonsOf(e12)[2].data); assert.strictEqual(replies[replies.length - 1][0].contents.header.contents[0].text, '管理：雞胸便當12（新）');
  // rename A into B's name+shop: only "改用其他名稱"; a new save may still update the existing one
  const A = rowOf('f2'), B = rowOf('f3'), bVersion = Number(B[col('version')]);
  const say = text => cx.handleFavoriteText({ type: 'message', source: { type: 'user', userId: 'U' }, replyToken: 'r', timestamp: Date.now(), message: { type: 'text', text } }, config);
  tap(cx, 'v2|favedit|f2|' + A[col('version')]); say(B[col('name')] + '／' + B[col('shop')]);
  const card = replies[replies.length - 1][0].contents;
  assert.strictEqual(card.header.contents[0].text, '已有同名餐點'); assert.deepStrictEqual(card.footer.contents.map(b => b.action.label), ['改用其他名稱']);
  tap(cx, card.footer.contents[0].action.data); say('雞胸便當2改名／自助餐');
  tap(cx, replies[replies.length - 1][0].contents.footer.contents[0].action.data);
  assert.strictEqual(rowOf('f2')[col('name')], '雞胸便當2改名');
  const t = cx.newFavoriteTicket('U', 'save', { name: B[col('name')], shop: B[col('shop')], portion: '1 份', items: JSON.parse(B[col('items_json')]), sources: [] }, config);
  const dup = plain(cx.favoriteSavePreview(t, config)).contents;
  assert.strictEqual(dup.footer.contents[0].action.label, '更新原本的常用餐點');
  tap(cx, dup.footer.contents[0].action.data);
  assert.strictEqual(Number(rowOf('f3')[col('version')]), bVersion + 1); assert.strictEqual(cx.activeFavorites('U', config).length, 30);
});

// Test 9: the 2026-11-21 time-move conversation (tests/test9-conversation.js)
eval(fs.readFileSync(path.join(__dirname, 'test9-conversation.js'), 'utf8'));
eval(fs.readFileSync(path.join(__dirname, 'test10-fast-lane.js'), 'utf8'));

console.log(passed + ' checks passed');
