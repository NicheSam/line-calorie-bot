function modelForTask(task, config) {
  if (/image|vision|estimate_meal|nutrition_label|body_metric/.test(task)) return config.visionModel || config.geminiModel;
  if (/coach/.test(task)) return config.coachModel || config.geminiModel;
  if (/memory|weekly|learning/.test(task)) return config.reportModel || config.geminiModel;
  return config.chatModel || config.geminiModel;
}

function callMeteredGemini(input, config) {
  var task = input.taskType || (input.blob ? 'vision' : 'conversation');
  var model = modelForTask(task, config);
  var prices = config.modelPrices[model];
  if (!prices || !isFinite(prices.input) || !isFinite(prices.output) || prices.input < 0 || prices.output < 0) throw new Error('請先設定此模型的計費單價。');
  var parts = [{ text: input.prompt }];
  if (input.blob) parts.push({ inlineData: { mimeType: input.blob.getContentType() || 'image/jpeg', data: Utilities.base64Encode(input.blob.getBytes()) } });
  var payload = { contents: [{ role: 'user', parts: parts }], generationConfig: {
    temperature: 0.2, responseMimeType: input.responseMimeType || 'application/json', maxOutputTokens: input.maxOutputTokens || 2048
  } };
  if (input.schema) payload.generationConfig.responseJsonSchema = input.schema;
  var month = calendarDate(config).slice(0, 7);
  var attempts = Math.min(2, Math.max(1, input.maxAttempts || 2));
  for (var attempt = 1; attempt <= attempts; attempt += 1) {
    var used = readSheetRows('ApiUsage', config).filter(function (row) { return normalizeSheetDate(row.timestamp, config).slice(0, 7) === month; })
      .reduce(function (sum, row) { return sum + Math.max(toNumber(row.estimated_cost_usd, 0), toNumber(row.reserved_cost_usd, 0)); }, 0);
    // A conservative reservation also covers requests whose usage response is lost.
    var reservation = Math.max(0.01, (String(input.prompt).length * prices.input + payload.generationConfig.maxOutputTokens * prices.output + (input.blob ? 20000 * prices.input : 0)) / 1000000);
    if (used + reservation > config.monthlyAiBudgetUsd) throw new Error('本月 AI 預算已達上限；今日查詢、刪除與復原仍可使用。');
    var id = createUuid();
    appendApiUsage({ attempt_id: id, timestamp: nowIso(config), model: model, task_type: task,
      line_message_id: ACTIVE_EVENT ? ACTIVE_EVENT.id : '', reserved_cost_usd: reservation, success: false, error: 'in_flight',
      usage_origin: config.validationRun ? 'test' : ACTIVE_EVENT ? 'line' : /memory|weekly/.test(task) ? 'report' : 'manual' }, config);
    var start = Date.now(), response, status = 0, parsed, failure = '';
    try {
      response = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
        method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': config.geminiApiKey },
        payload: stringifyJson(payload), muteHttpExceptions: true
      });
      status = response.getResponseCode();
      if (status >= 200 && status < 300) parsed = JSON.parse(response.getContentText());
      else failure = 'Gemini HTTP ' + status;
    } catch (error) { failure = 'Gemini transport or JSON failure'; }
    var usage = parsed && parsed.usageMetadata || {};
    var row = readSheetRows('ApiUsage', config).filter(function (item) { return item.attempt_id === id; })[0];
    row.duration_ms = Date.now() - start;
    row.input_tokens = usage.promptTokenCount || 0;
    row.output_tokens = usage.candidatesTokenCount || 0;
    row.thinking_tokens = usage.thoughtsTokenCount || 0;
    row.estimated_cost_usd = (row.input_tokens * prices.input + (row.output_tokens + row.thinking_tokens) * prices.output) / 1000000;
    row.http_status = status;
    row.reserved_cost_usd = parsed && parsed.usageMetadata || [400, 401, 403, 404, 422].indexOf(status) >= 0 ? 0 : reservation;
    row.success = parsed ? 'TRUE' : 'FALSE'; row.error = failure;
    writeRecord('ApiUsage', row, config);
    if (parsed) return parsed;
    if (attempt < attempts && isRetryableGeminiStatus(status)) Utilities.sleep(geminiRetryDelayMs(attempt));
    else throw new Error('AI 暫時無法完成這次請求，請稍後再試。');
  }
}

function callJsonTask(task, prompt, config, blob, schema) {
  return extractJsonObject(getGeminiText(callGeminiGenerateContent({ taskType: task, prompt: prompt, blob: blob,
    responseMimeType: 'application/json', schema: schema, maxOutputTokens: 4096 }, config)));
}
