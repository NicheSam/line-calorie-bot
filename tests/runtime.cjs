const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..', 'apps-script');
function runtime() {
  const db = {}, columns = {}, requests = [], properties = {
    LINE_CHANNEL_SECRET: 'line-test-secret', LINE_CHANNEL_ACCESS_TOKEN: 'test-token', GEMINI_API_KEY: 'test-key',
    SHEET_ID: 'test-sheet', DRIVE_ROOT_FOLDER_ID: 'test-drive', TIMEZONE: 'Asia/Taipei'
  };
  const formatDate = (date, zone, format) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date).map(p => [p.type, p.value]));
    const iso = `${parts.year}-${parts.month}-${parts.day}`;
    if (format === 'yyyy-MM-dd') return iso;
    if (format === 'yyyy') return parts.year;
    if (format === 'MM') return parts.month;
    if (format === 'yyyyMMdd_HHmmss') return iso.replaceAll('-', '') + '_' + parts.hour + parts.minute + parts.second;
    return iso + 'T' + parts.hour + ':' + parts.minute + ':' + parts.second + '+08:00';
  };
  const sheet = name => ({
    getMaxColumns: () => columns[name] || 26,
    insertColumnsAfter: (after, count) => { columns[name] = (columns[name] || 26) + count; },
    getDataRange: () => ({ getValues: () => structuredClone(db[name] || []) }),
    getLastRow: () => db[name].length,
    getRange: (row, col, height = 1, width = 1) => {
      if (col + width - 1 > (columns[name] || 26)) throw Error('Range exceeds sheet columns');
      return ({
      getValues: () => Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => db[name]?.[row - 1 + r]?.[col - 1 + c] ?? '')),
      setValue: value => { db[name][row - 1] ??= []; db[name][row - 1][col - 1] = value; },
      setValues: values => values.forEach((line, r) => { db[name][row - 1 + r] ??= []; line.forEach((value, c) => db[name][row - 1 + r][col - 1 + c] = value); })
    }); },
    appendRow: values => db[name].push(structuredClone(values)),
    deleteRow: row => db[name].splice(row - 1, 1)
  });
  const spreadsheet = { getSheetByName: name => db[name] ? sheet(name) : null, insertSheet: name => { db[name] = []; return sheet(name); } };
  const responses = [], lineResponses = [], driveFiles = new Map();
  const locks = { script: false, user: false };
  const lock = kind => ({ tryLock: () => { if (locks[kind]) return false; locks[kind] = true; return true; },
    waitLock: () => { if (locks[kind]) throw new Error('Lock timeout'); locks[kind] = true; }, releaseLock: () => locks[kind] = false });
  const c = vm.createContext({ console, Date, JSON, Math, Number, String, Object, Array, Boolean, isFinite,
    Utilities: { formatDate, getUuid: () => crypto.randomUUID(), sleep() {}, DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (algorithm, value) => [...crypto.createHash(algorithm).update(value).digest()],
      computeHmacSha256Signature: (value, secret) => [...crypto.createHmac('sha256', secret).update(value).digest()],
      base64Encode: value => Buffer.from(value).toString('base64') },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => properties[key] ?? null, setProperty: (key, value) => properties[key] = value }) },
    SpreadsheetApp: { openById: () => spreadsheet, flush() {} },
    LockService: { getScriptLock: () => lock('script'), getUserLock: () => lock('user') },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    DriveApp: { getFileById: id => ({ getName: () => id + '.md', getBlob: () => ({ getDataAsString: () => driveFiles.get(id) }), setTrashed() {} }) },
    UrlFetchApp: { fetch: (url, options) => {
      requests.push({ url, options });
      const result = url.includes('generativelanguage') ? responses.shift() :
        url.includes('/message/reply') || url.includes('/message/push') ? (lineResponses.shift() || { status: 200, json: {} }) : { status: 200, json: {} };
      if (!result) throw Error('No mock response');
      if (result.throw) throw Error(result.throw);
      return { getResponseCode: () => result.status || 200, getContentText: () => JSON.stringify(result.json || {}), getBlob: () => ({ getBytes: () => [1, 2], getContentType: () => 'image/jpeg' }) };
    } }
  });
  fs.readdirSync(root).filter(f => f.endsWith('.gs')).forEach(f => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), c, { filename: f }));
  const config = c.getConfig();
  c.ensureSheets(config); properties.SCHEMA_VERSION = c.SCHEMA_VERSION;
  const savePhoto = () => ({ fileId: crypto.randomUUID(), driveUrl: 'https://drive.test/photo' });
  c.saveFoodPhotoToDrive = c.saveNutritionLabelPhotoToDrive = c.saveBodyMetricPhotoToDrive = savePhoto;
  ['saveDailyMemoryMarkdown', 'saveWeeklyMemoryMarkdown', 'saveCorrectionLearningMarkdown'].forEach(name => c[name] = markdown => {
    const id = crypto.randomUUID(); driveFiles.set(id, markdown); return { fileId: id, fileName: id + '.md', driveUrl: 'https://drive.test/' + id };
  });
  const seed = (table, row) => c.appendRowObject(table, row, config);
  const rows = table => c.readSheetRows(table, config);
  const textEvent = (text, id = crypto.randomUUID(), user = 'u1') => ({ type: 'message', webhookEventId: id, timestamp: Date.now(), replyToken: 'reply', source: { userId: user, type: 'user' }, message: { id, type: 'text', text } });
  const dispatch = event => {
    const body = JSON.stringify({ events: [event] });
    return c.processDirectWebhook({ parameter: { key: c.directWebhookKey(config) }, postData: { contents: body } }, config);
  };
  const ai = value => responses.push({ json: { candidates: [{ content: { parts: [{ text: typeof value === 'string' ? value : JSON.stringify(value) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 10 } } });
  const meal = (id, extra = {}) => ({ id, user_id: 'u1', date: c.todayDate(config), timestamp: new Date().toISOString(), meal_name: id, ai_calories: 500, corrected_calories: '', protein_g: 30, carbs_g: 50, fat_g: 20, status: 'active', version: 1, ...extra });
  return { c, config, db, rows, seed, requests, responses, lineResponses, textEvent, dispatch, ai, meal, properties };
}
module.exports = { runtime, root };
