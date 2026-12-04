'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { load, tick, deferred } = require('./helpers');

const { createApp } = load('app.js');
const { createStore } = load('store.js');

const valid = { number: 'INV-9', customer: 'Test Co', email: 'ap@test.example.com', amount: 100, dueDate: '2026-03-31' };
const post = (app, body) => app.handle({ method: 'POST', path: '/api/invoices', body });
const fakeStore = (overrides) => ({ all: async () => [], get: async () => null, add: async () => {}, ...overrides });

describe('Invoice API: behaviour that already worked', () => {
  it('lists the invoices that exist', async () => {
    const store = createStore([{ ...valid, paid: false }]);
    const response = await createApp({ store }).handle({ method: 'GET', path: '/api/invoices' });
    assert.equal(response.status, 200);
    assert.equal(response.body.length, 1);
    assert.equal(response.body[0].number, 'INV-9');
  });

  it('rejects an invoice with no customer', async () => {
    const response = await post(createApp({ store: fakeStore() }), { ...valid, customer: '' });
    assert.equal(response.status, 400);
  });

  it('rejects an amount of zero or less', async () => {
    const app = createApp({ store: fakeStore() });
    assert.equal((await post(app, { ...valid, amount: 0 })).status, 400);
    assert.equal((await post(app, { ...valid, amount: -5 })).status, 400);
  });
});

describe('Bug 1: missing await (the server answers before the save has finished)', () => {
  it('waits for the save to finish before it answers 201', async () => {
    const gate = deferred();
    let saved = false;
    const store = fakeStore({ add: async () => { await gate.promise; saved = true; } });
    let answered = false;
    const pending = post(createApp({ store }), valid).then((response) => { answered = true; return response; });
    await tick();
    await tick();
    assert.equal(answered, false, 'the server said 201 while the invoice was still being saved');
    gate.resolve();
    const response = await pending;
    assert.equal(saved, true);
    assert.equal(response.status, 201);
  });

  it('answers with an error, not 201, when the save fails', async () => {
    const store = fakeStore({ add: async () => { throw new Error('disk full'); } });
    const response = await post(createApp({ store, logError: () => {} }), valid);
    assert.equal(response.status, 500);
  });

  it('answers 409 when the invoice number already exists', async () => {
    const store = createStore([{ ...valid, paid: false }]);
    const response = await post(createApp({ store }), valid);
    assert.equal(response.status, 409);
  });
});
