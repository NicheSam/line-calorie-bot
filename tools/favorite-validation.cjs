// Export actual UI builders from the isolated test runtime; no network or production data.
const fs = require('node:fs');
const path = require('node:path');
const { runtime } = require('../tests/runtime.cjs');
const r = runtime();
for (let i = 0; i < 10; i++) r.seed('MealLogs', r.meal('food' + i, { meal_group_id: 'g', meal_name: 'Test food ' + (i + 1) }));
const cards = [r.c.startFavoriteSave(r.rows('MealLogs')[0], true, 'Test package', 'u1', r.config)];
const draft = r.rows('FavoriteTickets')[0];
const saved = r.c.commitFavoriteSave(draft, false, r.config);
cards.push(r.c.favoriteRecordCard(saved, 'u1', r.config));
const ticket = r.rows('FavoriteTickets').find(x => x.kind === 'record');
cards.push(r.c.favoriteAdjustCard(ticket, r.config));
cards.push(r.c.favoriteListMessage('u1', r.config, 0));
cards.push(r.c.buildRecordedFoodMessage(r.rows('MealLogs')[0], r.c.calculateDailySummary('u1', r.c.todayDate(r.config), r.config), 'Test'));
fs.mkdirSync(path.join(__dirname, '../exports'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '../exports/favorite-validation.json'), JSON.stringify(cards), 'utf8');
