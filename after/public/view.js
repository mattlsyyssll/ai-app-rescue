(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.View = factory();
})(this, function () {
  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // $1,234.50: thousands separators, always 2 decimals
  function money(amount) {
    const [whole, cents] = Math.abs(Number(amount)).toFixed(2).split('.');
    return (Number(amount) < 0 ? '-$' : '$') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + cents;
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function parseDay(text) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
    return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
  }

  // Nov 3, 2026: one date format on the whole page
  function formatDate(text) {
    const time = parseDay(text);
    if (Number.isNaN(time)) return String(text);
    const date = new Date(time);
    return MONTHS[date.getUTCMonth()] + ' ' + date.getUTCDate() + ', ' + date.getUTCFullYear();
  }

  function plural(count, noun) {
    return count + ' ' + noun + (count === 1 ? '' : 's');
  }

  // "30 days late", "in 7 days", "today": how far the due date is from today
  function dueNote(dueDate, today) {
    const days = Math.round((parseDay(dueDate) - parseDay(today)) / 86400000);
    if (Number.isNaN(days)) return '';
    if (days < 0) return plural(-days, 'day') + ' late';
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    return 'in ' + days + ' days';
  }

  const ICONS = {
    late: '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.75"/><path d="M6 3.5v3M6 8.5v.01"/></svg>',
    due: '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.75"/><path d="M6 3.5V6l1.75 1"/></svg>',
    paid: '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.75"/><path d="M3.9 6.2l1.4 1.4 2.8-3"/></svg>',
  };

  function statusPill(invoice, today) {
    if (invoice.paid) return '<span class="pill pill-paid">' + ICONS.paid + 'Paid</span>';
    if (invoice.dueDate < today) return '<span class="pill pill-late">' + ICONS.late + 'Overdue</span>';
    return '<span class="pill pill-due">' + ICONS.due + 'Upcoming</span>';
  }

  function summarize(invoices, today) {
    const open = invoices.filter((invoice) => !invoice.paid);
    const outstanding = open.reduce((sum, invoice) => sum + invoice.amount, 0);
    const overdue = open.filter((invoice) => invoice.dueDate < today);
    const paid = invoices.filter((invoice) => invoice.paid);
    const oldest = open.slice().sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];
    return {
      count: invoices.length,
      openCount: open.length,
      paidCount: paid.length,
      paidTotal: paid.reduce((sum, invoice) => sum + invoice.amount, 0),
      outstanding,
      overdueCount: overdue.length,
      oldestDueDate: oldest ? oldest.dueDate : null,
      averageOpen: open.length ? outstanding / open.length : 0,
    };
  }

  function renderSummary(summary) {
    if (summary.count === 0) return 'No invoices yet.';
    if (summary.openCount === 0) return summary.count === 1 ? 'The only invoice is paid.' : 'All ' + summary.count + ' invoices are paid.';
    return (
      money(summary.outstanding) + ' outstanding across ' + summary.openCount + (summary.openCount === 1 ? ' open invoice. ' : ' open invoices. ') +
      summary.overdueCount + ' overdue. Oldest due date: ' + formatDate(summary.oldestDueDate) + '.'
    );
  }

  function stat(label, value, note, flag, small, hidden) {
    return (
      '<div class="stat"' + (hidden ? ' aria-hidden="true"' : '') + '><p class="stat-label">' + (flag ? '<span class="stat-dot" aria-hidden="true"></span>' : '') + escapeHtml(label) + '</p>' +
      '<p class="stat-value' + (small ? ' stat-long' : '') + '">' + escapeHtml(value) + '</p>' +
      '<p class="stat-sub">' + escapeHtml(note) + '</p></div>'
    );
  }

  function renderCards(summary, today) {
    const oldest = summary.oldestDueDate;
    const owed = money(summary.outstanding);
    const paid = money(summary.paidTotal);
    const oldestText = oldest ? formatDate(oldest) : '—';
    // one size for all four figures: if one is long, all four step down together
    const small = [owed, paid, oldestText].some((text) => text.length > 11);
    // The sentence is what a screen reader hears; the cards repeat it for the eye, so they are hidden from it.
    const spoken = renderSummary(summary) + (summary.paidCount ? ' Paid so far: ' + paid + '.' : '');
    const lead = '<p class="sr-only">' + escapeHtml(spoken) + '</p>';
    if (summary.count === 0) {
      return (
        lead +
        stat('Still owed', owed, '', false, small, true) + stat('Overdue', '0', '', false, small, true) +
        stat('Oldest unpaid', oldestText, '', false, small, true) + stat('Paid', paid, '', false, small, true)
      );
    }
    return (
      lead +
      stat('Still owed', owed, summary.openCount === 0 ? 'All invoices paid' : plural(summary.openCount, 'unpaid invoice'), false, small, true) +
      stat('Overdue', String(summary.overdueCount), summary.overdueCount > 0 ? 'of ' + summary.openCount + ' unpaid' : 'None overdue', summary.overdueCount > 0, small, true) +
      stat('Oldest unpaid', oldestText, oldest ? dueNote(oldest, today) : 'No unpaid invoices', false, small, true) +
      stat('Paid', paid, plural(summary.paidCount, 'paid invoice'), false, small, true)
    );
  }

  // Shown when the list could not be loaded: dashes, never zeros that look like real totals.
  function renderCardsUnknown() {
    return (
      stat('Still owed', '—', 'Could not load') + stat('Overdue', '—', 'Could not load') +
      stat('Oldest unpaid', '—', 'Could not load') + stat('Paid', '—', 'Could not load')
    );
  }

  function renderLoadError() {
    return (
      '<tr class="empty"><td colspan="6"><div class="empty-box is-error" role="alert">' + ERROR_ICON + '<strong>Your invoices did not load.</strong>' +
      '<button type="button" data-retry="1">Try again</button></div></td></tr>'
    );
  }

  const ERROR_ICON = '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="12"/><path d="M16 9.5v8M16 22.5v.01"/></svg>';

  const EMPTY_ICON = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M8 4h16v24l-4-2.5-4 2.5-4-2.5L8 28z"/><path d="M13 11h6M13 16h6"/></svg>';

  function renderRows(invoices, today) {
    if (invoices.length === 0) {
      return (
        '<tr class="empty"><td colspan="6"><div class="empty-box">' + EMPTY_ICON +
        '<strong>No invoices yet.</strong><p>Add your first invoice to start tracking it.</p>' +
        '<button type="button" data-open="1">Add invoice</button></div></td></tr>'
      );
    }
    return invoices
      .map((invoice) => {
        const late = !invoice.paid && invoice.dueDate < today ? ' class="late"' : '';
        const email = invoice.email ? '<span class="sub" title="' + escapeHtml(invoice.email) + '">' + escapeHtml(invoice.email) + '</span>' : '';
        const note = invoice.paid ? '' : '<span class="sub">' + escapeHtml(dueNote(invoice.dueDate, today)) + '</span>';
        return (
          '<tr' + late + '>' +
          '<td><span class="name" title="' + escapeHtml(invoice.number) + '">' + escapeHtml(invoice.number) + '</span></td>' +
          '<td><span class="name" title="' + escapeHtml(invoice.customer) + '">' + escapeHtml(invoice.customer) + '</span>' + email + '</td>' +
          '<td><time datetime="' + escapeHtml(invoice.dueDate) + '">' + escapeHtml(formatDate(invoice.dueDate)) + '</time>' + note + '</td>' +
          '<td>' + statusPill(invoice, today) + '</td>' +
          '<td>' + money(invoice.amount) + '</td>' +
          '<td>' + (invoice.paid ? '' : '<button data-remind="' + escapeHtml(invoice.number) + '" aria-label="Send reminder for ' + escapeHtml(invoice.number) + '"' + (late ? '' : ' class="quiet"') + '>Send reminder</button>') + '</td>' +
          '</tr>'
        );
      })
      .join('');
  }

  return { summarize, renderSummary, renderCards, renderCardsUnknown, renderLoadError, renderRows, escapeHtml, money, formatDate };
});
