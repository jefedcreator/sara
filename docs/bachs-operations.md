# Bachs Connect Operations Runbook

This runbook covers deployment, scheduling, monitoring, incident response, rollback, key rotation, privacy/retention, and sandbox release verification for Sara's Bachs Connect payments integration.

---

## 1. Environment & Deployment Configuration

All Bachs configuration is **server-only** and validated at boot by `src/env.js`. Never expose any Bachs variable with a `NEXT_PUBLIC_` prefix or pass private keys as Docker `ARG` build arguments.

| Variable | Allowed values | Purpose |
| --- | --- | --- |
| `BACHS_ENV` | `sandbox` \| `live` | Selects Bachs environment and scopes `MerchantAccount` and `Payment` references (`bachs:<env>:<chargeId>`). |
| `BACHS_CHECKOUT_MODE` | `off` \| `pilot` \| `all` | Controls new Bachs checkout issuance. Setting `off` stops new checkouts while keeping webhook ingestion and recovery active. |
| `BACHS_API_KEY` | secret string | Server API key for Bachs Connect API calls. |
| `BACHS_WEBHOOK_SECRET` | secret string | HMAC secret used to verify `X-Bachs-Signature-V2` on `POST /api/webhooks/bachs`. |
| `BACHS_PLATFORM_FEE_BPS` | optional integer `0..9999` | Platform fee in basis points (omit for `0` bps). |
| `CRON_SECRET` | secret string (`openssl rand -hex 32`) | Bearer token authenticating `POST /api/cron/payments` and `GET /api/cron/booking-reminders`. |

### Environment Separation
- Maintain completely separate credentials (`BACHS_API_KEY`, `BACHS_WEBHOOK_SECRET`), application origins (`NEXT_PUBLIC_APP_URL`), databases, and Bachs webhook endpoints (`<APP_URL>/api/webhooks/bachs`) for `sandbox` (staging) and `live` (production).
- `deploy/deploy.sh` executes `DB_SYNC_CMD='npx prisma migrate deploy'` **before** restarting `pm2` (`start_app`). `compose.production.yaml` similarly runs a dedicated one-shot `migrate` service (`target: build`, `./node_modules/.bin/prisma migrate deploy`) that must finish (`condition: service_completed_successfully`) before `app` starts.
- Verify release wiring before any deploy with:
  ```bash
  node scripts/check-bachs-release.mjs
  ```

---

## 2. Authenticated Payment Recovery Scheduler

`POST /api/cron/payments` runs `runPaymentBatch(new Date())`, which leases and processes due `PaymentEvent` and `PaymentEffect` rows and runs `reconcile()`.

- **Auth:** Fails closed unless `CRON_SECRET` is configured and presented as `Authorization: Bearer <CRON_SECRET>` (constant-time SHA-256 comparison).
- **Response:** Aggregate counts only (`{ status: 200, message: "Payment recovery batch complete", data: { processed, review } }`).
- **Timeouts & leasing:** Worker uses `DEFAULT_HOST_BUDGET_MS = 45_000` (45s) and `DEFAULT_LEASE_MS = 60_000` (60s), with bounded batch size (`MAX_PAYMENT_BATCH_SIZE = 25`) and exponential backoff capped at 1 hour (`MAX_PAYMENT_RETRIES = 8`).

Install on the deploy host (`crontab -e`) with `flock` to prevent overlapping runs and `--max-time 50` so each invocation finishes cleanly within the 1-minute cadence:

```cron
* * * * * flock -n /tmp/sara-cron-payments.lock bash -c 'SECRET=$(sed -n '\''s/^CRON_SECRET="\(.*\)"$/\1/p'\'' /srv/sara/shared/.env); curl -fsS -X POST --max-time 50 -o /dev/null -H "Authorization: Bearer $SECRET" http://127.0.0.1:3003/api/cron/payments'
```

---

## 3. Monitoring & Alerting

Track these operational signals continuously in logs (`pm2 logs sara`, `[payments:ops-review]`, `[payments:reconcile]`) and PostgreSQL queries:

| Signal | What to measure | Action threshold |
| --- | --- | --- |
| **Last successful batch** | Timestamp of last HTTP 200 from `POST /api/cron/payments` | Alert if > 3 minutes stale |
| **Oldest pending item** | `MIN(createdAt)` where `PaymentEvent.state = 'PENDING'` or `PaymentEffect.state = 'PENDING'` | Alert if > 5 minutes old |
| **Unmatched paid charges** | `PaymentEvent` (`eventType = 'checkout.completed'`, `state = 'REVIEW'`) or `CheckoutAttempt` (`state = 'REVIEW'`) | Any count > 0 |
| **Payout failures** | `PaymentEvent` with `eventType = 'payout.failed'` or `MerchantAccount.payouts = false` after being active | Any event |
| **Account restrictions** | `MerchantAccount` rows in `RESTRICTED` or `CLOSED` state | Any transition from `ACTIVE` |
| **Review queue counts** | Counts of `PaymentEvent`, `CheckoutAttempt`, and `PaymentEffect` in `state = 'REVIEW'` | Any count > 0 |
| **Fee drift** | Difference between `BACHS_PLATFORM_FEE_BPS` and realized `Payment.platformFee / Payment.amount` on recent settled charges | Any unexpected discrepancy > 1 kobo rounding |

---

## 4. Rollback & Kill-Switch Procedure

### Fast Checkout Kill Switch (Zero Code Rollback)
To stop issuing new Bachs checkouts immediately while allowing in-flight payments, webhooks, and recovery batches to complete safely:
1. Edit `/srv/sara/shared/.env` and set `BACHS_CHECKOUT_MODE="off"`.
2. Reload the process with updated environment:
   ```bash
   cd /srv/sara/current
   APP_NAME=sara APP_PORT=3003 pm2 startOrRestart deploy/ecosystem.config.cjs --update-env
   pm2 save
   ```
3. Keep `POST /api/webhooks/bachs` and the `POST /api/cron/payments` scheduler running so late-arriving charges and retries still settle.

### Application Release Rollback
If a release misbehaves after passing `/api/health`, follow the symlink rollback in `deploy/README.md`:
```bash
ls -1dt /srv/sara/releases/*/
ln -sfn /srv/sara/releases/<previous-sha> /srv/sara/current.tmp
mv -Tf /srv/sara/current.tmp /srv/sara/current
cd /srv/sara/current
APP_NAME=sara APP_PORT=3003 pm2 startOrRestart deploy/ecosystem.config.cjs --update-env
pm2 save
```
Note: Prisma migrations are forward-only and are not automatically reversed by a release rollback.

---

## 5. Owner Support Paths

- **Start / resume onboarding:** Owners manage payment setup in **Settings** (`GET /api/business/payments`, `POST /api/business/payments` with `action: "start" | "resume" | "refresh" | "dashboard"`).
- **Expired onboarding link:** Owner clicks **Continue setup** in Settings (`action: "resume"`), which generates a fresh single-use Bachs link without creating a duplicate account.
- **Verification regression / restriction:** When `account.updated` transitions `MerchantAccount.state` to `RESTRICTED`, new checkout issuance stops automatically. Owner uses **Update details** (`action: "resume"` → `update` link) in Settings to resolve requirements, then `action: "refresh"` or the next `account.updated` webhook restores `ACTIVE`.
- **Closed accounts & non-NGN businesses:** Direct owners to `/support`. Closed accounts cannot be reopened automatically; online collection currently supports `NGN` businesses only.
- **Payout dashboard:** Available in Settings (`action: "dashboard"`) once `state === "ACTIVE"` and `payouts === true`.
- **Legacy Mono endpoints:** `GET /api/business/mono-url` returns HTTP `410 Gone`, `/mono` redirects to `/settings`, and `POST /api/business` rejects legacy `monoCode` fields. Obsolete Mono files and packages are scheduled for removal in Task 15.

---

## 6. Webhook Replay & Reconciliation Procedure

Unresolved attempts and anomalous events stay in `state = 'REVIEW'` until manually verified. **Never** create a `Payment` row or mark a `CheckoutAttempt` `PAID` from a local timer.

1. **Compare Bachs dashboard to local records:** Match `charge_id`, connected `account`, `CheckoutAttempt.id`, gross amount, currency (`NGN`), and platform fee against `CheckoutAttempt` and `Payment`.
2. **Signed webhook replay:** If a verified charge exists in Bachs but was not delivered locally, trigger a signed `collection.succeeded` replay from the Bachs dashboard to `POST /api/webhooks/bachs`. Let `POST /api/cron/payments` process it and confirm exactly one `Payment` row exists with `reference = 'bachs:<env>:<chargeId>'`.
3. **Quarantined items:**
   - `missing_charge_id`: Locate the charge in Bachs by `checkout_id` / reference and request a corrected signed replay before touching fulfilment.
   - `invalid_currency`: Sara settles `NGN` automatically without FX conversion; resolve manually in Bachs.
   - `reconciliation:refund.*`: Original `Payment` ledger entry is preserved; adjust booking/order/invoice fulfilment and notify the owner.
   - `reconciliation:dispute.*`: Track `dueAt` from sanitized event facts, submit evidence in the Bachs dashboard before the deadline, and record the final outcome.

---

## 7. Key Rotation

- **`BACHS_API_KEY`:** Generate a new key in the Bachs dashboard, update the GitHub Actions secret `BACHS_API_KEY` (or `/srv/sara/shared/.env` for emergency rotation), redeploy/restart `pm2`, confirm `GET /api/business/payments` + `action: "refresh"` succeeds, then revoke the old key in Bachs.
- **`BACHS_WEBHOOK_SECRET`:** Update the webhook signing secret in Bachs and `BACHS_WEBHOOK_SECRET` in Sara simultaneously during a brief window. Any webhook rejected with `401` during the cutover can be safely replayed from the Bachs dashboard once the new secret is live.
- **`CRON_SECRET`:** Update `CRON_SECRET` in GitHub Actions secrets and `/srv/sara/shared/.env`, restart `pm2`. The crontab command reads `CRON_SECRET` dynamically from `/srv/sara/shared/.env` on each run, so no crontab edit is required.

---

## 8. Privacy & Retention

- **Signature-first ingestion:** `POST /api/webhooks/bachs` reads raw bytes once without a body parser and verifies `X-Bachs-Signature-V2` before parsing JSON.
- **No sensitive payload persistence:** Only allowlisted, sanitized event facts are stored in `PaymentEvent`. Raw webhook payloads, secrets, hosted checkout URLs, and bank/card credentials are never logged or stored.
- **Response caching:** Owner payment setup routes (`/api/business/payments`) return `Cache-Control: no-store`.
- **Retention:**
  - `Payment` ledger rows and linked invoices/receipts are retained for financial/accounting and dispute windows.
  - `PaymentEvent`, `PaymentEffect`, and `CheckoutAttempt` operational rows in terminal `DONE` / `EXPIRED` states may be archived/pruned after 90 days once no open `REVIEW` or dispute references them.

---

## 9. Sandbox Evidence Matrix

> **Important:** Live Bachs sandbox verification must be executed against a **staging-only deployment** with dedicated sandbox credentials and test data. Sandbox cannot establish real KYC review times or actual bank payout delivery times.

### Prerequisites (Staging Sandbox)
- [ ] Verify `GET /v1/accounts/me` succeeds with staging `BACHS_API_KEY` (`BACHS_ENV=sandbox`) and Connect is enabled.
- [ ] Configure Bachs sandbox webhook endpoint (`https://<staging-origin>/api/webhooks/bachs`) for connected-account events.
- [ ] Provision two sandbox connected accounts: one **individual** and one **company**.

### Verification Scenarios

| Exercise | Required result | Status | Sanitized evidence / notes |
| --- | --- | --- | --- |
| Onboarding, expired link, verification regression | Legitimate owner can resume and collection stops on restriction | **PENDING** | Requires staging deployment with live Bachs sandbox credentials |
| Slot, nightly, daily and owner booking | Saved terms, receipt and matching calendar entry | **PENDING** | Requires staging deployment with live Bachs sandbox credentials |
| Pickup, delivery, sold-out option | One order, correct inventory and fee lines | **PENDING** | Requires staging deployment with live Bachs sandbox credentials |
| Part-paid and fully paid invoice | Only available balance charged, no repeat receipt | **PENDING** | Requires staging deployment with live Bachs sandbox credentials |
| Transfer, card, underpayment, cancellation | Correct gross, explicit fees, no false confirmation | **PENDING** | Requires staging deployment with live Bachs sandbox credentials |
| Same event replay, two event types, multiple workers, stale signature | At most one fulfilment per charge, forged/stale request rejected | **PENDING** | Automated unit/integration coverage passes locally; staging sandbox replay pending |
| Worker outage, restart, late charge, disabled issuance | Recovery works while new checkout is off | **PENDING** | Automated unit/integration coverage passes locally; staging sandbox exercise pending |
| Refund, dispute, payout failure | Review or payout status without a second sale | **PENDING** | Automated unit/integration coverage passes locally; staging sandbox exercise pending |
