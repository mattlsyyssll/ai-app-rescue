'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { root, load } = require('./helpers');

const { createApp } = load('app.js');
const { createStore } = load('store.js');

const TEST_KEY = 'TEST-KEY-NOT-REAL';
const SECRET_LOOKING = /(api[_-]?key|secret|token|password)\s*[:=]\s*['"][^'"\s]{8,}['"]|_live_[A-Za-z0-9_]{8,}|Bearer\s+[A-Za-z0-9._-]{16,}/i;
const invoice = { number: 'INV-9', customer: 'Test Co', email: 'ap@test.example.com', amount: 100, dueDate: '2026-03-31', paid: false };
const remind = (app) => app.handle({ method: 'POST', path: '/api/invoices/INV-9/remind' });

function filesIn(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(full) : [full];
  });
}

describe('Bug 3: secret in client code (anyone can read it with "view source")', () => {
  it('has no key, token or password in any file the browser downloads', () => {
    const offenders = filesIn(path.join(root, 'public'))
      .filter((file) => SECRET_LOOKING.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(root, file));
    assert.deepEqual(offenders, []);
  });

  it('sends the reminder from the server, using the key from the environment', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => { calls.push({ url, options }); return { ok: true, status: 200 }; };
    const app = createApp({ store: createStore([invoice]), env: { EMAIL_API_KEY: TEST_KEY }, fetchImpl });
    const response = await remind(app);
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.headers.Authorization, `Bearer ${TEST_KEY}`);
    assert.equal(JSON.parse(calls[0].options.body).to, 'ap@test.example.com');
  });

  it('never sends the key back to the browser, even when the email provider fails', async () => {
    const fetchImpl = async () => ({ ok: false, status: 401 });
    const app = createApp({ store: createStore([invoice]), env: { EMAIL_API_KEY: TEST_KEY }, fetchImpl });
    const response = await remind(app);
    assert.equal(response.status, 502);
    assert.ok(!JSON.stringify(response.body).includes(TEST_KEY));
  });

  it('records the reminder in demo mode when the key is missing, and sends nothing', async () => {
    let called = false;
    const logged = [];
    const fetchImpl = async () => { called = true; return { ok: true }; };
    const app = createApp({ store: createStore([invoice]), env: {}, fetchImpl, log: (line) => logged.push(line) });
    const response = await remind(app);
    assert.equal(response.status, 200);
    assert.equal(response.body.message, 'Reminder for INV-9 recorded (demo mode: no email sent)');
    assert.equal(called, false);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /demo mode/);
  });
});
