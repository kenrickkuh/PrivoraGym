# PRIVORA

**YOUR SPACE. YOUR SESSION. YOUR PERFORMANCE.**

A complete platform for a self-service private fitness club: a public website, an installable mobile web app (PWA) for customers, and a secure administrator dashboard. It covers the whole flow from registration to payment to a digital door credential.

## Quick start

```bash
npm install
npm start            # http://localhost:3000
npm test             # end-to-end API tests (isolated temp database)
```

| Area | URL |
|---|---|
| Website | `/` |
| Customer app (PWA) | `/app/` |
| Administrator dashboard | `/admin/` |

On first start the server creates:
- An administrator account. The defaults are `admin@privora.be` / `PrivoraAdmin!2026`; override them with `ADMIN_EMAIL` and `ADMIN_PASSWORD` and change the password after first login.
- Default business settings: €40/hour incl. VAT, 21% VAT, 60-minute sessions, opening hours, cancellation policy, loyalty rule, plus the Bronze, Silver and Gold Experience corporate packages and the public code `WELCOME10`.
- **Sample data** (when `SAMPLE_DATA` is not `false`): six sample customers (`…@sample.privora.be`, password `SamplePass2026`), three weeks of bookings, open sessions you can join, and the sample corporate account "Northbay Advisory (sample)". Everything is flagged as sample in the database and the admin UI. To remove it, use **Admin → Settings → Remove all sample data** or run `npm run clear-sample`.

## What runs now and what still needs credentials or hardware

| Capability | Status |
|---|---|
| Accounts, roles, email verification, password reset | ✅ Working |
| Booking calendar, private/open sessions, price splitting, double-booking prevention | ✅ Working, validated server-side |
| Prepaid wallet: top-up, bookings paid from balance, refunds back to the wallet | ✅ Working |
| Discount codes, loyalty rewards, corporate credits | ✅ Working |
| Admin: bookings, customers, finance, discounts, corporate, settings | ✅ Working |
| Access credentials (PIN and QR, time-limited, revoked on cancellation) | ✅ Issued and validated by the server |
| PWA install (manifest, icons, splash screens, service worker) | ✅ Working; HTTPS required outside localhost |
| **Payments** | ⚠️ **TEST MODE** until you set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Real Stripe Checkout is already implemented; see `docs/INTEGRATIONS.md`. |
| **Email delivery** | ⚠️ Emails are stored and visible under Admin → Notifications until you set `SMTP_*` |
| **Physical door lock** | ⚠️ Integration-ready. No lock is connected yet, and the UI says so. |
| Push notifications | Prepared: service-worker handler and subscription storage. Sending needs VAPID keys. |

Test mode is never presented as a real payment. The checkout screen, the receipts and every transaction record are labelled "TEST MODE — no money charged". Test payments are refused in production unless `ALLOW_TEST_PAYMENTS=true`.

## Booking rules (server-side)

- **Duration:** customers book at least 1 hour, then per extra half hour (1 h, 1.5 h, 2 h, … up to the maximum, 4 h by default; *Admin → Settings*: `step_minutes`, `max_duration_minutes`). Start times are every half hour within the opening hours. The price is the hourly price pro rata: €40 per hour, so 1.5 h = €60, 2 h = €80. The app's week calendar has a row per half hour (a booking is one block); tapping a free half hour selects 1 hour from there (the minimum; a half hour alone can never be booked), tapping a later half hour on the same day stretches the selection to it, and − / + change it per half hour; the bar under the calendar shows the time, duration and price and opens the booking sheet (where the duration can still be changed). A free half hour with less than 1 hour after it is shown but cannot be booked. The admin week calendar shows two bookings in one hour (e.g. 20:00–21:30 and 21:30–22:30) side by side with their times.

- **Private session:** the customer pays the full slot price and the slot is removed from availability. A private session cannot be joined.
- **Wallet:** customers top up a prepaid PRIVORA wallet through Stripe (minimum, maximum and quick amounts are set in Admin → Settings → Wallet). Every booking is paid from the balance inside the booking transaction, so it is confirmed instantly; with too little balance the booking is refused (`402 insufficient_balance`) and nothing is reserved. Refunds of wallet payments (cancellations, open-session price drops) are credited back to the wallet immediately, so there are no card refunds and no refund fees. Card fees apply only to top-ups. The ledger (`wallet_transactions`) is append-only and can never go below zero. Admins can credit or debit a wallet with a mandatory note, and in exceptional cases pay a balance back to the card by refunding top-ups.
- **Booking in the app (week view):** *Book* opens on a week calendar (Mon–Sun × opening hours). Free hours show the private price, hours with an open session show the number of participants and the price to join, your own bookings are marked *You*, booked or blocked hours are greyed out. Day headers show how many open sessions that day has. Beside the calendar (below it on a phone) a side panel lists the week's open sessions with places left and the join price. Tap a free hour to book it private or open, tap an open session to join. *Day* keeps the day list; *Open sessions* lists all of them. Data: `GET /api/availability/week?date=`.
- **Open session:** the host pays the full price, so a session is never confirmed underpaid. Each person who joins pays `price ÷ participants` (€20, €13.33, €10). The moment a joiner is confirmed, earlier participants get the difference back in their wallet, so everyone ends up paying an equal share. Rounding cents go to the earliest participants, so shares always add up exactly to the slot price. Refunds can never take the total collected below the slot price minus any discounts. If a participant leaves, the others are never charged more.
- **Capacity and races:** every check-and-write runs inside one serialised SQLite transaction (`BEGIN IMMEDIATE`). A partial unique index also guarantees one active reservation per slot. The test suite fires two simultaneous requests for the last place and asserts exactly one succeeds.
- **Top-ups:** a top-up checkout expires after 30 minutes. If the money still arrives after that, it is credited anyway.
- **Cancellation:** cancelling at least 4 h before the session refunds the full price to the wallet automatically; later cancellations are not refunded (configurable in Admin → Settings → Cancellation & refunds). Corporate hours are restored ≥ 4 h before. Cancelling revokes the access credential immediately.
- **Access pass:** the PIN and QR code are only returned by the API (and only rendered in the app) from 5 minutes before the start (Admin → Settings → Access, “QR/PIN visible & door open”). Before that the app shows a lock with a countdown; the QR endpoint answers `403 not_yet_available`. PINs are never emailed.
- **Revenue reporting:** an open session counts once at its full price. When someone joins, the participants' shares are rebalanced inside the wallet, but those internal adjustments are netted out of revenue and are not listed as refunds. Only real refunds (cancellations, admin refunds) reduce revenue, on the date of the refund. Wallet top-ups are prepaid balance, not revenue. Admin → Finance shows revenue incl./excl. VAT, VAT per quarter and revenue per session.
- **VAT:** every amount is stored as gross, net and VAT, in integer cents. Each reservation keeps the price and VAT rate that applied when it was booked. Top-ups are recorded as prepaid balance (no VAT, not revenue); revenue and VAT are recorded on each booking paid from the wallet, and every booking has its own receipt. Have your accountant confirm this treatment for your situation.

## Blocking time and fixed company sessions (admin)

- **Kalender (week view):** the default calendar shows a whole week (Mon–Sun × opening hours) with bookings, open sessions, blocked hours and fixed company sessions in different colours. Click or drag over free hours to select them, choose *Iedereen — geblokkeerd* or a company, and click **Blokkeren**. Select blocked hours the same way and click **Vrijgeven** to free them. The *Dag* switch keeps the detailed day planner.
- **Fixed company sessions:** company hours are not a balance that employees spend. They are fixed time slots agreed with the company and blocked by the owner, for the company. Nobody can book them in the app, the company's own employees included. Employees see their company's upcoming fixed sessions on the home screen and under Profile → Company.
- **Vaste uren inplannen (per company):** creating a company account opens a weekly grid (Mon–Sun × opening hours) straight away. Click or drag the agreed hours and click *Opslaan & blokkeren*: adjacent hours become one weekly rule and are blocked every week up to the booking horizon. The package is the maximum: once its hours per week are selected, the other hours are greyed out and cannot be added (remove one first). The server enforces the same limit for the planner, for company rules on Vaste blokkeringen (`package_limit`) and for one-off company blocks in the calendar (per week). Change the pattern any time with *Vaste uren wijzigen* on the company page, *Inplannen / Wijzigen* in the company list, or on Vaste blokkeringen. Hours already booked by customers are skipped and listed; hours fixed for someone else cannot be selected.
- **Fixed until the company cancels:** a company's fixed hours have no end date and stand in the calendar a year ahead (rolled forward hourly). They cannot be released from the calendar, the day planner or Vaste blokkeringen (`company_fixed`). Clicking them opens the company planner, where the agreed pattern can be changed. When the company account is set to *cancelled* (opgezegd), all its rules stop and every future company hour is freed.
- **Company door code:** every company has one unique door code (4–10 digits) that its employees share. The owner enters it when creating the company (empty = random) and can change it on the company page (*Code wijzigen*); the old code stops working at once. The code opens the door only during the company's fixed hours (from the early-entry minutes before the start until the grace minutes after the end) and only while the account is active. Employees see it in the app under Profile → Company. Door checks with a company code are logged in Toegangsbeheer as *bedrijfscode*. A company code can never be the same as a company's or an active personal code.
- **Vaste blokkeringen:** weekly rules (e.g. every Tuesday and Thursday 12:00–14:00 for company X, optional start and end date). Occurrences are stored as blocked slots up to the booking horizon and rolled forward hourly. Slots that were already booked are skipped and listed. Releasing one occurrence keeps it free; stopping a rule frees all its future occurrences (bookings already made stay). The card *Vaste uren per bedrijf* compares the planned weekly hours with each company's package.

## Earnings (admin overview)

The overview opens with **Opbrengst · excl. btw** (Dag / Week / Maand, browse with the arrows):

Everything that is booked or planned counts at once, on the day of the session, also when that day is still to come.

- **Privéboekingen**: bookings by customers, excl. VAT, on the session day, after refunds (a cancelled booking with a refund drops out again).
- **Bedrijven**: a company that took a package counts at its full package price excl. VAT every month, from its start day as long as it is a customer (a cancelled company until the end of its last paid period); per day that is the monthly price ÷ the days of the month. Paid or not (payment status is under Betalingen bedrijven). Its fixed hours show as hours.
- **Totaal**, a goal bar with the four steps (break-even = costs + loan, + pay, 6 h/day, 10 h/day, scaled to the period) and a chart per day (private and companies stacked, with the daily goal line).

- **Bezetting** (occupancy): booked private hours + company package hours ÷ every open hour of the period (24/7 = 24 h a day). A package counts with its full hours (hours per week × 4 a month, spread over the days) as long as no weekly plan exists; once it is planned, the planned hours count. The marks on the bar (break-even, pay, goal) are the hours at which the revenue above reaches that amount, so bar, status, "% of your goal" and "nog X u" always agree with the euro figures, package money included. For a week or month each day gets a cell coloured on that day's revenue against a day's share of the steps (future days without a private booking stay grey).

The week and month ratings of the goals panel (right below) use the same figure. Goals in hours per day count 7 rental days a week and 30 a month (open 24/7; set in Settings → Doelen). The tiles further down (payments received, paid company invoices) are cash in, incl. VAT, and are labelled as such. The VAT overview below (based on payments) is for the VAT return.

## Company packages

| Package | Fixed sessions | Hours / week | Per month (4 weeks) excl. VAT | incl. 21% VAT |
|---|---|---|---|---|
| Bronze | 1 day × 2 h | 2 | €320 | €387.20 |
| Silver | 3 days × 2 h, 5% package discount (€38/h) | 6 | €912 | €1,103.52 |
| Gold Experience | 5 days × 2 h, 10% package discount (€36/h), +15% employee code | 10 | €1,440 | €1,742.40 |

All at €40 per hour excl. VAT before the package discount. In Bedrijven → Pakketten the owner sets days per week, hours per session, the hourly price excl. VAT and the package discount %; the monthly price is worked out from them. The planner allows at most that many days, with one unbroken session per day (e.g. 10:00 – 12:00); the server checks the same. Existing databases are switched once from the old Bronze / Platinum / Elite packages (accounts keep their package; invoices already made keep their amount).

## Opening hours

PRIVORA is open 24/7 by default (every day 00:00–24:00; existing installs were switched once). Settings → Opening hours has a **24/7 open** button; a closing time of 00:00 means midnight. The calendar and day planner show every slot as start – end (10:00 – 11:00).

## Finance (Financiën) · for the accountant

Per month, quarter or year (browse with the arrows), on one basis: bookings on the day they are paid, company packages on the invoice date, refunds and open-session corrections as credit notes on the day of the refund.

- **Omzet excl. btw**, **Btw te betalen**, **Ontvangen op je rekening** (Stripe, bank, manual) and **Klantentegoed** (prepaid wallet balance, owed to customers).
- **Btw-aangifte** (indicative): grids 01/02/03 (base at 6/12/21%), 54 (VAT due), 49/64 (credit notes) and the amount to pay.
- **Omzet per soort**, **Geld binnen en buiten**, the wallet movements (opening balance → closing balance) and open company invoices.
- **Verkoopdagboek**: every sale and credit note, filterable, with a CSV export (semicolon separated, decimal comma: opens directly in Excel) — `GET /api/admin/accounting?kind=month|quarter|year&date=YYYY-MM-DD[&format=csv]`.

The overview's **Binnengekomen & btw** panel (at the top; per day, week, month, quarter or year) shows the same bookings, with the number of bookings, hours rented and the packages. Company invoices are placed differently there, to give a real picture of each month: an invoice counts in the month that holds the middle of its billing period (the month it mostly covers), so a company counts exactly once a month, even when its next invoice was already made in advance (14 days before). Finance keeps the invoice date, as the VAT return requires.

Under it, **Doelen** (day, week and month) measures every step against the month: the month amount ÷ the days of the month is the daily share. For a day or week it shows the daily share, the backlog or surplus of the earlier days / weeks of that month (what they should have brought minus what they brought: too little is added to today's or this week's target, too much is taken off), the target for the period, what it brought, what is still to get (or how much too much), and for the rest of the month what is needed per day and per week. The month view shows the month amount, what came in so far, the package money still to come (certain), what is still missing and per day / per week for the rest of the month. Basis: excl. VAT, bookings on the day they are paid minus credit notes, company packages per day (package price ÷ days of the month).

## Company payments (admin overview)

Companies pay in advance: the invoice for a period must be on the owner's account on the **last day of the month before** the month in which the period starts (period from 7 January → due 31 December). The very first invoice is due on the day it is made.

- The invoice for the next period is made and emailed automatically 14 days before it is due (with the due date in the email).
- The overview shows **Betalingen bedrijven**: overdue invoices (red, days late, also as a warning at the top), invoices due soon, and recently received payments. The company list has a *Betaling* column and every company page shows each invoice with its due date and status.
- After checking the bank account, click **Betaald** and enter the day the money arrived: the invoice becomes *Betaald op tijd* or *Betaald · n d te laat*. *Toch niet betaald* undoes it.
- An invoice still open the day after its due date gets one automatic reminder email; *Herinnering mailen* sends one by hand.

## Income & VAT (admin overview)

The overview opens with **Inkomsten & btw**: everything that came in, per week, month, quarter (VAT return) or year, with previous periods to browse. Three figures: received (incl. VAT), VAT to set aside and pay to the tax office, and the owner's income excl. VAT. A table splits them into **Individueel** (sessions and open sessions, after refunds, dated on the booking day) and **Bedrijven** (paid package invoices, dated on the payment day). Wallet top-ups only count once they are spent on a booking.

## Revenue goals (admin overview)

The overview opens with **Omzet & doelen**, measured on revenue **excluding VAT** (income tax on the yearly profit is not taken into account), dated on the day the money comes in. Four steps, per week and per month. The costs come first:

1. Break-even — operating costs PRIVORA (€2.500/month) + the loan repayment (€75.000 over 10 years at 5%: €795/month) = €3.295
2. + Own pay — the owner's salary, a cost for the company (€2.115/month), cumulative €5.410
3. 6 rented hours per day (6 × hourly price excl. VAT × rental days)
4. 10 rented hours per day (ultimate goal)

Every step also shows its average in hours per day (amount ÷ price excl. VAT ÷ rental days). For the running week or month, each step not yet reached shows what is missing in euros and hours, and the extra hours per day to book in the days that are left (today included); the *Volgende stap* box says what to aim for per day. The goal bar itself shows, inside or right after the gold fill, the current average in hours per day (revenue ÷ price excl. VAT ÷ rental days, so it lines up with the marks) and what to aim for: the next step in hours per day and the extra hours per day for the days left.

**Op schema** (running week or month): for a step (the next one by default; switch with the chips) the box shows the hours per day it asks, whether the days before today are ahead or behind (what they should have brought minus what they brought, revenue ÷ price excl. VAT, packages included), what is already booked today, and so how many hours are still to book *today* to be back on schedule (today's share + the backlog of earlier days − what today already has). Each step tile shows the same in one line. Example: break-even asks 3 h a day; yesterday brought 1 h instead of 3, today has 2 h → today still 3 h.

Cost steps per week = monthly × 12 ÷ 52; hour steps per week = hours × price excl. VAT × rental days per week. A Week / Maand switch shows one week or one month in detail; previous weeks and months can be browsed (achieved / not achieved per step), and every week and month gets a rating: Uitstekend (≥ 10 h/day), Goed (≥ 6 h/day), Loon verdiend (≥ €5.410), Break-even (≥ €3.295), Onder break-even (≥ €1.500), Slecht (< €1.500). All values are editable in Admin → Settings → Doelen & kosten.

**Caching:** HTML, CSS and JS are served with `Cache-Control: no-cache` (ETag revalidation) and the service worker fetches code network-first, so a deploy never shows new pages with old styles.

## Languages

The customer website and app are in English by default; customers can switch to Dutch (EN/NL toggle in the site header, on the login screens and under Profile → Language). The choice is stored in the browser and on the account, and emails are sent in the customer's language. The admin dashboard is always Dutch.

Translations live in `public/assets/js/i18n-nl.js`: keys are the exact English UI text, values the Dutch text; `{0}`, `{1}`… stand for numbers, amounts and times. To find untranslated text, open the site in Dutch and run `window.__i18nMissing` in the browser console. Email templates (EN and NL) are in `server/lib/notify.js`.

## Architecture

```
server/
  index.js            Express app, security headers, CSRF origin check, webhook, background jobs
  db.js               SQLite schema (node:sqlite) and transaction helper
  seed.js             Roles, defaults, packages, admin, flagged sample data
  lib/booking.js      Booking engine: slots, quotes, create/join, confirm, rebalance, cancel, expiry, loyalty, reminders
  lib/payments.js     Stripe Checkout for top-ups (REST), webhook signature check, refunds, test sandbox
  lib/wallet.js       Prepaid wallet ledger (balance, debit, credit, history)
  lib/discounts.js    Code validation (personal/public/corporate, limits, expiry)
  lib/corporate.js    Memberships, weekly balances, debits/credits, invoices, renewals
  lib/access.js       Credentials, door-side validation, lock-provider adapters
  lib/notify.js       Branded email templates, SMTP or stored log
  lib/settings.js     Validated, DB-stored business settings
  lib/auth.js         scrypt passwords, sessions, roles and permissions, one-time tokens, rate limits
  routes/             auth, customer, admin APIs
public/
  index.html          Website
  app/                Customer PWA (mobile-first, bottom navigation)
  admin/              Administrator dashboard
  assets/             Design system CSS + ES-module JS (no build step)
  manifest.webmanifest, sw.js, icons/
tests/api.test.js     End-to-end journey and edge-case tests
```

**Data model:** users, customer_profiles, roles, role_permissions, sessions, auth_tokens, settings, reservations, reservation_participants, payments, refunds, wallet_transactions, discount_codes, discount_usages, loyalty_awards, corporate_packages, corporate_accounts, corporate_employees, package_balances, corporate_usage, corporate_invoices, access_credentials, access_events, notifications, push_subscriptions, contact_messages, audit_log.

**Security:**
- Passwords are hashed with scrypt.
- Sessions use HTTP-only SameSite cookies (with the `Secure` flag in production).
- Permissions are checked per role on every admin route.
- Customers can only read their own bookings, payments and credentials, and see only the first names of co-participants.
- State-changing requests require same-origin JSON.
- Login, registration and booking endpoints are rate-limited.
- The Content-Security-Policy contains no inline scripts.
- Uploaded images are checked by file signature.
- Every admin action is written to the audit log.

## Deployment (www.privora.be)

1. Build and run the Docker image, or run `npm start` under a process manager. Persist the `/data` volume, which holds the SQLite database and uploads.
2. Put it behind an HTTPS reverse proxy (Caddy, nginx or a managed platform) for `www.privora.be`. HTTPS is required for PWA installation and secure cookies.
3. Set `APP_URL=https://www.privora.be`, `NODE_ENV=production`, `SAMPLE_DATA=false` and the credentials from `.env.example`.
4. Configure Stripe and SMTP, and later the door hardware, as described in `docs/INTEGRATIONS.md`.

SQLite in WAL mode is enough for a single club. The data-access layer is plain SQL, so it can be moved to PostgreSQL when Privora runs several locations.
