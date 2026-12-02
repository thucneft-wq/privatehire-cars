# PrivateHire Cars

PrivateHire Cars is a full-stack academic functional prototype for **COMP1807 Agile Development with Scrum**. It contains a customer booking app and a staff management portal connected to one Express API and MySQL database. It is not a production taxi-dispatch or banking system.

## Features

- Customer registration, email verification, login, profile and password reset.
- Six services: local travel, long-distance travel, airport transfer, hotel transfer, meet and greet, and driver plus car for daily hire.
- Journey location search and simulated map selection, passenger capacity checks, shared vehicle/driver availability and temporary online reservation holds.
- Distance-based fare breakdown, online-only 15% discount, simulated voucher input, six simulated payment methods and printable receipts.
- Booking history and amendments with a 24-hour cutoff, additional-payment/refund settlement history and original payment preservation.
- Overall ratings and written reviews for completed journeys.
- Staff caller search and simulated OTP verification, new-customer creation, fleet/driver management, availability, telephone/in-person booking and operational booking management.
- Persistent customer enquiries, staff email responses, in-app driver/enquiry notifications and read/unread state.

## Technology and architecture

| Component | Stack | Local address |
| --- | --- | --- |
| Customer app (`app/`) | React 19, TypeScript, Vite, Tailwind CSS, React Router | http://localhost:5173 |
| Staff portal (`web/`) | React 19, TypeScript, Vite, Tailwind CSS, React Router | http://localhost:5174 |
| API (`backend/`) | Node.js, Express 5, TypeScript, Zod, mysql2, bcryptjs, JWT cookies | http://localhost:4000 |
| Database | MySQL 8, InnoDB, UTC timestamps | Set explicitly in `backend/.env` |
| Email | Nodemailer SMTP, EmailJS or MOCK provider | Server-side only |

```text
Customer app :5173 ---- /api proxy ---+
                                    +--> Express API :4000 --> MySQL 8
Staff portal :5174 ---- /api proxy ---+           |
                                                +--> SMTP / EmailJS / MOCK
```

Customer and staff authentication use separate HTTP-only cookies. The API validates requests, owns the confirmed fares and applies transaction/resource guards. Shared pricing and form-validation modules live under `app/src/data` and `app/src/validation` and are also imported by the backend.

```text
app/                   Customer interface, assets, shared pricing/validation
web/                   Staff interface
backend/src/           API routes, services, validation and email providers
backend/sql/           Initial schema
backend/scripts/       Initialisation, fictional fixtures and automated tests
docs/                  Development/design notes (some describe earlier versions)
deploy/                Optional deployment configuration
```

## Prerequisites

- Node.js 24 LTS and npm; each component has its own lockfile.
- MySQL 8 on a dedicated development database.
- Git. Edge/Chromium and Playwright are optional for browser tests.
- A Gmail SMTP App Password is needed only if enabling real SMTP; it is not needed for MOCK development.

Clone this personal repository:

```powershell
git clone https://github.com/thucneft-wq/privatehire-cars.git
cd privatehire-cars
```

## Environment setup

```powershell
Copy-Item backend/.env.example backend/.env
```

Fill the ignored `backend/.env` locally. Never commit the populated file or credentials. The template contains placeholders, not usable passwords.

| Variable | Purpose |
| --- | --- |
| `PORT` | API port, normally 4000 |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | Dedicated MySQL target; verify all three before database commands |
| `DB_USER`, `DB_PASSWORD` | A development account allowed to create/alter tables in that database |
| `JWT_SECRET` | Fresh random secret of at least 32 characters |
| `SESSION_HOURS` | Session lifetime |
| `CALLER_OTP_SIMULATION` | Enables the explicitly simulated staff caller OTP for local demonstrations |
| `EMAIL_PROVIDER` | `MOCK` for automated tests; `SMTP` or `EMAILJS` for configured delivery |
| `EMAIL_TEST_MODE`, `EMAIL_TEST_RECIPIENT` | Opt-in redirect (`false` by default) to an authorised test inbox |
| `EMAIL_FROM_NAME` | Branded SMTP sender display name (defaults to `PrivateHire Cars`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | SMTP settings, only in the local environment |

Generate your own JWT secret locally; do not copy a secret from someone else's environment:

```powershell
node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))"
```

SMTP defaults to Gmail port 587 with `SMTP_SECURE=false` (STARTTLS). Use an App Password rather than the account password. **Registration and password-reset code emails intentionally bypass the test-recipient redirect**, so use only addresses you control. Keep `EMAIL_PROVIDER=MOCK` for automated verification. MOCK does not send email; SMS, payments and refunds are also simulated.

Never place SMTP/API/JWT secrets in `VITE_*` variables: those are browser-visible. The frontends normally use their existing `/api` proxy to localhost:4000; `API_PROXY_TARGET` can point the Vite development server at a different API. Do not expose the local API publicly for this coursework demo.

## Database setup

Create/use an **empty, dedicated** database such as `privatehire_dev`. Set its actual host, port and credentials in `backend/.env`. Use a database account with schema creation/ALTER permissions limited to that development database.

For example, a database administrator can create a development account using placeholders they replace locally:

```sql
CREATE DATABASE privatehire_dev CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'privatehire_app'@'localhost' IDENTIFIED BY '<YOUR_UNIQUE_LOCAL_PASSWORD>';
GRANT ALL PRIVILEGES ON privatehire_dev.* TO 'privatehire_app'@'localhost';
```

Adjust the account host for the actual local/container connection. These are setup examples, not credentials for an existing environment.

```powershell
cd backend
npm ci
npm run db:init
```

`db:init` initialises an empty database and creates a fictional staff demonstration account. Its fixture definition is in `backend/scripts/seed.ts`; it is not a real person's login. Replace demo access before any deployment. Register a customer through the app. Under MOCK, reserved test-address verification codes are available through the local development helper; development code endpoints are not mounted in production.

`backend/sql/001_schema.sql` and additive service guards cover customer verification, caller sessions, booking allocation/payment collection modes, amendment settlements, driver/enquiry notifications, distance pricing snapshots and email provider provenance. Existing `FLAT_V1` booking fares remain historical; new distance-priced bookings use `DISTANCE_V2`. Do not manually relabel old bookings to recalculate them.

**Do not run `db:reset`, `TRUNCATE`, seed/reset live suites, or `docker compose down -v` against a database containing accounts, bookings or evidence you need to preserve.** Optional fictional demo seed data belongs only in a new disposable database. Fresh resources default to INACTIVE; staff must activate eligible resources before they appear as available.

The checked-in Docker Compose files are optional development/deployment alternatives. Review their ports and volumes first: the legacy development file maps MySQL to host port 3307 and has demonstration defaults. Override `MYSQL_ROOT_PASSWORD` and `JWT_SECRET` in a local ignored environment before using it; do not start it on a machine where those ports or database volumes already belong to another installation. The coursework verification environment uses a separate isolated database on 127.0.0.1:3308; the README commands do not reset it.

## Run the three components

Open three terminals from the repository root:

```powershell
# Terminal 1
cd backend
npm ci
npm run dev
```

```powershell
# Terminal 2
cd app
npm ci
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

```powershell
# Terminal 3
cd web
npm ci
npm run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

Check http://localhost:4000/api/health for `status: ok` and `database: up`. Use fictional details and payment data only.

## Builds and non-destructive tests

```powershell
cd backend
npm run typecheck
node --import tsx --test --test-concurrency=1 scripts/unit-checkout.ts scripts/unit-scrum106.ts scripts/unit-scrum107.ts scripts/unit-slice1.ts scripts/unit-task02-booking-validation.ts scripts/unit-task03-payment-validation.ts scripts/unit-task04-notification-validation.ts scripts/unit-task05-amendment.ts scripts/unit-task06-review.ts scripts/int-scrum106-http.ts
```

```powershell
cd app
npm run build
```

```powershell
cd web
npm run build
```

Use `EMAIL_PROVIDER=MOCK` in the test process. Unit suites exercise validators/pricing; the HTTP integration suite mocks database operations. A green suite is not formal acceptance of every Acceptance Criterion.

The maintained `backend/scripts/live-*.ts` suites are **destructive fixture tests** and must run only against their explicitly guarded, disposable test database. They are not the safe default above. Browser scripts may require specific fixtures and local browser paths; inspect a script before running it. Do not infer current runtime or academic acceptance from old aggregate test counts in development notes.

## Prototype limitations and release context

- Payments, bank/VISA Check authorisation, wallet payments, additional payments and refunds are simulations; no real financial transaction is performed.
- SMS/caller phone proof and driver-arrival timing are simulated. Staff triggers the arrival notification; it is not GPS tracking or an ETA scheduler. In-app notification/read state is persisted.
- SMTP can send real email with test-mode support. Stored delivery provenance distinguishes SMTP/EmailJS, MOCK and unknown historical provider states. No real inbox receipt is implied by an automated MOCK test.
- Distance is an estimate using Haversine straight-line miles multiplied by 1.25, with rounding and a local Manchester location catalogue/simulated map. It is not a paid road-routing service or verified London-wide geocoder.
- Standard Car pricing is GBP5 + GBP2/mile, minimum GBP10; Seven-Seater is GBP8 + GBP3/mile, minimum GBP15. ONLINE receives 15% off; TELEPHONE and IN_PERSON do not. LOYAL10 is a shared simulated voucher, not a completed personalised loyalty system.
- Customer cancellation, separate driver/vehicle ratings, popularity/loyalty analytics and personalised offer issuance/redemption entitlements remain deferred.
- Mandatory registration email OTP remains an open PO requirements decision against the original no-activation criterion. Technical release verification does not constitute formal PO acceptance or complete coursework compliance.
- TASK 12L's documented academic release verdict is **READY WITH DOCUMENTED LIMITATIONS**; private coursework reports, raw QA evidence, live credentials and database data are kept outside this repository's release tree.

### Post-Sprint 3 Release Update (2026-12-02)

Following the previous release commit (`0867876fa9be7352a3fd6c587d6bf1d2fccec9e3`), a post-Sprint 3 email routing and sender-branding fix was applied on `2026-12-02` (without altering the officially closed Sprint 3 outcome):

- **Defect & Root Cause**: `EMAIL_TEST_MODE` defaulted to `"true"` in `backend/src/config.ts` (and was set to `true` in local `backend/.env`), causing non-OTP emails (booking confirmations, payment receipts, staff-assisted booking notifications, and enquiry responses) to redirect to `EMAIL_TEST_RECIPIENT`, while `checkoutService.ts` still persisted `email_confirmation_status = 'SENT'`. Outgoing SMTP messages also used the bare `SMTP_USER` address without a branded display name.
- **Corrective Actions**:
  - Defaulted `EMAIL_TEST_MODE` to `"false"` in `backend/src/config.ts` and `backend/.env.example`.
  - Added `REDIRECTED_TEST_MODE` status in `backend/src/services/checkoutService.ts`, `backend/sql/001_schema.sql`, `app/src/services/support.ts`, `app/src/pages/checkout/PaymentSuccessPage.tsx`, `web/src/components/ui/Badge.tsx`, and `web/src/features/enquiries/ResponseHistory.tsx` so redirected test emails never display `SENT`.
  - Added `EMAIL_FROM_NAME` (default `"PrivateHire Cars"`) in `backend/src/config.ts`, `backend/.env.example`, and `backend/src/email/SmtpEmailProvider.ts` so Nodemailer sends `From: PrivateHire Cars <sender>`.
  - Added parameterised regression scripts in `backend/scripts/` (`verify-email-routing.ts`, `verify-test-mode-redirect.ts`, `verify-redirect-status.ts`, `verify-real-smtp.ts`, `verify-smtp-branding.ts`), requiring `ALLOW_LIVE_SMTP_TEST=true` for live SMTP sends.
- **Verification**:
  - Backend `tsc --noEmit`, Customer App `vite build`, and Staff Web `vite build` passed on `2026-12-02`.
  - Two-customer recipient isolation (`verify-email-routing.ts`), test-mode redirection (`verify-test-mode-redirect.ts`), and `REDIRECTED_TEST_MODE` status (`verify-redirect-status.ts`) passed under `EMAIL_PROVIDER=MOCK`.
  - Live SMTP delivery to an authorised test customer address distinct from the SMTP sender (`verify-real-smtp.ts`) and RFC 5322 `From: PrivateHire Cars <...>` header verification (`verify-smtp-branding.ts`) passed, and the user confirmed real email delivery.
  - Database compatibility: `backend/sql/001_schema.sql` supports fresh installations and `ensureCheckoutColumns()` upgrades existing `bookings.email_confirmation_status` columns additively without resetting data.
  - Security: `backend/.env` remains git-ignored, `backend/.env.example` contains only safe placeholders, and no credentials or customer records are committed.
  - Remaining limitations: Gmail/EmailJS UI rendering depends on external mail providers/dashboard settings; automated `MOCK` tests do not verify external inbox placement.

### Post-Sprint 3 Staff Payment Collection Update (2026-12-02)

- **Change**: Simplified Staff Web (`web/src/pages/StaffBookingPage.tsx`, `web/src/types.ts`, `web/src/components/ui/Icon.tsx`) and `backend/src/services/staffBookingService.ts` to two payment collection options: **Pay Now** (Cash or Simulated QR Payment) and **Pay Driver After Journey** (`PAY_DRIVER`). Removed all cardholder/card number/expiry/CVV inputs and demo card controls from the staff-assisted booking flow.
- **Simulation & Business Boundaries**: Simulated QR Payment is a local demonstration interface (no real bank QR or money transfer); bookings are marked `PAID` with a generated `paymentRef` and receipt only after Cash confirmation or approved QR confirmation. `PAY_DRIVER` confirms bookings as `SAVED` (`UNPAID`) without premature receipts. Staff-assisted bookings retain 0% online discount, and historical payment records and Customer App checkout remain unchanged.
- **Verification**: Backend `tsc --noEmit`, Staff Web `vite build`, Customer App `vite build`, `backend/scripts/verify-staff-payment-collection.ts`, `backend/scripts/unit-checkout.ts`, and `backend/scripts/verify-email-routing.ts` passed on `2026-12-02`.

## Contributors and attribution

The four-member coursework team comprises **Thức** (Scrum Master and Developer), **Bảo** (Developer), **Vi** (UX/wireframes) and **Hiếu** (high-fidelity UI). UX/UI and coordination work are not measured solely by Git commit counts.

The original development history and authorship are preserved. Historical Git author identities include `thucneft-wq`, `Bao` and `Công Tử Đánh Ngươi`; aliases and existing AI co-author records have not been rewritten. This personal repository publication does not reassign the other members' contributions. Refer to the genuine commit history and separately agreed coursework contribution records for detailed attribution.
