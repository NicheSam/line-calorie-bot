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
  var duplicates = [], intakeLock = LockService.getScriptLock();
  if (!intakeLock.tryLock(20000)) throw new Error('Webhook intake busy');
  try {
    var queued = readSheetRows('WebhookInbox', config);
    body.events.forEach(function (item) {
      if (!isPermittedWebhookEvent(item, config)) return;
      var id = item.webhookEventId || (item.message && item.message.id);
      if (!id) throw new Error('Missing event ID');
      var existing = queued.filter(function (row) { return String(row.id) === String(id); })[0];
      if (existing) {
        if (String(existing.user_id) !== getEventUserId(item)) throw new Error('Event ownership mismatch');
        if (existing.status === 'done' || existing.status === 'needs_review') duplicates.push({ id: id, duplicate: true });
        return;
      }
      var encoded = stringifyJson(item);
      if (encoded.length > 45000) throw new Error('Event exceeds storage limit');
      var row = { id: id, user_id: getEventUserId(item), timestamp: nowIso(config), event_json: encoded, status: 'pending', attempts: 0 };
      appendRowObject('WebhookInbox', row, config); queued.push(row);
    });
  } finally { SpreadsheetApp.flush(); intakeLock.releaseLock(); }
  var result = drainWebhookInbox(config);
  result.results = duplicates.concat(result.results || []);
  return result;
}

function constantTimeTextEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  var diff = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i += 1) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function drainWebhookInbox(config) {
  // All deployments execute as the project owner. Processing and short intake
  // use different locks so a slow AI request cannot discard a second upload.
  var lease = acquireInboxLease();
  if (!lease) return { ok: true, queued: true, results: [] };
  try {
    var pending = readSheetRows('WebhookInbox', config).filter(function (row) { return row.status === 'pending'; }).slice(0, 3);
    var results = pending.map(function (row) {
      if (Number(row.attempts || 0) >= 5) {
        row.status = 'needs_review'; row.error = 'Retry limit reached after interruption';
        writeRecord('WebhookInbox', row, config);
        return { id: row.id, needsReview: true, delivered: false };
      }
      row.attempts = Number(row.attempts || 0) + 1;
      writeRecord('WebhookInbox', row, config);
      try {
        var result = processDurableEvent(JSON.parse(row.event_json), config);
        row.status = result.delivered === false ? (row.attempts >= 5 ? 'needs_review' : 'pending') : 'done';
        if (result.needsReview) row.status = 'needs_review';
        row.error = result.delivered === false ? 'Delivery pending' : '';
        if (row.status === 'done') row.event_json = '';
        writeRecord('WebhookInbox', row, config);
        return result;
      } catch (error) {
        row.status = row.attempts >= 5 ? 'needs_review' : 'pending';
        row.error = 'Processing interrupted; inspect ProcessedEvents';
        writeRecord('WebhookInbox', row, config);
        return { id: row.id, delivered: false };
      } finally { ACTIVE_EVENT = null; }
    });
    return { ok: results.every(function (result) { return result.delivered !== false; }), results: results };
  } finally {
    ACTIVE_EVENT = null;
    SpreadsheetApp.flush();
    releaseInboxLease(lease);
  }
}

function scheduledWebhookInboxJob() {
  return drainWebhookInbox(getConfig());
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

function processDurableEvent(event, config) {
  var requestStarted = Date.now(), handlerStarted = 0, handlerFinished = 0;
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
    stored.status = 'done';
  } catch (error) {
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
  console.log(JSON.stringify({ metric: 'dialogue-latency', event_id: String(id), status: stored.status, delivered: delivered, before_handler_ms: handlerStarted - Number(event.timestamp), handler_ms: handlerFinished - handlerStarted, persist_ms: deliveryStarted - handlerFinished, delivery_ms: Date.now() - deliveryStarted, total_ms: Date.now() - requestStarted, event_age_ms: Date.now() - Number(event.timestamp) }));
  return { id: id, status: stored.status, delivered: delivered };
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
