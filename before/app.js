'use strict';

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_AMOUNT = 1e9;

function isRealDate(text) {
  const date = new Date(text + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text && Number(text.slice(0, 4)) >= 2000 && Number(text.slice(0, 4)) <= 2100;
}

const json = (status, body) => ({ status, body });

function validate(input) {
  const body = input || {};
  const problems = [];
  if (typeof body.number !== 'string' || !body.number.trim()) problems.push('Invoice number is required.');
  else if (body.number.trim().length > 40) problems.push('Invoice number must be 40 characters or fewer.');
  if (typeof body.customer !== 'string' || !body.customer.trim()) problems.push('Customer is required.');
  else if (body.customer.trim().length > 200) problems.push('Customer must be 200 characters or fewer.');
  if (typeof body.email !== 'string' || !EMAIL_PATTERN.test(body.email) || body.email.length > 254) problems.push('Enter a valid email address.');
  if (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || !(body.amount > 0) || body.amount > MAX_AMOUNT) {
    problems.push('Amount must be a number above 0 and at most 1,000,000,000.');
  } else if (Math.round(body.amount * 100) / 100 !== body.amount) {
    problems.push('Amount can have at most 2 decimal places.');
  }
  if (typeof body.dueDate !== 'string' || !DATE_PATTERN.test(body.dueDate) || !isRealDate(body.dueDate)) problems.push('Due date must be a real date from 2000 to 2100, like 2026-03-31.');
  return problems;
}

function createApp({ store, env = {}, fetchImpl, logError = console.error }) {
  async function createInvoice(body) {
    const problems = validate(body);
    if (problems.length) return json(400, { error: problems.join(' ') });
    const invoice = {
      number: body.number.trim(),
      customer: body.customer.trim(),
      email: body.email,
      amount: body.amount,
      dueDate: body.dueDate,
      paid: false,
    };
    try {
      store.add(invoice);
    } catch (error) {
      if (error.code === 'DUPLICATE') return json(409, { error: error.message });
      throw error;
    }
    return json(201, invoice);
  }

  async function handle({ method, path, body }) {
    try {
      if (method === 'GET' && path === '/api/invoices') return json(200, await store.all());
      if (method === 'POST' && path === '/api/invoices') return await createInvoice(body);
      return json(404, { error: 'Not found' });
    } catch (error) {
      logError('request failed:', error.message);
      return json(500, { error: 'Something went wrong on the server' });
    }
  }

  return { handle };
}

module.exports = { createApp };
