'use strict';

const EMAIL_ENDPOINT = 'https://mail.example.invalid/v1/send';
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

// $1,234.50 (same format the page uses)
function money(amount) {
  const [whole, cents] = amount.toFixed(2).split('.');
  return '$' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + cents;
}

function createApp({ store, env = {}, fetchImpl, log = console.log, logError = console.error }) {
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
      await store.add(invoice);
    } catch (error) {
      if (error.code === 'DUPLICATE') return json(409, { error: error.message });
      throw error;
    }
    return json(201, invoice);
  }

  async function sendReminder(number) {
    const invoice = await store.get(number);
    if (!invoice) return json(404, { error: 'Invoice not found' });
    const key = env.EMAIL_API_KEY;
    if (!key) {
      // Demo mode: no key, so nothing is sent. The reminder is only recorded in the server log.
      log(`demo mode: reminder for invoice ${invoice.number} to ${invoice.email} recorded, no email sent (set EMAIL_API_KEY to send)`);
      return json(200, { sent: false, demo: true, message: `Reminder for ${invoice.number} recorded (demo mode: no email sent)` });
    }
    let response;
    try {
      response = await fetchImpl(EMAIL_ENDPOINT, {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: invoice.email,
          subject: `Reminder: invoice ${invoice.number} is due ${invoice.dueDate}`,
          text: `Hello ${invoice.customer}, this is a reminder that invoice ${invoice.number} for ${money(invoice.amount)} is due on ${invoice.dueDate}.`,
        }),
      });
    } catch (error) {
      return json(502, { error: 'Could not reach the email provider' });
    }
    if (!response.ok) return json(502, { error: 'The email provider rejected the request' });
    return json(200, { sent: true });
  }

  async function handle({ method, path, body }) {
    try {
      if (method === 'GET' && path === '/api/invoices') return json(200, await store.all());
      if (method === 'POST' && path === '/api/invoices') return await createInvoice(body);
      const remind = path.match(/^\/api\/invoices\/([^/]+)\/remind$/);
      if (method === 'POST' && remind) {
        let number;
        try {
          number = decodeURIComponent(remind[1]);
        } catch (error) {
          return json(400, { error: 'Invoice number in the address is not valid' });
        }
        return await sendReminder(number);
      }
      return json(404, { error: 'Not found' });
    } catch (error) {
      logError('request failed:', error.message);
      return json(500, { error: 'Something went wrong on the server' });
    }
  }

  return { handle, demoMode: !env.EMAIL_API_KEY };
}

module.exports = { createApp };
