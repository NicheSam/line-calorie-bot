function doPost(e) {
  try {
    return jsonOutput(processDirectWebhook(e, getConfig()));
  } catch (error) {
    // Do not echo request bodies, secrets, or detailed authentication failures.
    return jsonOutput({ ok: false, error: 'Request rejected or service not initialized' });
  }
}


function doGet() {
  return ContentService.createTextOutput('LINE Calorie Tracker Apps Script is running.');
}

function setupSheets() {
  var config = getConfig();
  ensureSheets(config);
  appendDefaultFoodRulesIfEmpty(config);
  PropertiesService.getScriptProperties().setProperty('SCHEMA_VERSION', SCHEMA_VERSION);
  return 'Sheets initialized';
}

function setupLineRichMenu() {
  return setupRichMenu();
}
