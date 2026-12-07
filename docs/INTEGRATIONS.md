# Integrations: what you need to provide

## 1. Stripe payments (required before taking real money)

1. Create a Stripe account for Privora BV and activate **Bancontact**, cards, Apple Pay and Google Pay under Payment methods.
2. In Developers → API keys, copy the secret key: `sk_test_…` first, then `sk_live_…`. Set it as `STRIPE_SECRET_KEY`.
3. In Developers → Webhooks, add the endpoint `https://www.privora.be/api/webhooks/stripe` with these events:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.expired`

   Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
4. Restart the server. The admin overview then shows "Stripe (test)" or "Stripe (live)", and the test sandbox is switched off automatically.

How it works:
- Stripe is used only to **top up the PRIVORA wallet**. The server creates a Checkout Session for the amount, which expires after 30 minutes.
- The wallet is credited only after a verified webhook, or after a server-side retrieval of the session when the customer is redirected back. The redirect URL alone is never trusted. A payment that arrives after the session expired is still credited.
- Bookings are paid from the wallet balance, so they cost no card fee. Shared-session rebalancing and cancellations credit the wallet directly, with no Stripe refund.
- Only when an admin chooses **Pay back to card** on a customer is a top-up refunded through `POST /v1/refunds`. Failed refunds are listed under Admin → Finance and can be retried.
- Corporate invoices are generated and tracked in the admin dashboard. Collecting them through Stripe Invoicing, or bank transfer with "Mark paid", is a business choice.

## 2. Email (SMTP)

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`. Postmark, Mailgun, Amazon SES and Brevo all work. Add SPF, DKIM and DMARC records for privora.be.

Templates already in place:
- Email verification
- Welcome
- Password reset
- Booking confirmation (with PIN)
- Payment receipt (net / VAT / gross)
- Wallet top-up
- Reminder (24 h before by default)
- Cancellation and refund
- Shared-session price drop (credited to the wallet)
- Discount and loyalty code
- Corporate invitation
- Corporate invoice

## 3. Door access hardware

Each confirmed participant receives a unique credential:
- a 6-digit PIN, unique among overlapping windows;
- a QR token in the form `PRIVORA:ACCESS:<token>`;
- a validity window from 10 minutes before the start to 10 minutes after the end, both configurable.

The credential is revoked as soon as the booking is cancelled, and every check is recorded in the access log.

There are two ways to connect a lock.

**Option A: controller calls Privora (online check).** Set `ACCESS_DEVICE_KEY` and have the door controller or QR reader call:

```
POST /api/access/verify
X-Device-Key: <ACCESS_DEVICE_KEY>
{ "pin": "123456" }  or  { "token": "PRIVORA:ACCESS:…" }
→ { "result": "granted" | "denied", "reason": "ok" | "not_yet_valid" | "expired" | "revoked" | … }
```

**Option B: push codes to a cloud lock.** Implement the adapter for the vendor in `server/lib/access.js` (`PROVIDERS`). The flow is:
- on `issueCredential`, create a time-limited keypad code through the vendor API;
- on `revokeForParticipant` or `retimeForReservation`, delete or update that code.

Credentials each vendor needs:

| Vendor | Credentials |
|---|---|
| Nuki | Web API token and smart lock ID |
| SALTO KS | Client ID and secret, site ID |
| igloohome | API key and device ID |

Until the hardware is connected, the app and the admin dashboard state that the door does not read the credential automatically.

## 4. Push notifications (optional)

The service worker already handles `push` and notification clicks, and `/api/me/push-subscription` stores subscriptions. To start sending:
1. Generate VAPID keys.
2. Add a sender that uses the `web-push` package.
3. Enable the option in Settings → Notifications.

iOS supports web push only for installed home-screen apps (iOS 16.4 and later).

## 5. App Store and Google Play (later)

The PWA is store-ready:
- **Google Play:** package it as a Trusted Web Activity with Bubblewrap or PWABuilder. You need to host `/.well-known/assetlinks.json`.
- **iOS App Store:** wrap it with Capacitor and add native value, such as push notifications and Wallet passes for the access credential, to meet Apple's guideline 4.2.

Both use the same backend, accounts and database.
