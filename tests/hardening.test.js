'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const path = require('path');
const vm = require('vm');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { version, root, load } = require('./helpers');

const { createApp } = load('app.js');
const { createStore } = load('store.js');
const { createServer, parseOptions, demoInvoices } = load('server.js');
const View = load('public/view.js');

// Tests of a fix that only the fixed version has (the await on save, the empty-state messages, the reminder route).
const fixedOnly = { skip: version === 'before' ? 'tests a fix only the fixed version has' : false };

const valid = { number: 'INV-9', customer: 'Test Co', email: 'ap@test.example.com', amount: 100, dueDate: '2026-03-31' };
const post = (app, body) => app.handle({ method: 'POST', path: '/api/invoices', body });
const fakeStore = (overrides) => ({ all: async () => [], get: async () => null, add: async () => {}, ...overrides });

describe('Input checks on a new invoice (same in both versions)', () => {
  const app = createApp({ store: fakeStore() });

  it('rejects an amount that is not a finite number (1e999 reads as Infinity)', async () => {
    const parsed = JSON.parse('{"amount": 1e999}');
    assert.equal((await post(app, { ...valid, amount: parsed.amount })).status, 400);
    assert.equal((await post(app, { ...valid, amount: NaN })).status, 400);
    assert.equal((await post(app, { ...valid, amount: '100' })).status, 400);
    assert.equal((await post(app, { ...valid, amount: null })).status, 400);
  });

  it('rejects an amount above the limit or with more than 2 decimals', async () => {
    assert.equal((await post(app, { ...valid, amount: 1e12 })).status, 400);
    assert.equal((await post(app, { ...valid, amount: 0.001 })).status, 400);
    assert.equal((await post(app, { ...valid, amount: 10.999 })).status, 400);
    assert.equal((await post(app, { ...valid, amount: 19.99 })).status, 201);
    assert.equal((await post(app, { ...valid, amount: 0.01 })).status, 201);
  });

  it('rejects a due date that is not a real calendar date', async () => {
    for (const dueDate of ['2026-13-45', '2026-02-30', '2026-00-10', '0000-00-00', '2026-3-31']) {
      assert.equal((await post(app, { ...valid, dueDate })).status, 400, dueDate);
    }
    assert.equal((await post(app, { ...valid, dueDate: '2028-02-29' })).status, 201);
  });

  it('rejects very long text fields and missing or non-object bodies', async () => {
    assert.equal((await post(app, { ...valid, number: 'x'.repeat(41) })).status, 400);
    assert.equal((await post(app, { ...valid, customer: 'x'.repeat(201) })).status, 400);
    assert.equal((await post(app, { ...valid, email: 'x'.repeat(250) + '@a.co' })).status, 400);
    for (const body of [undefined, null, [], 'text', 5, {}]) {
      const response = await post(app, body);
      assert.equal(response.status, 400);
      assert.ok(response.body.error);
    }
  });

  it('keeps a list of every problem in the error message', async () => {
    const response = await post(app, {});
    assert.match(response.body.error, /Invoice number.*Customer.*email.*Amount.*Due date/);
  });
});

describe('Bug 1: missing await, three saves of the same number at once', () => {
  it('accepts only one of three simultaneous saves of the same number', fixedOnly, async () => {
    const app = createApp({ store: createStore([]) });
    const results = await Promise.all([post(app, valid), post(app, valid), post(app, valid)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
    const list = await app.handle({ method: 'GET', path: '/api/invoices' });
    assert.equal(list.body.length, 1);
  });
});

describe('Reminder route edge cases (fixed version)', () => {
  const invoice = { ...valid, paid: false };

  it('answers 502 with a plain message when the email provider cannot be reached', fixedOnly, async () => {
    const fetchImpl = async () => { throw new Error('getaddrinfo ENOTFOUND KEY-SHOULD-NOT-LEAK'); };
    const app = createApp({ store: createStore([invoice]), env: { EMAIL_API_KEY: 'k' }, fetchImpl });
    const response = await app.handle({ method: 'POST', path: '/api/invoices/INV-9/remind' });
    assert.equal(response.status, 502);
    assert.ok(!JSON.stringify(response.body).includes('KEY-SHOULD-NOT-LEAK'));
  });

  it('gives the email request a time limit', fixedOnly, async () => {
    let signal;
    const fetchImpl = async (url, options) => { signal = options.signal; return { ok: true }; };
    const app = createApp({ store: createStore([invoice]), env: { EMAIL_API_KEY: 'k' }, fetchImpl });
    await app.handle({ method: 'POST', path: '/api/invoices/INV-9/remind' });
    assert.ok(signal && typeof signal.aborted === 'boolean');
  });

  it('answers 404 for an unknown invoice and 400 for a broken address', fixedOnly, async () => {
    const app = createApp({ store: createStore([invoice]), env: { EMAIL_API_KEY: 'k' }, fetchImpl: async () => ({ ok: true }) });
    assert.equal((await app.handle({ method: 'POST', path: '/api/invoices/NOPE/remind' })).status, 404);
    assert.equal((await app.handle({ method: 'POST', path: '/api/invoices/%E0%A4%A/remind' })).status, 400);
  });
});

describe('Real HTTP server', () => {
  let server;
  let port;

  before(async () => {
    const app = createApp({ store: createStore([]), env: {}, fetchImpl: async () => ({ ok: true }) });
    server = createServer({ app });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  function request(method, requestPath, body, headers = {}) {
    if (method === 'POST' && !Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) headers = { 'Content-Type': 'application/json', ...headers };
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: requestPath, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  it('answers 400, and stays up, for a request address that cannot be read', async () => {
    const response = await request('GET', '//');
    assert.equal(response.status, 400);
    assert.equal((await request('GET', '/api/invoices')).status, 200);
  });

  it('answers 413 for a body over 64 KB and keeps working', async () => {
    const response = await request('POST', '/api/invoices', 'a'.repeat(200 * 1024));
    assert.equal(response.status, 413);
    assert.equal((await request('GET', '/api/invoices')).status, 200);
  });

  it('answers 400 for text that is not JSON', async () => {
    const response = await request('POST', '/api/invoices', '{not json');
    assert.equal(response.status, 400);
    assert.match(response.text, /valid JSON/);
  });

  it('shows an empty list, not an error, when there are no invoices', async () => {
    const response = await request('GET', '/api/invoices');
    assert.equal(response.text, '[]');
    assert.match(response.type, /application\/json/);
  });

  it('serves the page and refuses paths outside the public folder', async () => {
    const page = await request('GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html; charset=utf-8/);
    for (const bad of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/nope.js']) {
      assert.equal((await request('GET', bad)).status, 404, bad);
    }
  });

  it('never shows a stack trace or file path to the user', async () => {
    const responses = await Promise.all([
      request('POST', '/api/invoices', '{bad'),
      request('POST', '/api/invoices/%E0%A4%A/remind', ''),
      request('GET', '/api/nothing'),
      request('POST', '/api/invoices', JSON.stringify({ number: 1 })),
    ]);
    for (const response of responses) assert.ok(!/\n\s+at |node_modules|\/Users\/|\.js:\d/.test(response.text), response.text);
  });
});

describe('Starting the server', () => {
  const run = (env) => spawnSync(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 5000 });

  it('explains plainly, and exits, when the port is already in use', async () => {
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const { port } = blocker.address();
    const result = await new Promise((resolve) => {
      const { spawn } = require('child_process');
      const child = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, PORT: String(port) } });
      let out = '';
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (code) => resolve({ code, out }));
    });
    blocker.close();
    assert.equal(result.code, 1);
    assert.match(result.out, /already in use/);
    assert.ok(result.out.includes(`${version === 'before' ? 'npm run start:before' : 'npm start'} -- --port ${port + 1}`), result.out);
    assert.ok(!/\n\s+at |\.js:\d/.test(result.out), result.out);
  });

  it('explains plainly, and exits, when PORT is not a valid port', () => {
    for (const PORT of ['abc', '99999', '-1', '30.5']) {
      const result = run({ PORT });
      assert.equal(result.status, 1, PORT);
      assert.match(result.stderr, /PORT must be/);
    }
  });
});

describe('Command-line options (work on every system, no VAR=value needed)', () => {
  it('reads --port and --empty, in both spellings, and the environment as a fallback', () => {
    assert.deepEqual(parseOptions([], {}), { port: 3000, empty: false });
    assert.deepEqual(parseOptions(['--port', '3001', '--empty'], {}), { port: 3001, empty: true });
    assert.deepEqual(parseOptions(['--port=8080'], { PORT: '1' }), { port: 8080, empty: false });
    assert.deepEqual(parseOptions([], { PORT: '5', SEED_DEMO_DATA: '0' }), { port: 5, empty: true });
    assert.equal(parseOptions([], { PORT: '' }).port, 3000);
  });

  it('rejects a missing, non-numeric or out-of-range port and unknown options with a plain message', () => {
    for (const argv of [['--port'], ['--port', 'x'], ['--port', '-1'], ['--port', '70000'], ['--port=3.5']]) {
      assert.throws(() => parseOptions(argv, {}), /--port must be a whole number/, argv.join(' '));
    }
    assert.throws(() => parseOptions([], { PORT: 'abc' }), /PORT must be a whole number/);
    assert.throws(() => parseOptions(['--bogus'], {}), /Unknown option "--bogus"/);
  });

  it('starts on the given port with an empty list when run from the command line', async () => {
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, [path.join(root, 'server.js'), '--port', '0', '--empty'], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const line = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server did not start')), 5000);
        child.stdout.on('data', (d) => { clearTimeout(timer); resolve(String(d)); });
        child.on('close', () => reject(new Error('server exited')));
      });
      const port = Number(/:(\d+)/.exec(line)[1]);
      const text = await new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/api/invoices' }, (res) => {
          let out = '';
          res.on('data', (c) => { out += c; });
          res.on('end', () => resolve(out));
        }).on('error', reject);
      });
      assert.equal(text, '[]');
    } finally {
      child.kill();
    }
  });
});

describe('Dashboard wording', () => {
  it('uses the singular for exactly one invoice', () => {
    const one = [{ number: 'A', customer: 'Alpha', amount: 10, dueDate: '2099-01-01', paid: false }];
    assert.match(View.renderSummary(View.summarize(one, '2026-06-01')), /across 1 open invoice\./);
  });

  it('says "The only invoice is paid." for one paid invoice', fixedOnly, () => {
    const paid = [{ number: 'A', customer: 'Alpha', amount: 10, dueDate: '2099-01-01', paid: true }];
    assert.equal(View.renderSummary(View.summarize(paid, '2026-06-01')), 'The only invoice is paid.');
  });
});

describe('Money format', () => {
  it('shows thousands separators and 2 decimals everywhere', () => {
    assert.equal(View.money(1510), '$1,510.00');
    assert.equal(View.money(1234567.8), '$1,234,567.80');
    assert.equal(View.money(0), '$0.00');
    assert.equal(View.money(999.5), '$999.50');
    const invoices = [{ number: 'A', customer: 'Alpha', amount: 1200, dueDate: '2026-01-01', paid: false }, { number: 'B', customer: 'Beta', amount: 310, dueDate: '2099-01-01', paid: false }];
    assert.match(View.renderSummary(View.summarize(invoices, '2026-06-01')), /^\$1,510\.00 outstanding/);
    assert.match(View.renderRows(invoices, '2026-06-01'), /<td>\$1,200\.00<\/td>/);
  });

  it('puts the amount in the reminder email with separators', fixedOnly, async () => {
    let sent;
    const fetchImpl = async (url, options) => { sent = JSON.parse(options.body); return { ok: true }; };
    const store = createStore([{ ...valid, amount: 1510, paid: false }]);
    const app = createApp({ store, env: { EMAIL_API_KEY: 'k' }, fetchImpl });
    await app.handle({ method: 'POST', path: '/api/invoices/INV-9/remind' });
    assert.match(sent.text, /for \$1,510\.00 is due/);
  });
});

describe('Demo data', () => {
  it('is dated from the clock: one overdue, one paid, one due in a week', () => {
    const list = demoInvoices(new Date(2026, 5, 15, 23, 30));
    assert.deepEqual(list.map((i) => i.dueDate), ['2026-05-16', '2026-06-05', '2026-06-22']);
    assert.deepEqual(list.map((i) => i.paid), [false, true, false]);
    assert.equal(View.summarize(list, '2026-06-15').outstanding, 1510);
    assert.equal(View.summarize(list, '2026-06-15').overdueCount, 1);
  });

  it('never goes stale: the same shape on any day', () => {
    for (const day of [new Date(2030, 0, 1), new Date(2040, 11, 31), new Date(2028, 1, 29)]) {
      const today = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      assert.equal(View.summarize(demoInvoices(day), today).overdueCount, 1);
    }
  });
});

describe('Demo reminder (fixed version: no key means nothing is sent)', () => {
  it('logs the reminder once and says so, and sends for real only with a key', fixedOnly, async () => {
    const logged = [];
    let sends = 0;
    const fetchImpl = async () => { sends += 1; return { ok: true }; };
    const store = createStore([{ ...valid, number: 'INV-1001', paid: false }]);
    const demo = createApp({ store, env: {}, fetchImpl, log: (line) => logged.push(line) });
    const response = await demo.handle({ method: 'POST', path: '/api/invoices/INV-1001/remind' });
    assert.deepEqual(response.body, { sent: false, demo: true, message: 'Reminder for INV-1001 recorded (demo mode: no email sent)' });
    assert.equal(sends, 0);
    assert.equal(logged.length, 1);
    const real = createApp({ store, env: { EMAIL_API_KEY: 'k' }, fetchImpl, log: (line) => logged.push(line) });
    assert.deepEqual((await real.handle({ method: 'POST', path: '/api/invoices/INV-1001/remind' })).body, { sent: true });
    assert.equal(sends, 1);
    assert.equal(logged.length, 1);
  });

  it('still answers 404 for an unknown invoice in demo mode', fixedOnly, async () => {
    const app = createApp({ store: createStore([]), env: {}, log: () => {} });
    assert.equal((await app.handle({ method: 'POST', path: '/api/invoices/NOPE/remind' })).status, 404);
  });
});

describe('Page messages (run in a fake page)', () => {
  function fakePage(fetchImpl) {
    const make = () => {
      const el = { listeners: {}, className: '', textContent: '', innerHTML: '', attrs: {}, dataset: {} };
      el.addEventListener = (name, fn) => { el.listeners[name] = fn; };
      el.setAttribute = (name, value) => { el.attrs[name] = value; };
      el.reset = () => {};
      return el;
    };
    const els = { message: make(), summary: make(), rows: make(), 'add-form': make() };
    const sandbox = {
      document: { getElementById: (id) => els[id] },
      fetch: fetchImpl,
      View,
      FormData: function FormData() { this.get = () => 'x'; },
      Number, JSON, Date, String, encodeURIComponent,
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), sandbox);
    return els;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const reply = (ok, body) => ({ ok, json: async () => body });
  // One unpaid invoice, so the page tests do not touch Bug 2 (empty list) in the broken version.
  const one = [{ number: 'INV-1001', customer: 'Alpha', amount: 1200, dueDate: '2026-01-01', paid: false }];

  it('shows an error as an alert, and clears it on the next action', async () => {
    const seenAtFetch = [];
    let els;
    const fetchImpl = async (url, options) => {
      if (options && options.method === 'POST') { seenAtFetch.push(els.message.textContent); return reply(false, { error: 'amount must be a number above 0' }); }
      return reply(true, one);
    };
    els = fakePage(fetchImpl);
    await settle();
    await els['add-form'].listeners.submit({ preventDefault() {}, target: els['add-form'] });
    assert.equal(els.message.textContent, 'amount must be a number above 0');
    assert.equal(els.message.className, 'error');
    assert.equal(els.message.attrs.role, 'alert');
    await els['add-form'].listeners.submit({ preventDefault() {}, target: els['add-form'] });
    assert.deepEqual(seenAtFetch, ['', ''], 'the old message must be gone before the next request');
  });

  it('shows success as a status message', async () => {
    const fetchImpl = async (url, options) => (options && options.method === 'POST' ? reply(true, {}) : reply(true, one));
    const els = fakePage(fetchImpl);
    await settle();
    await els['add-form'].listeners.submit({ preventDefault() {}, target: els['add-form'] });
    assert.equal(els.message.textContent, 'Invoice saved.');
    assert.equal(els.message.className, 'success');
    assert.equal(els.message.attrs.role, 'status');
  });

  it('shows the server demo-mode sentence after Send reminder', fixedOnly, async () => {
    const text = 'Reminder for INV-1001 recorded (demo mode: no email sent)';
    const fetchImpl = async (url, options) => (options && options.method === 'POST' ? reply(true, { sent: false, demo: true, message: text }) : reply(true, one));
    const els = fakePage(fetchImpl);
    await settle();
    await els.rows.listeners.click({ target: { dataset: { remind: 'INV-1001' } } });
    assert.equal(els.message.textContent, text);
    assert.equal(els.message.className, 'success');
  });

  it('shows a red error when the server is down', async () => {
    const els = fakePage(async () => { throw new Error('offline'); });
    await settle();
    assert.equal(els.message.className, 'error');
    assert.match(els.message.textContent, /Could not load/);
  });
});

describe('New-invoice panel (run in a fake page)', () => {
  const IDS = ['message', 'summary', 'rows', 'add-form', 'add-panel', 'open-add', 'cancel-add', 'f-number'];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const reply = (ok, body) => ({ ok, json: async () => body });
  const one = [{ number: 'INV-1001', customer: 'Alpha', amount: 1200, dueDate: '2026-01-01', paid: false }];

  function panelPage(fetchImpl, location = { hash: '' }) {
    const focused = [];
    const els = {};
    for (const id of IDS) {
      const el = { id, listeners: {}, className: '', textContent: '', innerHTML: '', attrs: {}, dataset: {}, hidden: false };
      el.addEventListener = (name, fn) => { el.listeners[name] = fn; };
      el.setAttribute = (name, value) => { el.attrs[name] = value; };
      el.reset = () => {};
      el.focus = () => { focused.push(id); };
      els[id] = el;
    }
    els['add-panel'].hidden = true;
    els['open-add'].attrs['aria-expanded'] = 'false';
    const sandbox = {
      document: { getElementById: (id) => els[id] },
      fetch: fetchImpl,
      location,
      View,
      FormData: function FormData() { this.get = () => 'x'; },
      Number, JSON, Date, String, encodeURIComponent,
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), sandbox);
    return { els, focused };
  }
  const listOnly = async () => reply(true, one);

  it('opens from the header button, moves focus to the first field and says it is expanded', async () => {
    const { els, focused } = panelPage(listOnly);
    await settle();
    assert.equal(els['add-panel'].hidden, true);
    els['open-add'].listeners.click();
    assert.equal(els['add-panel'].hidden, false);
    assert.equal(els['open-add'].attrs['aria-expanded'], 'true');
    assert.deepEqual(focused, ['f-number']);
  });

  it('opens straight away when the address ends in #new', async () => {
    const { els, focused } = panelPage(listOnly, { hash: '#new' });
    await settle();
    assert.equal(els['add-panel'].hidden, false);
    assert.deepEqual(focused, ['f-number']);
  });

  it('opens from the empty-list button too', async () => {
    const { els, focused } = panelPage(listOnly);
    await settle();
    await els.rows.listeners.click({ target: { dataset: { open: '1' } } });
    assert.equal(els['add-panel'].hidden, false);
    assert.deepEqual(focused, ['f-number']);
  });

  it('closes on Cancel and returns focus to the header button', async () => {
    const { els, focused } = panelPage(listOnly);
    await settle();
    els['open-add'].listeners.click();
    els['cancel-add'].listeners.click();
    assert.equal(els['add-panel'].hidden, true);
    assert.equal(els['open-add'].attrs['aria-expanded'], 'false');
    assert.deepEqual(focused, ['f-number', 'open-add']);
  });

  it('clears an old error message when the form is cancelled', async () => {
    const { els } = panelPage(listOnly);
    await settle();
    els['open-add'].listeners.click();
    els.message.textContent = 'Customer is required.';
    els.message.className = 'error';
    els['cancel-add'].listeners.click();
    assert.equal(els.message.textContent, '');
    assert.equal(els.message.className, '');
  });

  it('closes on Esc, ignores other keys, and returns focus to the header button', async () => {
    const { els, focused } = panelPage(listOnly);
    await settle();
    els['open-add'].listeners.click();
    els['add-panel'].listeners.keydown({ key: 'a' });
    assert.equal(els['add-panel'].hidden, false);
    els['add-panel'].listeners.keydown({ key: 'Escape' });
    assert.equal(els['add-panel'].hidden, true);
    assert.deepEqual(focused, ['f-number', 'open-add']);
  });

  it('keeps the form open on an error, then adds the row and closes it on Save', async () => {
    let invoices = one.slice();
    let failNext = false;
    const fetchImpl = async (url, options) => {
      if (options && options.method === 'POST') {
        if (failNext) return reply(false, { error: 'amount must be a number above 0' });
        invoices = invoices.concat([{ number: 'INV-2001', customer: 'Maple Street Florist', amount: 250, dueDate: '2027-01-15', paid: false }]);
        return reply(true, {});
      }
      return reply(true, invoices);
    };
    const { els } = panelPage(fetchImpl);
    await settle();
    els['open-add'].listeners.click();
    failNext = true;
    await els['add-form'].listeners.submit({ preventDefault() {}, target: els['add-form'] });
    assert.equal(els['add-panel'].hidden, false, 'an error keeps the form open');
    assert.equal(els.message.className, 'error');
    failNext = false;
    await els['add-form'].listeners.submit({ preventDefault() {}, target: els['add-form'] });
    assert.equal(els['add-panel'].hidden, true, 'a saved invoice closes the form');
    assert.match(els.rows.innerHTML, /Maple Street Florist/);
    assert.equal(els.message.textContent, 'Invoice saved.');
  });
});

describe('Plain error labels and stricter dates (same in both versions)', () => {
  const app = createApp({ store: fakeStore() });

  it('names each field the way the form does, one sentence per problem', async () => {
    const response = await post(app, {});
    assert.equal(
      response.body.error,
      'Invoice number is required. Customer is required. Enter a valid email address. Amount must be a number above 0 and at most 1,000,000,000. Due date must be a real date from 2000 to 2100, like 2026-03-31.',
    );
    assert.equal((await post(app, { ...valid, email: 'nope' })).body.error, 'Enter a valid email address.');
  });

  it('rejects an invoice number or customer that is only spaces', async () => {
    assert.equal((await post(app, { ...valid, number: '   ' })).body.error, 'Invoice number is required.');
    assert.equal((await post(app, { ...valid, customer: ' \t ' })).body.error, 'Customer is required.');
  });

  it('rejects due dates before the year 2000 or after 2100 and accepts both ends', async () => {
    for (const dueDate of ['1999-12-31', '1900-01-01', '0001-01-01', '2101-01-01', '9999-12-31']) {
      const response = await post(app, { ...valid, dueDate });
      assert.equal(response.status, 400, dueDate);
      assert.equal(response.body.error, 'Due date must be a real date from 2000 to 2100, like 2026-03-31.');
    }
    assert.equal((await post(app, { ...valid, dueDate: '2000-01-01' })).status, 201);
    assert.equal((await post(app, { ...valid, number: 'INV-10', dueDate: '2100-12-31' })).status, 201);
  });

  it('sends a server error to the logger it was given, and not to the console', async () => {
    const logged = [];
    const failing = createApp({ store: fakeStore({ all: async () => { throw new Error('disk full'); } }), logError: (...parts) => logged.push(parts.join(' ')) });
    assert.equal((await failing.handle({ method: 'GET', path: '/api/invoices' })).status, 500);
    assert.deepEqual(logged, ['request failed: disk full']);
  });

  it('has length and range limits in the form itself', () => {
    const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    assert.match(html, /name="number" maxlength="40"/);
    assert.match(html, /name="customer" maxlength="200"/);
    assert.match(html, /name="email" type="email" maxlength="254"/);
    assert.match(html, /name="amount" type="number" step="0.01" min="0.01" max="1000000000"/);
    assert.match(html, /name="dueDate" type="date" min="2000-01-01" max="2100-12-31"/);
  });
});

describe('Real HTTP server: content type', () => {
  let server;
  let port;
  before(async () => {
    const app = createApp({ store: createStore([]), env: {}, fetchImpl: async () => ({ ok: true }) });
    server = createServer({ app });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  const post = (headers, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/invoices', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(body);
  });
  const body = JSON.stringify({ number: 'INV-1', customer: 'Test Co', email: 'ap@test.example.com', amount: 5, dueDate: '2026-03-31' });

  it('answers 415 to a POST that is not application/json, and accepts one that is (with a charset too)', async () => {
    assert.equal(await post({}, body), 415);
    assert.equal(await post({ 'Content-Type': 'text/plain' }, body), 415);
    assert.equal(await post({ 'Content-Type': 'application/x-www-form-urlencoded' }, 'a=b'), 415);
    assert.equal(await post({ 'Content-Type': 'application/json; charset=utf-8' }, body), 201);
  });
});

describe('Summary cards and button guards', () => {
  const day = '2026-06-01';
  const paidOnly = [{ number: 'A', customer: 'Alpha', amount: 40, dueDate: '2026-01-01', paid: true }];
  const mixed = [
    { number: 'A', customer: 'Alpha', email: 'a@alpha.example.com', amount: 100, dueDate: '2026-01-01', paid: false },
    { number: 'B', customer: 'Beta', amount: 25, dueDate: '2099-01-01', paid: true },
  ];

  it('reads "None overdue" and "All invoices paid" when nothing is owed', fixedOnly, () => {
    const html = View.renderCards(View.summarize(paidOnly, day), day);
    assert.match(html, /None overdue/);
    assert.match(html, /All invoices paid/);
    assert.match(html, /No unpaid invoices/);
    assert.ok(!/of 0 unpaid/.test(html));
  });

  it('says "No invoices yet" once in the sentence for screen readers and not in any card', fixedOnly, () => {
    const html = View.renderCards(View.summarize([], day), day);
    assert.equal((html.match(/No invoices yet/g) || []).length, 1);
    assert.match(html, /<p class="sr-only">No invoices yet\.<\/p>/);
  });

  it('gives the screen reader the sentence in the same date format as the page, and hides the repeated cards', () => {
    const html = View.renderCards(View.summarize(mixed, day), day);
    assert.match(html, /Oldest due date: Jan 1, 2026\./);
    assert.match(html, /Paid so far: \$25\.00\./);
    assert.equal((html.match(/<div class="stat" aria-hidden="true">/g) || []).length, 4);
  });

  it('names the invoice in each reminder button', () => {
    assert.match(View.renderRows(mixed, day), /data-remind="A" aria-label="Send reminder for A"/);
  });

  describe('in a fake page', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    const reply = (ok, body) => ({ ok, json: async () => body });
    function page(fetchImpl) {
      const els = {};
      for (const id of ['message', 'summary', 'rows', 'add-form', 'save-invoice']) {
        const el = { listeners: {}, className: '', textContent: '', innerHTML: '', attrs: {}, dataset: {}, disabled: false };
        el.addEventListener = (name, fn) => { el.listeners[name] = fn; };
        el.setAttribute = (name, value) => { el.attrs[name] = value; };
        el.reset = () => {};
        els[id] = el;
      }
      const sandbox = { document: { getElementById: (id) => els[id] }, fetch: fetchImpl, View, FormData: function FormData() { this.get = () => 'x'; }, Number, JSON, Date, String, encodeURIComponent };
      vm.runInNewContext(fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8'), sandbox);
      return els;
    }

    it('sends one reminder when the button is clicked twice, and enables it again afterwards', async () => {
      let posts = 0;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const fetchImpl = async (url, options) => {
        if (options && options.method === 'POST') { posts += 1; await gate; return reply(true, { message: 'Reminder for A recorded (demo mode: no email sent)' }); }
        return reply(true, mixed);
      };
      const els = page(fetchImpl);
      await settle();
      const button = { dataset: { remind: 'A' }, disabled: false };
      const first = els.rows.listeners.click({ target: button });
      await settle();
      assert.equal(button.disabled, true);
      await els.rows.listeners.click({ target: button });
      release();
      await first;
      assert.equal(posts, 1);
      assert.equal(button.disabled, false);
    });

    it('saves once when the form is submitted twice quickly, and enables the button again', async () => {
      let posts = 0;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const fetchImpl = async (url, options) => {
        if (options && options.method === 'POST') { posts += 1; await gate; return reply(true, {}); }
        return reply(true, mixed);
      };
      const els = page(fetchImpl);
      await settle();
      const event = { preventDefault() {}, target: els['add-form'] };
      const first = els['add-form'].listeners.submit(event);
      await settle();
      assert.equal(els['save-invoice'].disabled, true);
      await els['add-form'].listeners.submit(event);
      release();
      await first;
      assert.equal(posts, 1);
      assert.equal(els['save-invoice'].disabled, false);
    });
  });
});

describe('Start-up line', () => {
  it('says so when no email key is set (the fixed version; the broken one has no reminder route to describe)', async () => {
    const { spawn } = require('child_process');
    const env = { ...process.env };
    delete env.EMAIL_API_KEY;
    const child = spawn(process.execPath, [path.join(root, 'server.js'), '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'], env });
    try {
      const line = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server did not start')), 5000);
        child.stdout.on('data', (d) => { clearTimeout(timer); resolve(String(d)); });
        child.on('close', () => reject(new Error('server exited')));
      });
      if (version === 'after') assert.match(line, /^Invoice tracker on http:\/\/localhost:\d+ \(demo mode: no EMAIL_API_KEY is set, so "Send reminder" sends nothing\)/);
      else assert.match(line, /^Invoice tracker on http:\/\/localhost:\d+\s*$/);
    } finally {
      child.kill();
    }
  });
});

describe('Page files', () => {
  it('both versions have the same page, with a status message area and no outside address', () => {
    const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8');
    assert.match(html, /<p id="message" role="status">/);
    assert.match(html, /<link rel="stylesheet" href="style\.css">/);
    assert.match(css, /#message\.error/);
    for (const name of ['index.html', 'style.css', 'app.js', 'view.js']) {
      const text = fs.readFileSync(path.join(root, 'public', name), 'utf8').replace(/https:\/\/mail\.example\.invalid[^'"]*/g, '');
      assert.ok(!/https?:\/\//.test(text), name);
    }
    const other = version === 'before' ? 'after' : 'before';
    assert.equal(html, fs.readFileSync(path.join(root, '..', other, 'public', 'index.html'), 'utf8'), 'index.html must be identical in before and after');
    assert.equal(css, fs.readFileSync(path.join(root, '..', other, 'public', 'style.css'), 'utf8'), 'style.css must be identical in before and after');
  });
});
