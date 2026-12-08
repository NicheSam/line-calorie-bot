// Webhook bookkeeping rows (WebhookInbox, ProcessedEvents) grow with every
// message and every event reads them in full, so replies slow down over time.
// Finished LINE-event rows older than this are removed once a day.
var WEBHOOK_KEEP_DAYS = 3;

// Called by the 1-minute inbox trigger; does the work at most once a day, after 03:00.
function pruneWebhookTablesDaily(config) {
  var props = PropertiesService.getScriptProperties(), today = calendarDate(config);
  if (props.getProperty('WEBHOOK_PRUNE_DATE') === today) return 'Already pruned today';
  if (Number(Utilities.formatDate(new Date(), config.timezone, 'H')) < 3) return 'Waiting for 03:00';
  var result = pruneWebhookTables(config);
  if (result.ok) props.setProperty('WEBHOOK_PRUNE_DATE', today);
  return result;
}

// Run once by hand after deploying to clean up the backlog immediately.
function pruneWebhookTablesNow() {
  var result = pruneWebhookTables(getConfig());
  console.log(stringifyJson(result));
  return result;
}

function pruneWebhookTables(config) {
  // Deleting rows shifts row numbers, so exclude every writer of these tables:
  // the inbox lease (event processing), the user lock (scheduled reports, which
  // store delivery receipts in ProcessedEvents) and the script lock (intake).
  var lease = acquireInboxLease();
  if (!lease) return { ok: false, reason: 'inbox busy' };
  var userLock = LockService.getUserLock(), scriptLock = LockService.getScriptLock();
  try {
    // The fast lane runs outside the lease; the event lock keeps it out too.
    if (!acquireEventLock(10000)) return { ok: false, reason: 'events busy' };
    if (!userLock.tryLock(1000)) return { ok: false, reason: 'report job busy' };
    try {
      if (!scriptLock.tryLock(10000)) return { ok: false, reason: 'writes busy' };
      try {
        var cutoff = Date.now() - WEBHOOK_KEEP_DAYS * 24 * 60 * 60 * 1000;
        var isOld = function (row) {
          var time = row.timestamp instanceof Date ? row.timestamp.getTime() : new Date(row.timestamp).getTime();
          return isFinite(time) && time < cutoff;
        };
        // An inbox row that is not done will be processed again; its ProcessedEvents
        // row is the proof that the work already happened, so it must stay.
        var openIds = {};
        readSheetRows('WebhookInbox', config).forEach(function (row) { if (row.status !== 'done') openIds[String(row.id)] = true; });
        var inbox = deleteSheetRowsWhere('WebhookInbox', function (row) { return row.status === 'done' && isOld(row); }, config);
        // Report receipts (ids like daily:/weekly:/refresh:) prevent duplicate pushes; keep them.
        var processed = deleteSheetRowsWhere('ProcessedEvents', function (row) {
          return String(row.id).indexOf(':') < 0 && !openIds[String(row.id)] && ['done', 'failed'].indexOf(row.status) >= 0 && isOld(row) &&
            (row.delivery_status === 'sent' || !row.result_json || row.result_json === '[]');
        }, config);
        SpreadsheetApp.flush();
        return { ok: true, webhookInboxDeleted: inbox, processedEventsDeleted: processed };
      } finally { scriptLock.releaseLock(); }
    } finally { userLock.releaseLock(); }
  } finally { releaseEventLock(); releaseInboxLease(lease); }
}

function deleteSheetRowsWhere(sheetName, shouldDelete, config) {
  var sheet = getSheetByName(sheetName, config), lastRow = sheet.getLastRow();
  // Sheets refuses to delete every non-frozen row, so the last row always stays.
  var rowNumbers = readSheetRows(sheetName, config).filter(shouldDelete)
    .map(function (row) { return row._rowNumber; }).filter(function (n) { return n < lastRow; });
  var deleted = 0;
  for (var i = rowNumbers.length - 1; i >= 0; i -= 1) {
    var end = rowNumbers[i], start = end;
    while (i > 0 && rowNumbers[i - 1] === start - 1) { i -= 1; start -= 1; }
    sheet.deleteRows(start, end - start + 1);
    deleted += end - start + 1;
  }
  return deleted;
}

// Read-only. Run in the editor before and after the update and compare the log.
// Prints table sizes and read times, recent AI durations and queue state; no
// food names, user IDs or tokens.
function diagnoseReplyLatency() {
  var config = getConfig(), lines = ['== 工作表大小與整張讀取時間 =='];
  Object.keys(SHEET_SCHEMAS).forEach(function (name) {
    var started = Date.now(), count = readSheetRows(name, config).length;
    lines.push(name + ': ' + count + ' 列, ' + (Date.now() - started) + ' ms');
  });
  var usage = readSheetRows('ApiUsage', config).filter(function (row) { return row.usage_origin === 'line'; }).slice(-60);
  var byTask = {};
  usage.forEach(function (row) {
    var item = byTask[row.task_type] = byTask[row.task_type] || { count: 0, total: 0, max: 0 };
    var ms = toNumber(row.duration_ms, 0);
    item.count += 1; item.total += ms; item.max = Math.max(item.max, ms);
  });
  lines.push('== 最近 ' + usage.length + ' 次 LINE 觸發的 Gemini 呼叫 ==');
  Object.keys(byTask).forEach(function (task) {
    var item = byTask[task];
    lines.push(task + ': ' + item.count + ' 次, 平均 ' + Math.round(item.total / item.count) + ' ms, 最長 ' + item.max + ' ms');
  });
  var inbox = readSheetRows('WebhookInbox', config);
  var lease = JSON.parse(PropertiesService.getScriptProperties().getProperty('INBOX_LEASE') || '{}');
  lines.push('== 佇列 ==');
  lines.push('pending: ' + inbox.filter(function (row) { return row.status === 'pending'; }).length +
    ', needs_review: ' + inbox.filter(function (row) { return row.status === 'needs_review'; }).length);
  lines.push('租約: ' + (lease.until > Date.now() ? '佔用中，剩 ' + Math.round((lease.until - Date.now()) / 1000) + ' 秒' : '空閒'));
  lines.push('觸發器: ' + ScriptApp.getProjectTriggers().map(function (trigger) { return trigger.getHandlerFunction(); }).join(', '));
  console.log(lines.join('\n'));
  return lines.join('\n');
}
