const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');
function click(r, action, id, value = '', user = 'u1') {
  const e = r.textEvent('', undefined, user); e.type = 'postback'; e.postback = { data: `v2|${action}|${encodeURIComponent(id)}|${value}` }; r.dispatch(e); return e;
}
function setup(count = 1) {
  const r = runtime();
  for (let i = 0; i < count; i++) r.seed('MealLogs', r.meal('food' + i, { meal_group_id: 'meal', meal_name: 'item' + i }));
  r.c.startFavoriteSave(r.rows('MealLogs')[0], count > 1, 'Lunch', 'u1', r.config);
  click(r, 'favcommit', r.rows('FavoriteTickets')[0].id);
  return r;
}
function ticket(r) { return r.rows('FavoriteTickets').filter(x => x.kind === 'record' && x.status === 'active').at(-1); }

test('saving a favorite only saves a template; clicking it records once even across distinct webhook events', () => {
  const r = setup(); assert.equal(r.rows('FavoriteMeals').length, 1); assert.equal(r.rows('MealLogs').length, 1);
  const t = ticket(r); click(r, 'favrecord', t.id); click(r, 'favrecord', t.id);
  assert.equal(r.rows('MealLogs').length, 2);
  const food = r.rows('MealLogs')[1]; assert.equal(food.source_type, 'favorite'); assert.equal(food.ai_calories, 500);
  assert.equal(food.favorite_version, 1); assert.equal(JSON.parse(food.favorite_snapshot).name, 'Lunch');
  assert.equal(r.rows('FavoriteMeals')[0].usage_count, 1);
});

test('a package keeps food rows separate but groups them into the existing meal', () => {
  const r = setup(3); const t = ticket(r); click(r, 'favrecord', t.id);
  assert.equal(r.rows('MealLogs').length, 6);
  assert.equal(r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config).mealCount, 1);
  r.dispatch(r.textEvent('\u5fa9\u539f'));
  assert.equal(r.rows('MealLogs').filter(x => x.status === 'active').length, 3);
  click(r, 'favrecord', t.id); assert.equal(r.rows('MealLogs').length, 6);
});

test('portion and component adjustment do not change the template', () => {
  const r = setup(2); const template = r.rows('FavoriteMeals')[0].items_json;
  click(r, 'favtoggle', ticket(r).id, 1); const t = ticket(r);
  click(r, 'favquantity', t.id); r.dispatch(r.textEvent('2'));
  click(r, 'favrecord', ticket(r).id);
  assert.equal(r.rows('MealLogs').length, 3); assert.equal(r.rows('MealLogs')[2].ai_calories, 1000);
  assert.equal(r.rows('FavoriteMeals')[0].items_json, template);
});

test('stale or disabled template cards do not record using changed values', () => {
  const r = setup(), t = ticket(r), f = r.rows('FavoriteMeals')[0];
  click(r, 'favdisable', f.id, f.version); click(r, 'favrecord', t.id);
  assert.equal(r.rows('MealLogs').length, 1);
  const disabled = r.rows('FavoriteMeals')[0]; click(r, 'favrestore', disabled.id, disabled.version);
  click(r, 'favrecord', t.id); assert.equal(r.rows('MealLogs').length, 1);
});

test('favorites and action tickets are scoped to the owner', () => {
  const r = setup(), t = ticket(r), f = r.rows('FavoriteMeals')[0];
  click(r, 'favrecord', t.id, '', 'u2'); click(r, 'favdisable', f.id, f.version, 'u2');
  assert.equal(r.rows('MealLogs').length, 1); assert.equal(r.rows('FavoriteMeals')[0].status, 'active');
  assert.equal(r.c.activeFavorites('u2', r.config).length, 0);
});

test('save preview detects source changes and duplicate names require an explicit replacement', () => {
  const r = setup(); r.c.startFavoriteSave(r.rows('MealLogs')[0], false, 'Lunch', 'u1', r.config);
  const draft = r.rows('FavoriteTickets').filter(x => x.kind === 'save' && x.status === 'active').at(-1);
  click(r, 'favcommit', draft.id); assert.equal(r.rows('FavoriteMeals').length, 1);
  click(r, 'favreplace', draft.id); assert.equal(r.rows('FavoriteMeals').length, 1); assert.equal(r.rows('FavoriteMeals')[0].version, 2);
  r.c.startFavoriteSave(r.rows('MealLogs')[0], false, 'Changed', 'u1', r.config);
  const stale = r.rows('FavoriteTickets').filter(x => x.kind === 'save' && x.status === 'active').at(-1);
  const food = r.rows('MealLogs')[0]; food.version++; r.c.writeRecord('MealLogs', food, r.config);
  click(r, 'favcommit', stale.id); assert.equal(r.rows('FavoriteMeals').length, 1);
});

test('template edits keep historical snapshots unchanged', () => {
  const r = setup(); click(r, 'favrecord', ticket(r).id);
  const historical = JSON.stringify(r.rows('MealLogs')[1]), f = r.rows('FavoriteMeals')[0];
  click(r, 'favnutrition', f.id, f.version); r.dispatch(r.textEvent('1 600 40 50 20'));
  const draft = r.rows('FavoriteTickets').filter(x => x.kind === 'save' && x.status === 'active').at(-1);
  click(r, 'favcommit', draft.id);
  assert.equal(JSON.parse(r.rows('FavoriteMeals')[0].items_json)[0].calories, 600);
  assert.equal(JSON.stringify(r.rows('MealLogs')[1]), historical);
});

test('natural language uses stored nutrition instead of a new AI estimate', () => {
  const r = setup(); const f = r.rows('FavoriteMeals')[0];
  r.ai({ intent: 'favorite_record', confidence: 'high', favorite_id: f.id, quantity: 2, reply: '', calories: 999 });
  const e = r.textEvent('Record two Lunch portions'); r.dispatch(e); r.dispatch(e);
  assert.equal(r.rows('MealLogs').length, 2); assert.equal(r.rows('MealLogs')[1].ai_calories, 1000);
  assert.equal(new Set(r.rows('FavoriteTickets').map(x => x.id)).size, r.rows('FavoriteTickets').length);
});

test('cancel exits input mode and pressing an old adjusted card cannot record', () => {
  const r = setup(); const old = ticket(r); click(r, 'favadjust', old.id); click(r, 'favrecord', old.id);
  assert.equal(r.rows('MealLogs').length, 1);
  click(r, 'favquantity', ticket(r).id); r.dispatch(r.textEvent('\u53d6\u6d88'));
  assert.equal(r.c.getConversationState('u1', r.config).favoriteInput, undefined);
});

test('recording respects explicit nutrition dates and expired tickets reject without mutation', () => {
  const r = setup(); const f = r.rows('FavoriteMeals')[0];
  const t = r.c.newFavoriteTicket('u1', 'record', { favorite_id: f.id, version: f.version, selection: [1], date: '2026-09-18' }, r.config);
  click(r, 'favrecord', t.id); assert.equal(r.rows('MealLogs')[1].date, '2026-09-18');
  const old = ticket(r); old.expires_at = '2000-01-01'; r.c.writeRecord('FavoriteTickets', old, r.config);
  click(r, 'favrecord', old.id); assert.equal(r.rows('MealLogs').length, 2);
});

function postbacks(node, out = []) {
  if (Array.isArray(node)) node.forEach(x => postbacks(x, out));
  else if (node && typeof node === 'object') { if (node.type === 'postback') out.push(node.data); Object.values(node).forEach(x => postbacks(x, out)); }
  return out;
}

test('search lists every match, continuation keeps its filter, and portion edits require valid positive totals', () => {
  const r = setup(), f = r.rows('FavoriteMeals')[0];
  for (let i = 0; i < 7; i++) r.seed('FavoriteMeals', { ...f, id: 'extra' + i, name: 'Soup ' + i });
  const list = r.c.favoriteListMessage('u1', r.config, 0, 'Soup'), text = JSON.stringify(list);
  for (let i = 0; i < 7; i++) assert.ok(text.includes('Soup ' + i));
  assert.ok(!text.includes('"Lunch"'));
  assert.ok(list.at(-1).quickReply.items.some(x => x.action.data.includes('favlist')));
  for (let i = 7; i < 400; i++) r.seed('FavoriteMeals', { ...f, id: 'extra' + i, name: 'Soup ' + i });
  const long = r.c.favoriteListMessage('u1', r.config, 0, 'Soup');
  const next = r.rows('FavoriteTickets').find(x => x.kind === 'page');
  assert.equal(JSON.parse(next.payload_json).query, 'soup');
  assert.ok(postbacks(long).some(x => x.includes(next.id)));
  assert.throws(() => r.c.favoriteSelection(f, -1, []));
  assert.throws(() => r.c.favoriteSelection(f, 1, ['missing']));
});

test('long Chinese search queries stay within LINE postback limits', () => {
  const r = setup(), f = r.rows('FavoriteMeals')[0], name = '\u725b'.repeat(60);
  for (let i = 0; i < 6; i++) r.seed('FavoriteMeals', { ...f, id: 'long' + i, name });
  const data = postbacks(r.c.favoriteListMessage('u1', r.config, 0, name));
  assert.ok(data.length > 6); assert.ok(data.every(x => x.length <= 300));
});
