var ACTIVE_EVENT = null;
var SCHEMA_VERSION = '2026-09-direct-2';

// GAS does not expose LINE signature headers. This is a private endpoint key,
// not verification of x-line-signature. Never log or publicly share the URL.
function directWebhookKey(config) {
  return Utilities.base64Encode(Utilities.computeHmacSha256Signature('line-calorie-direct-webhook-v1', config.lineChannelSecret));
}

function processDirectWebhook(event, config) {
  if (!event || !event.parameter || !constantTimeTextEqual(event.parameter.key, directWebhookKey(config))) throw new Error('Invalid endpoint key');
  var raw = event.postData && event.postData.contents;
  if (typeof raw !== 'string' || raw.length > 1000000) throw new Error('Invalid webhook body');
  var body = JSON.parse(raw);
  if (!Array.isArray(body.events) || body.events.length > 100) throw new Error('Invalid events');
  if (PropertiesService.getScriptProperties().getProperty('SCHEMA_VERSION') !== SCHEMA_VERSION) throw new Error('Run setupSheets first');
  var duplicates = [], fast = [], intakeLock = LockService.getScriptLock();
  if (!intakeLock.tryLock(20000)) throw new Error('Webhook intake busy');
  try {
    var queued = readSheetRows('WebhookInbox', config);
    body.events.forEach(function (item) {
      if (!isPermittedWebhookEvent(item, config)) return;
      var id = item.webhookEventId || (item.message && item.message.id);
      if (!id) throw new Error('Missing event ID');
      if (isStaleWebhookEvent(item)) {
        // Dedup rows for finished events are pruned after WEBHOOK_KEEP_DAYS, so a
        // late redelivery could otherwise be recorded again.
        console.log(JSON.stringify({ metric: 'stale-event-ignored', event_id: String(id), age_ms: Date.now() - Number(item.timestamp) }));
        duplicates.push({ id: id, stale: true });
        return;
      }
      var existing = queued.filter(function (row) { return String(row.id) === String(id); })[0];
      if (existing) {
        if (String(existing.user_id) !== getEventUserId(item)) throw new Error('Event ownership mismatch');
        if (existing.status === 'done' || existing.status === 'needs_review') duplicates.push({ id: id, duplicate: true });
        return;
      }
      var encoded = stringifyJson(item);
      if (encoded.length > 45000) throw new Error('Event exceeds storage limit');
      var row = { id: id, user_id: getEventUserId(item), timestamp: nowIso(config), event_json: encoded, status: 'pending', attempts: 0 };
      var kind = fastLaneKind(item);
      // Claimed rows are skipped by the queue; this execution handles them below.
      if (kind) { row.status = 'claimed'; fast.push({ row: row, kind: kind }); }
      appendRowObject('WebhookInbox', row, config); queued.push(row);
    });
  } finally { SpreadsheetApp.flush(); intakeLock.releaseLock(); }
  var fastResults = runFastLane(fast, config);
  var result = drainWebhookInbox(config);
  result.results = duplicates.concat(fastResults, result.results || []);
  return result;
}

// Fixed operations that never call AI and do not depend on earlier messages
// having finished. They skip the queue, so a photo still being read by Gemini
// does not delay them. Edit, undo and free text stay in order: their meaning
// depends on what the earlier photo recorded.
function fastLaneKind(event) {
  if (event.type === 'postback') {
    var parts = String(event.postback && event.postback.data || '').split('|'), action = parts[1] || '';
    if (parts[0] !== 'v2') return '';
    if (action === 'favrecord' || action === 'favquick') return 'totals';
    if (action.indexOf('fav') === 0 || ['confirm', 'cancel', 'more', 'delete', 'delete_body'].indexOf(action) >= 0) return 'plain';
    return '';
  }
  if (event.type !== 'message' || !event.message || event.message.type !== 'text') return '';
  var text = String(event.message.text || '').trim();
  if (isDailySummaryCommand(text)) return 'totals';
  if (matchesCompactCommand(text, ['常用', '常用餐點', '我的常用', '管理常用']) || isRecordMealCommand(text)) return 'plain';
  return '';
}

// A claimed row whose execution died goes back to the queue after this long
// (an Apps Script execution cannot run longer than 6 min).
var FAST_LANE_CLAIM_MS = 6 * 60 * 1000;
var FAST_LANE_LOCK_WAIT_MS = 20000;
var QUEUE_LOCK_WAIT_MS = 30000;

function runFastLane(items, config) {
  if (!items.length) return [];
  // The event lock is free while the queue waits for Gemini; the rest of the
  // time a queued event is writing and this waits (the daily prune takes it too).
  // Taken per event, so a long batch never holds it for long.
  var results = [], fallback = false;
  items.forEach(function (item) {
    if (!fallback && !acquireEventLock(FAST_LANE_LOCK_WAIT_MS)) fallback = true;
    if (fallback) {
      // Still busy: fall back to the normal queue rather than run alongside it.
      item.row.status = 'pending'; writeRecord('WebhookInbox', item.row, config); return;
    }
    try { results.push(processInboxRow(item.row, config, { fast: true, note: item.kind === 'totals' ? fastLaneWaitingNote(item.row, config) : '' })); }
    finally { ACTIVE_EVENT = null; releaseEventLock(); }
  });
  return results;
}

// Totals shown now do not include messages still waiting in the queue.
function fastLaneWaitingNote(row, config) {
  // An event whose records are already written (a journal carries its id) is
  // counted in the totals even if its reply has not gone out yet.
  var written = {};
  var waiting = readSheetRows('WebhookInbox', config).filter(function (other) {
    return other.status === 'pending' && String(other.user_id) === String(row.user_id) && String(other.id) !== String(row.id);
  });
  if (!waiting.length) return '';
  readSheetRows('UndoActions', config).forEach(function (journal) { if (journal.event_id) written[String(journal.event_id)] = true; });
  waiting = waiting.filter(function (other) { return !written[String(other.id)]; });
  if (!waiting.length) return '';
  var photos = waiting.filter(function (other) {
    try { var event = JSON.parse(other.event_json); return event.message && event.message.type === 'image'; } catch (error) { return false; }
  }).length;
  return (photos === waiting.length ? '還有 ' + photos + ' 張照片辨識中' : '還有 ' + waiting.length + ' 則訊息處理中') + '，今日累計尚未包含，完成後會另外回覆。';
}

function constantTimeTextEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  var diff = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i += 1) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// Stop picking up new events after this long; one event can still take ~1 min
// and Apps Script kills an execution at 6 min.
var INBOX_DRAIN_BUDGET_MS = 3.5 * 60 * 1000;

// Older than the dedup window minus a one-day margin. Events already in the
// inbox keep being processed; only new arrivals are checked.
function isStaleWebhookEvent(event) {
  var timestamp = Number(event && event.timestamp);
  return isFinite(timestamp) && timestamp > 0 && Date.now() - timestamp > (WEBHOOK_KEEP_DAYS - 1) * 24 * 60 * 60 * 1000;
}

function pendingInboxRows(config) {
  var cutoff = Date.now() - FAST_LANE_CLAIM_MS;
  return readSheetRows('WebhookInbox', config).filter(function (row) {
    if (row.status === 'pending') return true;
    var claimedAt = row.timestamp instanceof Date ? row.timestamp.getTime() : new Date(row.timestamp).getTime();
    return row.status === 'claimed' && isFinite(claimedAt) && claimedAt < cutoff;
  });
}

function drainWebhookInbox(config) {
  // All deployments execute as the project owner. Processing and short intake
  // use different locks so a slow AI request cannot discard a second upload.
  // The lease holder keeps taking newly queued events (oldest first) so a
  // message sent during a slow photo is answered right after it, instead of
  // waiting for the 1-minute trigger. Each event is tried at most once per
  // drain; failures are retried by later drains as before.
  var started = Date.now(), tried = {}, results = [], gotLease = false;
  while (Date.now() - started < INBOX_DRAIN_BUDGET_MS) {
    var lease = acquireInboxLease();
    if (!lease) break; // Another execution is draining and will pick up new rows.
    gotLease = true;
    try {
      while (Date.now() - started < INBOX_DRAIN_BUDGET_MS) {
        var next = pendingInboxRows(config).filter(function (row) { return !tried[String(row.id)]; })[0];
        if (!next) break;
        tried[String(next.id)] = true;
        // A fast-lane event holds the lock for a few seconds at most; if it is
        // still busy, the next drain (or the 1-minute trigger) takes this row.
        if (!acquireEventLock(QUEUE_LOCK_WAIT_MS)) continue;
        try { results.push(processInboxRow(next, config)); } finally { releaseEventLock(); }
      }
    } finally {
      ACTIVE_EVENT = null;
      try { SpreadsheetApp.flush(); } finally { releaseInboxLease(lease); }
    }
    // An event queued while the lease was being released found it busy; take it now.
    if (!pendingInboxRows(config).some(function (row) { return !tried[String(row.id)]; })) break;
  }
  if (!gotLease) return { ok: true, queued: true, results: [] };
  return { ok: results.every(function (result) { return result.delivered !== false; }), results: results };
}

function processInboxRow(row, config, options) {
  if (Number(row.attempts || 0) >= 5) {
    row.status = 'needs_review'; row.error = 'Retry limit reached after interruption';
    writeRecord('WebhookInbox', row, config);
    return { id: row.id, needsReview: true, delivered: false };
  }
  row.attempts = Number(row.attempts || 0) + 1;
  writeRecord('WebhookInbox', row, config);
  try {
    var result = processDurableEvent(JSON.parse(row.event_json), config, options);
    row.status = result.delivered === false ? (row.attempts >= 5 ? 'needs_review' : 'pending') : 'done';
    if (result.needsReview) row.status = 'needs_review';
    row.error = result.lockLost ? 'Event lock lost; will retry' : result.delivered === false ? 'Delivery pending' : '';
    if (row.status === 'done') row.event_json = '';
    writeRecord('WebhookInbox', row, config);
    return result;
  } catch (error) {
    row.status = row.attempts >= 5 ? 'needs_review' : 'pending';
    row.error = 'Processing interrupted; inspect ProcessedEvents';
    writeRecord('WebhookInbox', row, config);
    return { id: row.id, delivered: false };
  } finally { ACTIVE_EVENT = null; }
}

function scheduledWebhookInboxJob() {
  var config = getConfig();
  var result = drainWebhookInbox(config);
  pruneWebhookTablesDaily(config);
  return result;
}

function setupWebhookInboxTrigger() {
  ScriptApp.getProjectTriggers().filter(function (trigger) { return trigger.getHandlerFunction() === 'scheduledWebhookInboxJob'; })
    .forEach(function (trigger) { ScriptApp.deleteTrigger(trigger); });
  ScriptApp.newTrigger('scheduledWebhookInboxJob').timeBased().everyMinutes(1).create();
}

function isPermittedWebhookEvent(event, config) {
  var userId = getEventUserId(event);
  return Boolean(userId && event.source && event.source.type === 'user' &&
    (!config.allowedUserIds.length || config.allowedUserIds.indexOf(userId) >= 0) &&
    ['message', 'postback', 'follow'].indexOf(event.type) >= 0);
}

function processDurableEvent(event, config, options) {
  options = options || {};
  var requestStarted = Date.now(), handlerStarted = 0, handlerFinished = 0;
  SHEET_READ_STATS = { count: 0, ms: 0 };
  var userId = getEventUserId(event);
  if (!userId || !event.source || event.source.type !== 'user' ||
      (config.allowedUserIds.length && config.allowedUserIds.indexOf(userId) < 0)) return { ignored: true };
  if (['message', 'postback', 'follow'].indexOf(event.type) < 0) return { ignored: true };
  var id = event.webhookEventId || (event.message && event.message.id);
  if (!id) throw new Error('Missing event ID');
  var stored = readSheetRows('ProcessedEvents', config).filter(function (row) { return String(row.id) === String(id); })[0];
  if (stored && String(stored.user_id) !== userId) throw new Error('Event ownership mismatch');
  if (stored && (stored.status === 'processing' || stored.status === 'needs_review')) {
    var recovered = recoverEventResult(event, stored, config);
    if (recovered) return recovered;
    if (event.message && event.message.type === 'image' && stored.status !== 'needs_review') {
      // No committed or uncertain write exists. Resume from the saved image result.
      stored.status = 'retryable'; writeRecord('ProcessedEvents', stored, config);
    } else {
    stored.status = 'needs_review';
    stored.result_json = stringifyJson([{ type: 'text', text: '這筆 ' + stored.timestamp + ' 的操作尚待核對，其他照片會繼續處理。請查看「今日」確認這筆是否存在；目前不會重複新增。' }]);
    writeRecord('ProcessedEvents', stored, config);
    return { id: id, needsReview: true, delivered: deliverStoredEvent(stored, event, config) };
    }
  }
  if (stored && stored.status !== 'retryable') return { id: id, duplicate: true, delivered: deliverStoredEvent(stored, event, config) };
  stored = Object.assign({}, stored || {}, { id: id, user_id: userId, timestamp: nowIso(config), status: 'processing', result_json: '[]', delivery_status: '', retry_key: createUuid() });
  writeRecord('ProcessedEvents', stored, config);
  stored = readSheetRows('ProcessedEvents', config).filter(function (row) { return String(row.id) === String(id); })[0];
  ACTIVE_EVENT = { id: id, userId: userId, messages: [] };
  try {
    handlerStarted = Date.now();
    processLineEvent(event, config);
    if (EVENT_LOCK_LOST) return eventLockLostResult(stored, id, config);
    stored.status = 'done';
    if (options.note && ACTIVE_EVENT.messages.length < 5) ACTIVE_EVENT.messages.push({ type: 'text', text: options.note });
  } catch (error) {
    if (EVENT_LOCK_LOST) return eventLockLostResult(stored, id, config);
    stored.status = 'failed';
    var journals = readSheetRows('UndoActions', config).filter(function (row) { return row.event_id === id; });
    var phase = journals.length ? '這筆可能已寫入；請先查看今日紀錄，避免重複新增。' : event.message && event.message.type === 'image' ? '這次尚未新增餐點；其他照片仍會繼續處理。' : '這次操作未完成。';
    ACTIVE_EVENT.messages = [{ type: 'text', text: truncateText(safePublicError(error), 250) + '\n' + phase }];
    appendSystemEvent({ user_id: userId, action_taken: 'event_failed', success: false, error: truncateText(error.message || String(error), 500), raw_event: String(id) }, config);
  }
  handlerFinished = Date.now();
  stored.result_json = stringifyJson(ACTIVE_EVENT.messages.slice(0, 5));
  var latestCheckpoint = readSheetRows('ProcessedEvents', config).filter(function (row) { return row.id === id; })[0];
  stored.checkpoint_json = latestCheckpoint ? latestCheckpoint.checkpoint_json : '';
  writeRecord('ProcessedEvents', stored, config);
  SpreadsheetApp.flush();
  ACTIVE_EVENT = null;
  var deliveryStarted = Date.now(), delivered = deliverStoredEvent(stored, event, config);
  console.log(JSON.stringify({ metric: 'dialogue-latency', event_id: String(id), status: stored.status, delivered: delivered, before_handler_ms: handlerStarted - Number(event.timestamp), handler_ms: handlerFinished - handlerStarted, persist_ms: deliveryStarted - handlerFinished, delivery_ms: Date.now() - deliveryStarted, total_ms: Date.now() - requestStarted, event_age_ms: Date.now() - Number(event.timestamp), full_sheet_reads: SHEET_READ_STATS.count, full_sheet_read_ms: SHEET_READ_STATS.ms, event_type: event.message ? event.message.type : event.type, lane: options.fast ? 'fast' : 'queue' }));
  return { id: id, status: stored.status, delivered: delivered };
}

// The event lost the event lock part-way (see withoutEventLock): send nothing and
// write nothing else; the queue runs it again. 'retryable' when no record change
// was committed, otherwise left 'processing' for the usual recovery check.
function eventLockLostResult(stored, id, config) {
  ACTIVE_EVENT = null;
  var committed;
  EVENT_LOCK_LOST = false; // reading the journal is harmless without the lock
  try { committed = readSheetRows('UndoActions', config).some(function (row) { return String(row.event_id) === String(id); }); }
  finally { EVENT_LOCK_LOST = true; }
  var latest = readSheetRows('ProcessedEvents', config).filter(function (row) { return String(row.id) === String(id); })[0];
  stored.checkpoint_json = latest ? latest.checkpoint_json : ''; // keep a photo's saved result
  stored.status = committed ? 'processing' : 'retryable'; stored.result_json = '[]';
  writeRecord('ProcessedEvents', stored, config);
  console.log(JSON.stringify({ metric: 'event-lock-lost', event_id: String(id), committed: committed }));
  return { id: id, delivered: false, lockLost: true };
}

function safePublicError(error) {
  var text = String(error.message || error);
  return /[\u4e00-\u9fff]/.test(text) ? text : '服務暫時無法使用，資料可能已部分保存。';
}

function deliverStoredEvent(stored, event, config) {
  if (stored.delivery_status === 'sent') return true;
  var messages = JSON.parse(stored.result_json || '[]');
  if (!messages.length) return true;
  try {
    // Persist the attempt before network IO. Retries use push with a stable retry key.
    if (!stored.delivery_status && event.replyToken && Date.now() - Number(event.timestamp || 0) < 45000) {
      stored.delivery_status = 'reply_attempted';
      writeRecord('ProcessedEvents', stored, config);
      try {
        replyMessagesToLine(event.replyToken, messages, config);
        stored.delivery_status = 'sent';
        writeRecord('ProcessedEvents', stored, config);
        return true;
      } catch (error) { /* Expired/failed reply: deliver the saved result via push. */ }
    }
    var response = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + config.lineChannelAccessToken, 'X-Line-Retry-Key': stored.retry_key },
      payload: stringifyJson({ to: stored.user_id, messages: messages })
    });
    var status = response.getResponseCode();
    if ((status < 200 || status >= 300) && status !== 409) throw new Error('Delivery failed: ' + status);
    stored.delivery_status = 'sent';
    writeRecord('ProcessedEvents', stored, config);
    return true;
  } catch (error) { return false; }
}
