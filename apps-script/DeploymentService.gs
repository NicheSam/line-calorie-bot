// Set DIRECT_WEB_APP_URL to the existing versioned /exec deployment URL first.
// This function does not print the endpoint key or LINE access token.
function activateDirectWebhook() {
  var config = getConfig();
  var base = getRequiredProperty('DIRECT_WEB_APP_URL');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(base)) throw new Error('Invalid Apps Script deployment URL');
  var endpoint = base + '?key=' + encodeURIComponent(directWebhookKey(config));
  var options = { method: 'put', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + config.lineChannelAccessToken }, payload: stringifyJson({ endpoint: endpoint }) };
  var response = UrlFetchApp.fetch('https://api.line.me/v2/bot/channel/webhook/endpoint', options);
  if (response.getResponseCode() !== 200) throw new Error('LINE webhook update failed: ' + response.getResponseCode());
  var verify = UrlFetchApp.fetch('https://api.line.me/v2/bot/channel/webhook/endpoint', {
    headers: options.headers, muteHttpExceptions: true
  });
  if (verify.getResponseCode() !== 200 || JSON.parse(verify.getContentText()).endpoint !== endpoint) throw new Error('LINE endpoint verification failed');
  console.log('LINE webhook endpoint updated and verified. Endpoint key is hidden.');
}

// Sends no user messages and creates no food/body records.
function verifyDirectWebhookDeployment() {
  var config = getConfig();
  var base = getRequiredProperty('DIRECT_WEB_APP_URL');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(base)) throw new Error('Invalid Apps Script deployment URL');
  var endpoint = base + '?key=' + encodeURIComponent(directWebhookKey(config));
  var response;
  try {
    response = UrlFetchApp.fetch(endpoint, { method: 'post', contentType: 'application/json',
      payload: '{"events":[]}', muteHttpExceptions: true });
  } catch (error) { throw new Error('Deployment connection failed; endpoint key hidden.'); }
  var result;
  try { result = JSON.parse(response.getContentText()); } catch (error) { result = {}; }
  if (response.getResponseCode() !== 200 || result.ok !== true) throw new Error('Deployment empty-event verification failed: HTTP ' + response.getResponseCode());
  var settings = UrlFetchApp.fetch('https://api.line.me/v2/bot/channel/webhook/endpoint', {
    headers: { Authorization: 'Bearer ' + config.lineChannelAccessToken }, muteHttpExceptions: true
  });
  if (settings.getResponseCode() !== 200) throw new Error('LINE settings check failed');
  var status = JSON.parse(settings.getContentText());
  if (status.endpoint !== endpoint || status.active !== true) throw new Error('LINE webhook URL mismatch or webhook disabled');
  console.log('PASS: deployed empty-event request accepted; LINE webhook active and URL matched.');
}

// Manual smoke test: synthetic text only, no LINE message or nutrition record.
function verifyConfiguredAiModel() {
  var config = getConfig();
  var models = ['conversation', 'vision', 'coach', 'weekly'].map(function (task) { return modelForTask(task, config); });
  if (models.some(function (model) { return model !== 'gemini-3.5-flash-lite'; })) throw new Error('AI model settings do not all match');
  var result = callJsonTask('conversation', 'Return JSON with status set to ok.', config, null,
    { type: 'object', properties: { status: { type: 'string', enum: ['ok'] } }, required: ['status'] });
  if (result.status !== 'ok') throw new Error('AI structured response verification failed');
  console.log('PASS: all four AI roles use gemini-3.5-flash-lite; live structured response verified.');
}
