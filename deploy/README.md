# Deploying sara

Host: `opc@84.12.92.46` — Oracle Linux 9, aarch64. Port `3003`.
Hostname: `sara.84-12-92-46.sslip.io` until a real domain is attached.

Shares the host with parcours (`3000`), strive (`3001`) and 0nbox (`3002`).
Host-level operations (bootstrap, firewall, 502 triage) are documented once,
in the parcours repo's `deploy/README.md`. `bootstrap-oracle.sh`,
`prune-releases.sh`, `deploy.sh`, `ecosystem.config.cjs` and `nginx/` match
the other repos; only usage examples differ.

## Pipeline

`.github/workflows/deploy.yml` runs two jobs:

1. **check** — lint, typecheck and tests, on every pull request and every
   push to `main`.
2. **deploy** — only on `main` (push or manual run), only after `check`
   passes. Builds on an ARM runner, uploads a release to
   `/srv/sara/releases/<sha>`, runs `prisma migrate deploy`, swaps
   `/srv/sara/current` and restarts under pm2. If `/api/health` does not
   answer within 60s, the previous release is restored.

## Required repository secrets

Add these under **Settings -> Secrets and variables -> Actions**:

| Secret | Purpose |
|---|---|
| `SSH_HOST` | `84.12.92.46` |
| `SSH_USER` | `opc` |
| `SSH_KEY` | Private key contents, whole file including header and footer |
| `DATABASE_URL` | Postgres connection string |
| `DIRECT_URL` | Optional: direct (non-pooled) connection for migrations. Unset, `DATABASE_URL` is used |
| `AUTH_SECRET` | Auth.js secret (`npx auth secret`) |
| `NEXT_PUBLIC_APP_URL` | `http://sara.84-12-92-46.sslip.io` until a real domain is attached. Inlined at build time |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Service photo uploads |
| `CLIENT_ID`, `CLIENT_SECRET` | Required for Google sign-in and Calendar sync (sign-in button disabled if unset) |
| `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET`, `CONFIGURATION_ID` | Required for Facebook sign-in (sign-in button disabled if unset) |
| `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET` | Required for Instagram sign-in (sign-in button disabled if unset) |
| `RESEND_API_KEY`, `EMAIL_FROM` | Optional: transactional email. Unset, emails go to `pm2 logs sara` |
| `CRON_SECRET` | Required for scheduled jobs: guards `GET /api/cron/booking-reminders` and `POST /api/cron/payments` (see below) |
| `ADMIN_API_TOKEN`, `ADMIN_ORIGIN` | Optional: switch on the admin API (see below). `ADMIN_API_TOKEN` is at least 32 characters, the same in every interacti product; `ADMIN_ORIGIN` is the dashboard's origin, no trailing slash |
| `GA_PROPERTY_ID` | Optional: numeric GA4 property ID for `/api/admin/analytics`, not the `G-` measurement id |
| `GA_SERVICE_ACCOUNT_B64` | Optional: base64-encoded Google service account JSON key with Viewer access on the property |
| `GA_ENQUIRY_EVENT` | Optional: GA event name counted as enquiries; unset, no Enquiries metric |
| `GSC_SITE_URL` | Optional: the Search Console property for `/api/admin/search-console`, exactly as Search Console names it: `sc-domain:example.com`, or `https://www.example.com/` for a URL-prefix property. Unset or invalid, the endpoint answers `configured: false` |
| `GSC_SERVICE_ACCOUNT_B64` | Optional: base64-encoded Google service account JSON key with access to that property; unset, `GA_SERVICE_ACCOUNT_B64` is used |
| `BACHS_ENV`, `BACHS_CHECKOUT_MODE`, `BACHS_API_KEY`, `BACHS_WEBHOOK_SECRET`, `BACHS_PLATFORM_FEE_BPS` | Server-only Bachs Connect payments configuration (`sandbox`/`live`, `off`/`pilot`/`all`, API key, webhook signing secret, optional platform fee bps). Never expose as `NEXT_PUBLIC_*`. Use separate sandbox and live credentials, origins, and webhook endpoints. |
| `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_WEBHOOK_SECRET` | Optional: legacy Paystack payments (being retired in favour of Bachs Connect) |
| `MONO_CLIENT_ID`, `MONO_SECRET_KEY`, `NEXT_PUBLIC_MONO_PUBLIC_KEY` | Optional: legacy Mono config (retired; scheduled for removal in Task 15) |
| `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TOKEN`, `META_APP_SECRET` | Optional: WhatsApp Cloud API |
| `NEXT_PUBLIC_SARA_WHATSAPP_NUMBER` | Optional: landing page "Start on WhatsApp" number, digits only |
| `INSTAGRAM_VERIFY_TOKEN`, `INSTAGRAM_IG_ID`, `INSTAGRAM_PAGE_TOKEN` | Optional: Instagram messaging |
| `ATLAS_API_URL` | Optional: leave unset until Atlas is deployed (see below) |

`NEXT_PUBLIC_*` values are baked into the build, so changing one needs a
re-run of the workflow, not just a server restart.

## First-time host setup

Idempotent — safe to re-run:

```bash
bash deploy/bootstrap-oracle.sh
bash deploy/app-setup.sh sara 3003 sara.84-12-92-46.sslip.io
```

sara pins Node `24.15` (`.nvmrc`, `engines`). The bootstrap does not install
Node, so check the host's version first: `node --version`.

## Attaching a domain & Enabling HTTPS (SSL)

To enable HTTPS with Let's Encrypt for the current host or a custom domain:

**Option 1: Using GitHub Actions**
Go to **Actions** → **Enable HTTPS (Let's Encrypt SSL)** → click **Run workflow** (defaults to `sara.84-12-92-46.sslip.io`).

**Option 2: Directly on the server via SSH**
```bash
# For the current sslip.io deployment:
LETSENCRYPT_EMAIL=none \
  bash deploy/attach-domain.sh sara sara.84-12-92-46.sslip.io

# Or for a custom domain (point an A record at 84.12.92.46 first):
LETSENCRYPT_EMAIL=you@example.com \
  bash deploy/attach-domain.sh sara sara.example.com www.sara.example.com
```

Then update `NEXT_PUBLIC_APP_URL` in the repo secrets, re-run the workflow, and
update every external URL that names the origin:

- OAuth redirect URIs: `<APP_URL>/api/auth/google/callback`,
  `<APP_URL>/api/auth/facebook/callback`, `<APP_URL>/api/auth/instagram/callback`
  and `<APP_URL>/api/business/google-calendar/callback`
- Webhooks: `<APP_URL>/api/webhooks/whatsapp`, `/api/webhooks/instagram`,
  `/api/webhooks/bachs`, `/api/webhooks/paystack`. Meta, Bachs and Paystack
  require HTTPS, so webhooks only work after this step.

## Scheduled jobs (booking reminders & Bachs payment recovery)

Both cron endpoints require `Authorization: Bearer <CRON_SECRET>` read from
`/srv/sara/shared/.env`. Add them to the deploy user's crontab (`crontab -e`):

```cron
# 24-hours-ahead booking reminder emails (hourly)
0 * * * * curl -fsS -o /dev/null -H "Authorization: Bearer $(sed -n 's/^CRON_SECRET="\(.*\)"$/\1/p' /srv/sara/shared/.env)" http://127.0.0.1:3003/api/cron/booking-reminders

# Bachs Connect payment recovery & reconciliation (every minute, overlap-safe)
* * * * * flock -n /tmp/sara-cron-payments.lock bash -c 'SECRET=$(sed -n '\''s/^CRON_SECRET="\(.*\)"$/\1/p'\'' /srv/sara/shared/.env); curl -fsS -X POST --max-time 50 -o /dev/null -H "Authorization: Bearer $SECRET" http://127.0.0.1:3003/api/cron/payments'
```

See `docs/bachs-operations.md` for Bachs monitoring metrics, kill-switch/rollback,
key rotation, webhook replay, and the sandbox release checklist.

## Admin API

`/api/admin` is off until `ADMIN_API_TOKEN` is set: with it unset, every
request and preflight answers 404. The token is one random secret of at least
32 characters (`openssl rand -base64 32`), the same in every interacti
product, sent as `Authorization: Bearer <token>`. Rotating it means changing
the secret, re-running the workflow and restarting. `ADMIN_ORIGIN` is the
dashboard's origin (no trailing slash); only that origin gets CORS headers.
Both are optional in `src/env.js`. The deploy workflow's `.env` step carries
them from repository secrets of the same names (see "Required repository
secrets"); leave the secrets unset to keep the admin off.

## Atlas

The Atlas maps server is not deployed here yet. The workflow points
`ATLAS_API_URL` at a closed loopback port, so geocoding a new business and
routing a booking fail fast and are skipped (both are non-fatal), and the
`/api/atlas/*` routes return errors. Without that, the client's
`localhost:3001` fallback would reach strive. Once Atlas runs, set the
`ATLAS_API_URL` secret and re-run the workflow.

## Day-to-day operations

```bash
pm2 list                      # every app on the host
pm2 logs sara                 # follow sara logs
pm2 logs sara --lines 100 --nostream
cat /srv/ports.env            # who owns which port
df -h /                       # releases accumulate; deploy.sh keeps 3
```

## Rolling back by hand

`deploy.sh` rolls back automatically when a health check fails. To go back after
a deploy that passed but misbehaves:

```bash
ls -1dt /srv/sara/releases/*/        # newest first
ln -sfn /srv/sara/releases/<sha> /srv/sara/current.tmp
mv -Tf /srv/sara/current.tmp /srv/sara/current
cd /srv/sara/current
APP_NAME=sara APP_PORT=3003 pm2 startOrRestart deploy/ecosystem.config.cjs --update-env
pm2 save
```

A rollback does not undo a migration that already ran. The restored release
runs against the newer schema.
