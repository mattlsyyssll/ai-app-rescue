// Email provider settings
const EMAIL_API_KEY = 'TEST-KEY-NOT-REAL';
const EMAIL_ENDPOINT = 'https://mail.example.invalid/v1/send';

const pad = (n) => String(n).padStart(2, '0');
const today = () => {
  const now = new Date();
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
};
const message = document.getElementById('message');
const panel = document.getElementById('add-panel');
const openButton = document.getElementById('open-add');

// The new-invoice form is hidden until asked for: one Add invoice button opens it,
// Cancel or Esc closes it, and focus moves to the first field and back.
function openForm() {
  if (!panel) return;
  panel.hidden = false;
  openButton.setAttribute('aria-expanded', 'true');
  const first = document.getElementById('f-number');
  if (first) first.focus();
}

function closeForm() {
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  openButton.setAttribute('aria-expanded', 'false');
  openButton.focus();
  setMessage('', 'success'); // an old error about the form does not stay behind
}

function setMessage(text, kind) {
  message.textContent = text;
  message.className = text ? kind : '';
  message.setAttribute('role', kind === 'error' ? 'alert' : 'status');
}

async function load() {
  let invoices;
  try {
    const response = await fetch('/api/invoices');
    if (!response.ok) throw new Error('bad status');
    invoices = await response.json();
  } catch (error) {
    setMessage('Could not load the invoices.', 'error');
    document.getElementById('summary').innerHTML = View.renderCardsUnknown();
    document.getElementById('rows').innerHTML = View.renderLoadError();
    return;
  }
  const summary = View.summarize(invoices, today());
  document.getElementById('summary').innerHTML = View.renderCards(summary, today());
  document.getElementById('rows').innerHTML = View.renderRows(invoices, today());
}

if (openButton) openButton.addEventListener('click', () => (panel.hidden ? openForm() : closeForm()));
const cancelButton = document.getElementById('cancel-add');
if (cancelButton) cancelButton.addEventListener('click', closeForm);
if (panel) panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeForm(); });
if (typeof location !== 'undefined' && location.hash === '#new') openForm();

let saving = false;

document.getElementById('add-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (saving) return; // one save at a time
  saving = true;
  const saveButton = document.getElementById('save-invoice');
  if (saveButton) saveButton.disabled = true;
  setMessage('', 'success');
  const form = new FormData(event.target);
  try {
    const response = await fetch('/api/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        number: form.get('number'),
        customer: form.get('customer'),
        email: form.get('email'),
        amount: Number(form.get('amount')),
        dueDate: form.get('dueDate'),
      }),
    });
    const result = await response.json();
    if (response.ok) {
      event.target.reset();
      closeForm();
      setMessage('Invoice saved.', 'success');
    } else {
      setMessage(result.error, 'error');
    }
  } catch (error) {
    setMessage('Could not save the invoice. Try again in a moment.', 'error');
  }
  saving = false;
  if (saveButton) saveButton.disabled = false;
  await load();
});

async function remind(number) {
  setMessage('', 'success');
  try {
    const invoices = await (await fetch('/api/invoices')).json();
    const invoice = invoices.find((item) => item.number === number);
    const response = await fetch(EMAIL_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + EMAIL_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: invoice.email,
        subject: 'Reminder: invoice ' + invoice.number + ' is due ' + invoice.dueDate,
        text: 'Hello ' + invoice.customer + ', this is a reminder that invoice ' + invoice.number + ' is due on ' + invoice.dueDate + '.',
      }),
    });
    if (response.ok) setMessage('Reminder sent.', 'success');
    else setMessage('Could not send the reminder.', 'error');
  } catch (error) {
    setMessage('Could not send the reminder.', 'error');
  }
}

document.getElementById('rows').addEventListener('click', async (event) => {
  if (event.target.dataset && event.target.dataset.retry) {
    setMessage('', 'success');
    await load();
    return;
  }
  if (event.target.dataset && event.target.dataset.open) {
    openForm();
    return;
  }
  const number = event.target.dataset && event.target.dataset.remind;
  if (!number) return;
  const button = event.target;
  if (button.disabled) return; // a second click while the first is still running does nothing
  button.disabled = true;
  try {
    await remind(number);
  } finally {
    button.disabled = false;
  }
});

load();
