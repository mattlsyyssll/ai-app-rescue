# AI app rescue: a broken AI-built app, the fix, and tests that prove it

A small invoice dashboard built the way AI coding tools often build things: it looks done, and it breaks when a real person uses it. This folder holds the broken version, the fixed version, a short write-up, and 15 tests. On the broken version 10 tests fail. On the fixed version all 15 pass. A second set of 56 hardening tests (bad input, large bodies, port in use) is described below.

![The fixed invoice tracker with demo data, 1440 px wide](docs/screenshot-1440.png)

The fixed version, running with the demo invoices (invented data). The "Add invoice" button opens the form for a new invoice; Cancel or Esc closes it. A phone-width view is in [`docs/screenshot-375.png`](docs/screenshot-375.png). The open form is in [`docs/screenshot-form-1440.png`](docs/screenshot-form-1440.png). Both versions use the same page and the same stylesheet, so the only differences you can see are the three bugs below.

## What it shows a business

A half-built app from Claude Code (or any AI tool) usually fails in the same few ways. This case has three common ones:

| # | Bug | What goes wrong for the customer |
|---|-----|----------------------------------|
| 1 | Missing `await` on a save | The app says "created" before the save finishes. A failed save or duplicate is hidden. On Node 20 a duplicate number crashes the whole server. |
| 2 | Empty state not handled | A new customer with no data sees an empty dashboard: no totals, no rows, no message. |
| 3 | Secret in client code | The email provider key is readable by anyone using "view source". |

The write-up, [`WRITEUP.md`](WRITEUP.md), pastes the real code before and after for all three bugs, and gives the risk of each bug in plain words.

## Run it in 2 commands (Node 20 or newer, nothing to install)

Get the code first:

```
git clone https://github.com/mattlsyyssll/ai-app-rescue.git
cd ai-app-rescue
```

Then:

```
npm run test:before     # broken version: 10 of 15 tests fail
npm test                # fixed version: 15 of 15 tests pass
```

Optional: 56 extra hardening tests (bad input, oversized bodies, unreadable addresses, port in use, command-line options, the test launcher, the new-invoice panel). They pass on the fixed version. On the broken version 45 pass and 11 are skipped, because they test the fixes, including the reminder route, that only the fixed version has:

```
npm run test:hardening           # fixed version: 56 of 56 pass
npm run test:hardening:before    # broken version: 45 pass, 11 skipped
```

To see the app in a browser, start one version with a command below and open http://localhost:3000 (add `-- --port 3001` to choose a port). Stop it with Ctrl+C. If the port is busy, the server says so, suggests the next port, and exits.

```
npm start               # fixed version
npm start -- --port 3001        # fixed version on another port
npm run start:before    # broken version
npm start -- --empty             # fixed version with an empty database: totals at zero and "No invoices yet."
npm run start:before -- --empty # broken version with an empty database: an empty dashboard (Bug 2). Run both on different ports to compare side by side.
```

The environment variables `PORT` and `SEED_DEMO_DATA=0` also still work on macOS and Linux. The options after `--` work on every system.

## Test results

Broken version (`npm run test:before`):

```
ℹ tests 15
ℹ pass 5
ℹ fail 10
✖ waits for the save to finish before it answers 201
✖ answers with an error, not 201, when the save fails
✖ answers 409 when the invoice number already exists
✖ has no key, token or password in any file the browser downloads
✖ sends the reminder from the server, using the key from the environment
✖ never sends the key back to the browser, even when the email provider fails
✖ records the reminder in demo mode when the key is missing, and sends nothing
✖ works out a summary when there are no invoices, or only paid ones
✖ shows an empty-state message in the table instead of a blank table
✖ writes a plain summary line with no NaN or undefined
```

Fixed version (`npm test`):

```
▶ Invoice API: behaviour that already worked
  ✔ lists the invoices that exist
  ✔ rejects an invoice with no customer
  ✔ rejects an amount of zero or less
▶ Bug 1: missing await (the server answers before the save has finished)
  ✔ waits for the save to finish before it answers 201
  ✔ answers with an error, not 201, when the save fails
  ✔ answers 409 when the invoice number already exists
▶ Bug 3: secret in client code (anyone can read it with "view source")
  ✔ has no key, token or password in any file the browser downloads
  ✔ sends the reminder from the server, using the key from the environment
  ✔ never sends the key back to the browser, even when the email provider fails
  ✔ records the reminder in demo mode when the key is missing, and sends nothing
▶ Dashboard: behaviour that already worked
  ✔ adds up what is outstanding and counts overdue invoices
  ✔ escapes HTML in customer names
▶ Bug 2: unhandled empty state (a new customer with no invoices sees a broken page)
  ✔ works out a summary when there are no invoices, or only paid ones
  ✔ shows an empty-state message in the table instead of a blank table
  ✔ writes a plain summary line with no NaN or undefined
ℹ tests 15
ℹ pass 15
ℹ fail 0
```

The 5 tests for behaviour that already worked pass on both versions. They show the fixes did not break anything.

## Check in a real browser

Headless Chrome was used to load the real page with an empty database. Broken version: an empty dashboard, with no totals, no rows and no message. Fixed version: "No invoices yet. Add your first invoice to start tracking it."

## What is real and what is not

| Part | Status |
|---|---|
| The three bugs, the fixes, the 15 tests | Real. Run them yourself with the two commands above. |
| Bug 2 on the real page | Checked in headless Chrome (see above). |
| Reminder email | **Not real.** The provider address is a placeholder (`mail.example.invalid`). Tests use a fake `fetch`. No email is sent and no network call is made in tests. Without a key, "Send reminder" only records the reminder in the server log (demo mode). |
| Secret in `before/` | A made-up string. It matches no real provider. |
| Clicking "Send reminder" in the browser | Covered by tests that run the page script in a fake page. Real browser click not repeated by the test suite. |
| Storage | In memory. Data resets when the server restarts. |
| Login and users | None. Out of scope for these three bugs. |

## Using the reminder feature

The server reads the email provider key from the environment. It is never stored in a file or sent to the browser:

```
export EMAIL_API_KEY=your-key-here
npm start
```

Without the key the server runs in demo mode, and its start-up line says so. "Send reminder" sends nothing, writes one line to the server log, and the page shows "Reminder for INV-1001 recorded (demo mode: no email sent)".

Setting the key is not enough to send real email. The provider address in `after/app.js` (`EMAIL_ENDPOINT`, line 3) is a placeholder, `mail.example.invalid`, which never resolves, so with a key set the server answers 502 ("Could not reach the email provider"). Replace it with your email provider's real send address first.

The demo invoices are dated from today: one overdue, one paid, one due in a week. Amounts show with thousands separators and two decimals, for example `$1,200.00`.

## Folder map

| Path | What it is |
|---|---|
| `before/` | The broken app |
| `after/` | The fixed app |
| `before/public/style.css`, `after/public/style.css` | The one stylesheet. The two copies are identical, and a test checks that. |
| `docs/` | Screenshots of the fixed app: 1440 px, 375 px, and the open form at 1440 px |
| `tests/` | The 15 tests, plus `hardening.test.js` and `launcher.test.js` with 56 extra tests. `scripts/run.js` picks the version (it sets `APP_VERSION` itself, so it works on Windows, macOS and Linux). |
| `scripts/` | `run.js`, the test launcher that the npm test scripts use |
| `WRITEUP.md` | Before and after, bug by bug |

## License

MIT. See [`LICENSE`](LICENSE). All data is invented. No real people, keys or contact details.
