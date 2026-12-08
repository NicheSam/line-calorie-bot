// A script-scoped lease covers web-app and trigger executions regardless of user context.
// The script lock is also held during record commits and webhook intake, which
// can take several seconds; a 1 s wait used to leave events for the trigger.
function acquireInboxLease() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return null;
  try {
    var props = PropertiesService.getScriptProperties(), previous = JSON.parse(props.getProperty('INBOX_LEASE') || '{}');
    if (previous.until > Date.now()) return null;
    var lease = { token: createUuid(), until: Date.now() + 8 * 60000 };
    props.setProperty('INBOX_LEASE', stringifyJson(lease)); return lease.token;
  } finally { lock.releaseLock(); }
}

function releaseInboxLease(token) {
  // Never skip the release: an unreleased lease blocks every message for 8 min.
  // Only this token's owner clears it, so clearing without the lock is safe.
  var lock = LockService.getScriptLock(), locked = lock.tryLock(10000);
  try {
    var props = PropertiesService.getScriptProperties(), current = JSON.parse(props.getProperty('INBOX_LEASE') || '{}');
    if (current.token === token) props.setProperty('INBOX_LEASE', '{}');
  } finally { if (locked) lock.releaseLock(); }
}

// Event lock: one LINE event at a time reads and writes records and conversation
// state, whether it came through the queue or the fast lane. It is released while
// waiting for Gemini (withoutEventLock), which is when fixed operations get to run.
// Kept in ScriptProperties so scheduled reports, which hold the user lock while
// calling Gemini, never block LINE events.
var EVENT_LOCK_TOKEN = null;
var EVENT_LOCK_UNTIL = 0;
var EVENT_LOCK_LOST = false;
var EVENT_LOCK_MS = 3 * 60 * 1000; // an execution that dies holding it frees it after this
var EVENT_LOCK_RENEW_MS = 60000;   // renew when less than this is left
var EVENT_LOCK_REACQUIRE_MS = 60000;
// After losing the lock an event may only touch its own bookkeeping rows; the inbox
// lease, which it still holds, keeps the daily prune from moving them.
var EVENT_LOCK_LOST_SHEETS = ['ProcessedEvents', 'WebhookInbox', 'ApiUsage'];

function acquireEventLock(waitMs) {
  if (EVENT_LOCK_TOKEN) return true;
  var deadline = Date.now() + waitMs;
  for (;;) {
    var lock = LockService.getScriptLock();
    if (lock.tryLock(Math.max(1, Math.min(5000, deadline - Date.now())))) {
      try {
        var props = PropertiesService.getScriptProperties(), current = JSON.parse(props.getProperty('EVENT_LOCK') || '{}');
        if (!(current.until > Date.now())) {
          var token = createUuid(), until = Date.now() + EVENT_LOCK_MS;
          props.setProperty('EVENT_LOCK', stringifyJson({ token: token, until: until }));
          EVENT_LOCK_TOKEN = token; EVENT_LOCK_UNTIL = until; EVENT_LOCK_LOST = false; return true;
        }
      } finally { lock.releaseLock(); }
    }
    if (Date.now() >= deadline) return false;
    Utilities.sleep(300);
  }
}

function releaseEventLock() {
  EVENT_LOCK_LOST = false; // the event is over
  if (!EVENT_LOCK_TOKEN) return;
  var token = EVENT_LOCK_TOKEN; EVENT_LOCK_TOKEN = null; EVENT_LOCK_UNTIL = 0;
  // Only the owner clears it, so clearing without the script lock is safe (as with the lease).
  var lock = LockService.getScriptLock(), locked = lock.tryLock(10000);
  try {
    var props = PropertiesService.getScriptProperties(), current = JSON.parse(props.getProperty('EVENT_LOCK') || '{}');
    if (current.token === token) props.setProperty('EVENT_LOCK', '{}');
  } finally { if (locked) lock.releaseLock(); }
}

// Run slow network work without holding the event lock. Anything read before
// this call may be stale afterwards; re-read state before writing it back.
function withoutEventLock(work) {
  if (!EVENT_LOCK_TOKEN) return work();
  releaseEventLock();
  try { return work(); } finally {
    // Not thrown: a handler's catch could swallow it and go on writing. Every
    // sheet access checks the flag instead (checkEventLock), and
    // processDurableEvent leaves the event for the queue to retry.
    if (!acquireEventLock(EVENT_LOCK_REACQUIRE_MS)) EVENT_LOCK_LOST = true;
  }
}

var EVENT_LOCK_LOST_MESSAGE = '系統忙碌，這次未完成，稍後會自動重試。';

// Called on every sheet access (getSheetByName). Renews the lock before it runs
// out and stops all other sheet work once it is no longer this execution's.
function checkEventLock(sheetName) {
  if (EVENT_LOCK_TOKEN && Date.now() > EVENT_LOCK_UNTIL - EVENT_LOCK_RENEW_MS) renewEventLock();
  if (EVENT_LOCK_LOST && EVENT_LOCK_LOST_SHEETS.indexOf(sheetName) < 0) throw new Error(EVENT_LOCK_LOST_MESSAGE);
}

// No script lock needed: nobody else can take a lock that has not expired, and an
// expired one is never renewed. (The caller may already hold the script lock.)
function renewEventLock() {
  var props = PropertiesService.getScriptProperties(), current = JSON.parse(props.getProperty('EVENT_LOCK') || '{}');
  if (Date.now() < EVENT_LOCK_UNTIL && current.token === EVENT_LOCK_TOKEN) {
    EVENT_LOCK_UNTIL = Date.now() + EVENT_LOCK_MS;
    props.setProperty('EVENT_LOCK', stringifyJson({ token: EVENT_LOCK_TOKEN, until: EVENT_LOCK_UNTIL }));
  } else {
    console.log(JSON.stringify({ metric: 'event-lock-expired', active_event: ACTIVE_EVENT ? String(ACTIVE_EVENT.id) : '' }));
    EVENT_LOCK_TOKEN = null; EVENT_LOCK_UNTIL = 0; EVENT_LOCK_LOST = true;
  }
}

function imageCheckpoint(config, update) {
  if (!ACTIVE_EVENT) return {};
  var row = readSheetRows('ProcessedEvents', config).filter(function (item) { return item.id === ACTIVE_EVENT.id; })[0];
  if (!row) return {};
  var data = JSON.parse(row.checkpoint_json || '{}');
  if (update) {
    data = Object.assign(data, update);
    var encoded = stringifyJson(data);
    if (encoded.length > 45000) throw new Error('圖片資訊太多，請拆成較小範圍。');
    row.checkpoint_json = encoded; writeRecord('ProcessedEvents', row, config);
  }
  return data;
}

function recoverEventResult(event, stored, config) {
  var journals = readSheetRows('UndoActions', config).filter(function (row) { return row.event_id === stored.id; });
  for (var i = 0; i < journals.length; i++) {
    if (journals[i].status === 'prepared') {
      try {
        rollbackPreparedChanges(stored.user_id, JSON.parse(journals[i].payload_json).changes, config);
        journals[i].status = 'rolled_back'; writeRecord('UndoActions', journals[i], config);
      } catch (error) { stored.status = 'needs_review'; return null; }
    }
  }
  var committed = journals.filter(function (row) { return ['active', 'undone', 'undo_completed'].indexOf(row.status) >= 0; });
  var foods = event.message ? readSheetRows('MealLogs', config).concat(readSheetRows('BodyMetrics', config)).filter(function (row) {
    return String(row.user_id) === stored.user_id && String(row.line_message_id) === String(event.message.id) && isActiveStatus(row.status);
  }) : [];
  if (!committed.length && !foods.length) return null;
  var changes = committed.reduce(function (all, row) { return all.concat(JSON.parse(row.payload_json).changes); }, []);
  refreshRecordDates(changes.length ? changes.reduce(function (all, c) { return all.concat([c.before, c.after]); }, []) : foods, stored.user_id, config);
  stored.status = 'done';
  stored.result_json = stringifyJson([{ type: 'text', text: '這筆操作已保存，已恢復處理狀態，沒有重複新增。\n' +
    (foods.length ? foods.map(function (row) { return (row.meal_name || '身體數據') + '（' + row.date + '）'; }).join('、') : '請查看今日或指定日期的紀錄。') }]);
  writeRecord('ProcessedEvents', stored, config);
  return { id: stored.id, recovered: true, delivered: deliverStoredEvent(stored, event, config) };
}

// Read-only audit; no food names, user IDs or tokens are printed.
function auditInterruptedEvents() {
  var config = getConfig();
  console.log(stringifyJson(readSheetRows('ProcessedEvents', config).filter(function (r) { return ['processing', 'needs_review'].indexOf(r.status) >= 0; })
    .map(function (r) { return { id: r.id, timestamp: r.timestamp, status: r.status }; })));
}

function recoverSavedImageEvents() {
  var config = getConfig(), lease = acquireInboxLease();
  if (!lease) throw new Error('目前仍有照片處理中，請稍後再核對。');
  try {
    var results = [];
    readSheetRows('ProcessedEvents', config).filter(function (r) { return ['processing', 'needs_review'].indexOf(r.status) >= 0; }).forEach(function (stored) {
      var inbox = readSheetRows('WebhookInbox', config).filter(function (r) { return r.id === stored.id; })[0];
      if (!inbox || !inbox.event_json) { results.push({ id: stored.id, result: 'missing_event_requires_review' }); return; }
      var event = JSON.parse(inbox.event_json);
      // Repair state without unsolicited recovery messages; leave uncertain records intact.
      var priorDelivery = stored.delivery_status; stored.delivery_status = 'sent';
      var result = recoverEventResult(event, stored, config);
      if (result) { inbox.status = 'done'; inbox.event_json = ''; writeRecord('WebhookInbox', inbox, config); }
      results.push({ id: stored.id, result: result ? 'saved_record_reconciled' : 'requires_review', priorDelivery: priorDelivery || '' });
    });
    console.log(stringifyJson(results));
  } finally { releaseInboxLease(lease); }
}

// One audited legacy race: two unchanged photo records have the same LINE message ID.
function repairAuditedSeptemberDuplicate() {
  var config = getConfig(), lease = acquireInboxLease();
  if (!lease) throw new Error('照片仍在處理，請稍後再試。');
  try {
    var rows = readSheetRows('MealLogs', config);
    var original = rows.filter(function (r) { return r.id === '1eb7c21b-b94b-46c7-898c-53b3ef2b6e69'; })[0];
    var duplicate = rows.filter(function (r) { return r.id === 'd453ae77-f5c3-4e4d-9e1d-45e5dcd3f1a6'; })[0];
    if (!original || !duplicate || original.user_id !== duplicate.user_id || String(original.line_message_id) !== '632765808170762462' ||
        String(duplicate.line_message_id) !== String(original.line_message_id)) throw new Error('Duplicate audit no longer matches');
    if (isActiveStatus(duplicate.status)) {
      if (Number(original.version) !== 1 || Number(duplicate.version) !== 1 || original.meal_name !== duplicate.meal_name) throw new Error('Record changed since audit');
      commitRecordChanges(original.user_id, [recordChange('MealLogs', duplicate, { status: 'deleted' })], '修復同一照片重複記錄', config);
    }
    var id = '01M31TMQ0HTWB4RJQBEMQR9E48';
    var inbox = readSheetRows('WebhookInbox', config).filter(function (r) { return r.id === id; })[0];
    var events = readSheetRows('ProcessedEvents', config).filter(function (r) { return r.id === id; });
    if (inbox && inbox.status === 'done' && events.some(function (r) { return r.status === 'done' && r.user_id === original.user_id; })) {
      events.filter(function (r) { return r.status === 'processing' && r.user_id === original.user_id; }).forEach(function (r) {
        // Keep the duplicate event for audit, under a distinct archival key. No row is deleted.
        var sheet = getSheetByName('ProcessedEvents', config);
        if (sheet.getRange(r._rowNumber, 1).getValues()[0][0] !== id) throw new Error('Event row moved during repair');
        r.id = id + ':superseded:' + r._rowNumber; r.status = 'superseded'; r.delivery_status = 'sent';
        var values = valuesForSheetRecord(r, 'ProcessedEvents');
        sheet.getRange(r._rowNumber, 1, 1, values.length).setValues([values]); SpreadsheetApp.flush();
      });
    }
    console.log('PASS: audited duplicate soft-deleted; original retained; reports queued for refresh. No LINE message sent by this repair.');
  } finally { releaseInboxLease(lease); }
}

function releaseRejectedApiReservations() {
  var config = getConfig(), count = 0;
  readSheetRows('ApiUsage', config).filter(function (row) {
    return /^Gemini HTTP (400|401|403|404|422)$/.test(row.error || '') && Number(row.reserved_cost_usd) > 0 && !Number(row.input_tokens) && !Number(row.output_tokens);
  }).forEach(function (row) { row.reserved_cost_usd = 0; row.http_status = Number(row.error.slice(-3)); writeRecord('ApiUsage', row, config); count += 1; });
  console.log('Released rejected-request reservations: ' + count + '. Unknown network outcomes remain reserved.');
}
