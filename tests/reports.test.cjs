const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');

test('nutrition day changes at 04:00, including Monday and month rollover', () => {
  const r = runtime();
  for (const [time, expected] of [
    ['2026-09-21T03:59:59+08:00', '2026-09-20'], ['2026-09-21T04:00:00+08:00', '2026-09-21'],
    ['2026-10-01T01:00:00+08:00', '2026-09-30'], ['2027-01-01T00:01:00+08:00', '2026-12-31']
  ]) assert.equal(r.c.eventDate(Date.parse(time), r.config), expected);
  assert.equal(r.c.calendarDate(r.config, Date.parse('2026-10-01T01:00:00+08:00')), '2026-10-01');
  assert.equal(r.c.getWeekRange('2026-09-20', r.config).startDate, '2026-09-14');
});

test('food uploads may share a meal across midnight but not across 04:00', () => {
  const r = runtime();
  const add = (id, time) => r.c.appendMealLog(r.meal(id, { timestamp: time, date: r.c.eventDate(Date.parse(time), r.config) }), r.config);
  add('A', '2026-09-20T23:50:00+08:00'); add('B', '2026-09-21T00:10:00+08:00');
  add('C', '2026-09-21T03:50:00+08:00'); add('D', '2026-09-21T04:10:00+08:00');
  const rows = r.rows('MealLogs');
  assert.equal(rows[0].meal_group_id, rows[1].meal_group_id);
  assert.notEqual(rows[2].meal_group_id, rows[3].meal_group_id);
});

test('weekly facts use active owned food rows and never divide missing days as zero', () => {
  const r = runtime();
  r.seed('MealLogs', r.meal('A', { date: '2026-09-14', ai_calories: 1000, corrected_calories: 600 }));
  r.seed('MealLogs', r.meal('B', { date: '2026-09-15', ai_calories: 800 }));
  r.seed('MealLogs', r.meal('deleted', { date: '2026-09-15', status: 'deleted' }));
  r.seed('MealLogs', r.meal('other', { date: '2026-09-15', user_id: 'u2' }));
  r.seed('DailySummary', { user_id: 'u1', date: '2026-09-14', total_calories: 9999 });
  const facts = r.c.reportFacts('u1', '2026-09-14', '2026-09-20', r.config);
  assert.equal(facts.calories, 1400); assert.equal(facts.averageCalories, 700);
  assert.equal(facts.loggedDays, 2); assert.equal(facts.missingDays, 5);
  assert.equal(r.c.reportFacts('u3', '2026-09-14', '2026-09-20', r.config).averageCalories, null);
});

test('scheduler gates before 04:00 and runs daily then weekly only once on Monday', () => {
  const r = runtime(); const calls = [];
  r.c.runDailyMemoryJob = () => { calls.push('daily'); return true; };
  r.c.runWeeklyMemoryJob = () => { calls.push('weekly'); return true; };
  r.c.runDueReports(r.config, Date.parse('2026-09-21T03:59:00+08:00'));
  assert.equal(calls.length, 0);
  r.c.runDueReports(r.config, Date.parse('2026-09-21T04:01:00+08:00'));
  r.c.runDueReports(r.config, Date.parse('2026-09-21T04:06:00+08:00'));
  assert.deepEqual(calls, ['daily', 'weekly']);
  r.c.runDueReports(r.config, Date.parse('2026-09-22T04:01:00+08:00'));
  assert.deepEqual(calls, ['daily', 'weekly', 'daily']);
});

test('weekly failure retries do not regenerate daily and are bounded', () => {
  const r = runtime(); let daily = 0, weekly = 0;
  r.c.runDailyMemoryJob = () => { daily++; return true; };
  r.c.runWeeklyMemoryJob = () => { weekly++; return false; };
  for (let i = 0; i < 5; i++) r.c.runDueReports(r.config, Date.parse('2026-09-21T04:01:00+08:00') + i * 300000);
  assert.equal(daily, 1); assert.equal(weekly, 3);
});

test('scheduler waits for pending uploads without spending retries', () => {
  const r = runtime(); let count = 0;
  r.c.runDailyMemoryJob = () => { count++; return true; };
  r.seed('WebhookInbox', { id: 'photo', status: 'pending' });
  r.c.runDueReports(r.config, Date.parse('2026-09-22T04:01:00+08:00'));
  assert.equal(count, 0); assert.equal(JSON.parse(r.properties.REPORT_SCHEDULE_STATE).attempts, 0);
});

test('daily report card delivery retries reuse the receipt without duplicate sending', () => {
  const r = runtime(); r.seed('MealLogs', r.meal('A'));
  r.ai('## Insight\nTest insight\n## Action\nTest action');
  const memory = r.c.generateDailyMemory('u1', r.c.todayDate(r.config), r.config);
  r.c.deliverDailyMemoryOnce('u1', memory, r.config); r.c.deliverDailyMemoryOnce('u1', memory, r.config);
  const requests = r.requests.filter(x => x.url.endsWith('/push'));
  assert.equal(requests.length, 1);
  const card = JSON.parse(requests[0].options.payload).messages[0];
  assert.equal(card.type, 'flex'); assert.ok(JSON.stringify(card).includes('Test action'));
  assert.equal(card.contents.footer.contents[0].action.uri, memory.file.driveUrl);
});

test('installing the scheduler before 04:00 keeps the upcoming cutoff and other triggers', () => {
  const r = runtime(), removed = [], created = [];
  const handlers = ['scheduledDailyMemoryJob', 'scheduledWeeklyMemoryJob', 'processWebhookInbox'];
  r.c.todayDate = () => '2026-09-20';
  r.c.calendarDate = () => '2026-09-21';
  r.c.ScriptApp = {
    getProjectTriggers: () => handlers.map(name => ({ getHandlerFunction: () => name })),
    deleteTrigger: trigger => removed.push(trigger.getHandlerFunction()),
    newTrigger: name => ({ timeBased: () => ({ everyMinutes: minutes => ({ create: () => created.push({ name, minutes }) }) }) })
  };
  r.c.setupDailyMemoryTrigger();
  assert.deepEqual(removed, handlers.slice(0, 2));
  assert.deepEqual(created, [{ name: 'scheduledDailyMemoryJob', minutes: 5 }]);
  const calls = [];
  r.c.calendarDate = () => '2026-09-21'; r.c.eventDate = () => '2026-09-21';
  r.c.runDailyMemoryJob = () => { calls.push('daily'); return true; };
  r.c.runWeeklyMemoryJob = () => { calls.push('weekly'); return true; };
  r.c.runDueReports(r.config, Date.parse('2026-09-21T04:01:00+08:00'));
  assert.deepEqual(calls, ['daily', 'weekly']);
});

test('weekly comparison requires four logged days in both weeks', () => {
  const r = runtime();
  const facts = r.c.reportFacts('u1', '2026-09-14', '2026-09-20', r.config);
  Object.assign(facts, { loggedDays: 4, averageCalories: 1500, averageProtein: 80,
    previous: { loggedDays: 3, averageCalories: 1300, averageProtein: 70 } });
  assert.ok(!r.c.buildReportFactsMarkdown(facts, true).includes('+200'));
  facts.previous.loggedDays = 4;
  assert.ok(r.c.buildReportFactsMarkdown(facts, true).includes('+200'));
});
