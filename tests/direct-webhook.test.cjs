const test = require('node:test');
const assert = require('node:assert/strict');
const { runtime } = require('./runtime.cjs');

test('busy processor persists consecutive messages and drains them once later', () => {
  const r = runtime(); const processing = r.c.acquireInboxLease(); assert.ok(processing);
  const events = ['75', '74', '73', '72'].map(n => r.textEvent('\u9ad4\u91cd' + n));
  for (const event of events) assert.equal(r.dispatch(event).queued, true);
  r.dispatch(events[0]);
  assert.equal(r.rows('WebhookInbox').length, 4); assert.equal(r.rows('BodyMetrics').length, 0);
  r.c.releaseInboxLease(processing); r.c.scheduledWebhookInboxJob();
  assert.equal(r.rows('BodyMetrics').length, 4); // one drain keeps taking queued rows, oldest first
  r.c.scheduledWebhookInboxJob(); r.c.scheduledWebhookInboxJob();
  assert.deepEqual(r.rows('BodyMetrics').map(x => x.weight_kg), [75, 74, 73, 72]);
  assert.ok(r.rows('WebhookInbox').every(x => x.status === 'done' && x.event_json === ''));
});

test('scheduled retry resends a saved reply without repeating a body write', () => {
  const r = runtime(); r.lineResponses.push({ status: 500 }, { status: 500 });
  r.dispatch(r.textEvent('\u9ad4\u91cd75'));
  assert.equal(r.rows('WebhookInbox')[0].status, 'pending'); assert.equal(r.rows('BodyMetrics').length, 1);
  r.c.scheduledWebhookInboxJob();
  assert.equal(r.rows('WebhookInbox')[0].status, 'done'); assert.equal(r.rows('BodyMetrics').length, 1);
});

test('delivery failures stop retrying automatically after five attempts', () => {
  const r = runtime(); for (let i = 0; i < 10; i++) r.lineResponses.push({ status: 500 });
  r.dispatch(r.textEvent('\u9ad4\u91cd75'));
  for (let i = 0; i < 8; i++) r.c.scheduledWebhookInboxJob();
  assert.equal(r.rows('WebhookInbox')[0].status, 'needs_review'); assert.equal(r.rows('WebhookInbox')[0].attempts, 5);
  assert.equal(r.rows('BodyMetrics').length, 1);
});

test('keyed empty LINE verification request creates no records or model calls', () => {
  const r = runtime(); const response = r.c.doPost({ parameter: { key: r.c.directWebhookKey(r.config) }, postData: { contents: JSON.stringify({ events: [] }) } });
  assert.equal(JSON.parse(response.text).ok, true); assert.equal(r.rows('WebhookInbox').length, 0); assert.equal(r.requests.length, 0);
});

test('authentication and schema checks happen before inbox writes', () => {
  const r = runtime();
  const body = JSON.stringify({ events: [r.textEvent('\u9ad4\u91cd75')] });
  for (const key of ['', 'wrong', r.config.lineChannelSecret]) {
    assert.equal(JSON.parse(r.c.doPost({ parameter: { key }, postData: { contents: body } }).text).ok, false);
  }
  r.properties.SCHEMA_VERSION = 'older';
  assert.equal(JSON.parse(r.c.doPost({ parameter: { key: r.c.directWebhookKey(r.config) }, postData: { contents: body } }).text).ok, false);
  assert.equal(r.rows('WebhookInbox').length, 0); assert.equal(r.rows('BodyMetrics').length, 0); assert.equal(r.requests.length, 0);
});

test('oversized event is rejected before storing it in a Sheets cell', () => {
  const r = runtime(); assert.throws(() => r.dispatch(r.textEvent('x'.repeat(45001))));
  assert.equal(r.rows('WebhookInbox').length, 0);
});

test('interrupted jobs cannot bypass the persisted retry limit', () => {
  const r = runtime(); const event = r.textEvent('\u9ad4\u91cd75');
  r.seed('WebhookInbox', { id: event.webhookEventId, user_id: 'u1', status: 'pending', attempts: 5, event_json: JSON.stringify(event) });
  r.c.scheduledWebhookInboxJob();
  assert.equal(r.rows('WebhookInbox')[0].status, 'needs_review'); assert.equal(r.rows('BodyMetrics').length, 0);
});
