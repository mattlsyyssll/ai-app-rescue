'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers');

const View = load('public/view.js');

const TODAY = '2026-06-01';
const invoices = [
  { number: 'A', customer: 'Alpha', amount: 100, dueDate: '2026-01-01', paid: false },
  { number: 'B', customer: 'Beta', amount: 50, dueDate: '2099-01-01', paid: false },
  { number: 'C', customer: 'Gamma', amount: 25, dueDate: '2026-02-01', paid: true },
];

describe('Dashboard: behaviour that already worked', () => {
  it('adds up what is outstanding and counts overdue invoices', () => {
    const summary = View.summarize(invoices, TODAY);
    assert.equal(summary.outstanding, 150);
    assert.equal(summary.openCount, 2);
    assert.equal(summary.overdueCount, 1);
    assert.equal(summary.oldestDueDate, '2026-01-01');
  });

  it('escapes HTML in customer names', () => {
    const rows = View.renderRows([{ ...invoices[0], customer: '<img src=x onerror=alert(1)>' }], TODAY);
    assert.ok(!rows.includes('<img'));
    assert.ok(rows.includes('&lt;img'));
  });
});

describe('Bug 2: unhandled empty state (a new customer with no invoices sees a broken page)', () => {
  it('works out a summary when there are no invoices, or only paid ones', () => {
    const none = View.summarize([], TODAY);
    assert.equal(none.outstanding, 0);
    assert.equal(none.oldestDueDate, null);
    assert.doesNotThrow(() => View.summarize([invoices[2]], TODAY));
  });

  it('shows an empty-state message in the table instead of a blank table', () => {
    assert.match(View.renderRows([], TODAY), /No invoices yet/);
  });

  it('writes a plain summary line with no NaN or undefined', () => {
    const line = View.renderSummary(View.summarize([], TODAY));
    assert.match(line, /No invoices yet/);
    assert.ok(!/NaN|undefined/.test(line));
  });
});
