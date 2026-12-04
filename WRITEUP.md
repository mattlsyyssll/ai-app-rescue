# Before and after: three bugs in an AI-built invoice app

The app is a small invoice dashboard. A business can list invoices, add one, and send a payment reminder by email. It looked finished. It had three bugs of the kind AI-written code often ships with. Each one only shows up when someone uses the app for real.

`before/` is the broken app. `after/` is the fixed app. The same 15 tests run against both.

| # | Bug | What the customer sees | What it risks | Fix | Tests |
|---|-----|------------------------|---------------|-----|-------|
| 1 | Missing `await` on the save | The app says "created" (201) while the save is still running. If the save fails or the number is a duplicate, the error is lost and the invoice is silently missing. | Lost invoices. Money that is never chased. | `await store.add(invoice)` so the answer waits for the save and failures become 500 or 409. | 3 |
| 2 | Empty state not handled | A new customer with no invoices sees an empty dashboard: no totals, no rows, no message. The code reads `oldest.dueDate` on nothing and stops. | First impression of a broken product. | Guard the empty case. Show "No invoices yet. Add your first invoice to start tracking it." | 3 |
| 3 | Secret in client code | The email provider key sits in `public/app.js`. Anyone can read it with "view source" and send mail as the business. | Stolen key, spam sent in the business's name, provider account closed. | Move the send to the server. The key comes from the `EMAIL_API_KEY` environment variable and is never sent to the browser. A missing key switches the server to a demo mode: nothing is sent, the reminder is written to the server log, and the page says so. | 4 |

Five more tests cover behaviour that already worked (listing, validation, totals, HTML escaping). They pass on both versions, so the fix is shown not to break anything.

## Bug 1: missing await

The code is in `app.js`, in `createInvoice`. Before (`before/app.js`):

```js
    try {
      store.add(invoice);
    } catch (error) {
      if (error.code === 'DUPLICATE') return json(409, { error: error.message });
      throw error;
    }
    return json(201, invoice);
```

After (`after/app.js`):

```js
    try {
      await store.add(invoice);
    } catch (error) {
      if (error.code === 'DUPLICATE') return json(409, { error: error.message });
      throw error;
    }
    return json(201, invoice);
```

`store.add` is an async function, so it returns a promise at once and does its work later. A `try`/`catch` only catches an error that happens inside the `try` block while it runs. Without `await`, a duplicate number or a failed save comes back later, as a rejected promise that nobody is waiting for, so the `catch` never runs and the `409` is never sent. The page already got `201`.

The lost error surfaces as an "unhandled rejection", long after the customer was told it worked. In the test run Node prints a note about it. In the running server on Node 15 or newer it stops the whole process: sending the same invoice number twice crashes the server for every customer.

## Bug 2: empty state

The code is in `public/view.js`. Before (`before/public/view.js`, in `summarize`):

```js
    const oldest = open.slice().sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];
    return {
      // ...
      oldestDueDate: oldest.dueDate,
      averageOpen: outstanding / open.length,
    };
```

After (`after/public/view.js`):

```js
    const oldest = open.slice().sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];
    return {
      // ...
      oldestDueDate: oldest ? oldest.dueDate : null,
      averageOpen: open.length ? outstanding / open.length : 0,
    };
```

With no open invoices, `oldest` is undefined, so `oldest.dueDate` throws and the division gives NaN. The page script stops before it draws anything: the broken version shows an empty dashboard with no totals, no rows and no message. The fixed version also guards the two text functions:

```js
  function renderSummary(summary) {
    if (summary.count === 0) return 'No invoices yet.';
    if (summary.openCount === 0) return summary.count === 1 ? 'The only invoice is paid.' : 'All ' + summary.count + ' invoices are paid.';
    // ...
  }

  function renderRows(invoices, today) {
    if (invoices.length === 0) {
      return ( /* a row that says "No invoices yet." with an Add invoice button */ );
    }
    // ...
  }
```

The summary sentence has a line for "no invoices" and for "all paid", and the table shows "No invoices yet." with a button to add the first one. Checked in a real browser: an empty dashboard before, the message after. Run `npm start -- --empty` and `npm run start:before -- --empty` on two ports to compare.

## Bug 3: secret in client code

The code is in `public/app.js`. Before (`before/public/app.js`):

```js
// Email provider settings
const EMAIL_API_KEY = 'TEST-KEY-NOT-REAL';
const EMAIL_ENDPOINT = 'https://mail.example.invalid/v1/send';

// ... in the reminder code:
    const response = await fetch(EMAIL_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + EMAIL_API_KEY, 'Content-Type': 'application/json' },
      // ...
    });
```

After, the page (`after/public/app.js`) holds no key and calls our own server:

```js
    const response = await fetch('/api/invoices/' + encodeURIComponent(number) + '/remind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
```

and the server (`after/app.js`, `sendReminder`) adds the key from its environment:

```js
    const key = env.EMAIL_API_KEY;
    if (!key) {
      // Demo mode: no key, so nothing is sent. The reminder is only recorded in the server log.
      log(`demo mode: reminder for invoice ${invoice.number} to ${invoice.email} recorded, no email sent (set EMAIL_API_KEY to send)`);
      return json(200, { sent: false, demo: true, message: `Reminder for ${invoice.number} recorded (demo mode: no email sent)` });
    }
    // ... otherwise it sends with: headers: { Authorization: `Bearer ${key}`, ... }
```

The test scans every file in `public/` for key-like text, and a second test checks the key is not in the reply even when the provider returns an error.

The key in `before/` is a made-up string (`TEST-KEY-NOT-REAL`). It matches no real provider.

## What this does not cover

- Data is held in memory, so it resets when the server restarts. A real app needs a database. That is outside these three bugs.
- No login. Anyone who can reach the server can add invoices and send reminders.
- The email address `mail.example.invalid` is a placeholder and never resolves.

## Extra hardening (both versions)

Beyond the three bugs, both versions got the same input and server checks, so only the three bugs differ between them: amounts must be finite, at most 1,000,000,000 and at most 2 decimals; due dates must be real calendar dates from the year 2000 to 2100; text fields have length limits; bodies over 64 KB get 413; an unreadable request address gets 400 instead of crashing the server; a busy or invalid port (`--port` or `PORT`) gives a one-line message that suggests the next port. Three more checks cover the fixed version only: `createApp` returns `demoMode` (true when no key is set) so the start-up line can say so; with no invoices the summary cards carry no "No invoices yet" text (the table holds the one message); and the reminder email text includes the invoice amount. `tests/hardening.test.js` has 53 tests and `tests/launcher.test.js` has 3, for these checks, the plain error labels, the content-type check, the new-invoice panel, the button guards and the test launcher.
