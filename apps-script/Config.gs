var CONFIG_PROPERTY_KEYS = {
  LINE_CHANNEL_SECRET: 'LINE_CHANNEL_SECRET',
  LINE_CHANNEL_ACCESS_TOKEN: 'LINE_CHANNEL_ACCESS_TOKEN',
  GEMINI_API_KEY: 'GEMINI_API_KEY',
  SHEET_ID: 'SHEET_ID',
  DRIVE_ROOT_FOLDER_ID: 'DRIVE_ROOT_FOLDER_ID',
  TIMEZONE: 'TIMEZONE',
  GEMINI_MODEL: 'GEMINI_MODEL',
  DEFAULT_TARGET_CALORIES: 'DEFAULT_TARGET_CALORIES',
  DEFAULT_PROTEIN_TARGET_G: 'DEFAULT_PROTEIN_TARGET_G',
  RICH_MENU_IMAGE_FILE_ID: 'RICH_MENU_IMAGE_FILE_ID'
};

function getConfig() {
  return {
    lineChannelSecret: getRequiredProperty(CONFIG_PROPERTY_KEYS.LINE_CHANNEL_SECRET),
    lineChannelAccessToken: getRequiredProperty(CONFIG_PROPERTY_KEYS.LINE_CHANNEL_ACCESS_TOKEN),
    geminiApiKey: getRequiredProperty(CONFIG_PROPERTY_KEYS.GEMINI_API_KEY),
    sheetId: getRequiredProperty(CONFIG_PROPERTY_KEYS.SHEET_ID),
    driveRootFolderId: getRequiredProperty(CONFIG_PROPERTY_KEYS.DRIVE_ROOT_FOLDER_ID),
    timezone: getOptionalProperty(CONFIG_PROPERTY_KEYS.TIMEZONE, 'Asia/Taipei'),
    geminiModel: getOptionalProperty(CONFIG_PROPERTY_KEYS.GEMINI_MODEL, 'gemini-3.1-flash-lite'),
    defaultTargetCalories: Number(getOptionalProperty(CONFIG_PROPERTY_KEYS.DEFAULT_TARGET_CALORIES, '2100')),
    defaultProteinTargetG: Number(getOptionalProperty(CONFIG_PROPERTY_KEYS.DEFAULT_PROTEIN_TARGET_G, '130')),
    richMenuImageFileId: getOptionalProperty(CONFIG_PROPERTY_KEYS.RICH_MENU_IMAGE_FILE_ID, ''),
    allowedUserIds: getOptionalProperty('ALLOWED_USER_IDS', '').split(',').map(function (id) { return id.trim(); }).filter(Boolean),
    chatModel: getOptionalProperty('GEMINI_CHAT_MODEL', getOptionalProperty('GEMINI_MODEL', 'gemini-3.1-flash-lite')),
    visionModel: getOptionalProperty('GEMINI_VISION_MODEL', getOptionalProperty('GEMINI_MODEL', 'gemini-3.1-flash-lite')),
    coachModel: getOptionalProperty('GEMINI_COACH_MODEL', getOptionalProperty('GEMINI_MODEL', 'gemini-3.1-flash-lite')),
    reportModel: getOptionalProperty('GEMINI_REPORT_MODEL', getOptionalProperty('GEMINI_MODEL', 'gemini-3.1-flash-lite')),
    monthlyAiBudgetUsd: positiveConfigNumber('MONTHLY_AI_BUDGET_USD', 5),
    mealWindowMinutes: positiveConfigNumber('MEAL_WINDOW_MINUTES', 90),
    contextMinutes: positiveConfigNumber('CONTEXT_MINUTES', 120),
    modelPrices: JSON.parse(getOptionalProperty('GEMINI_MODEL_PRICES_JSON', '{"gemini-3.1-flash-lite":{"input":0.25,"output":1.5}}'))
  };
}

function positiveConfigNumber(name, fallback) {
  var value = Number(getOptionalProperty(name, String(fallback)));
  if (!isFinite(value) || value <= 0) throw new Error('Invalid positive configuration: ' + name);
  return value;
}

function getRequiredProperty(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);

  if (!value) {
    throw new Error('Missing required Script Property: ' + name);
  }

  return value;
}

function getOptionalProperty(name, fallback) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  return value || fallback;
}
