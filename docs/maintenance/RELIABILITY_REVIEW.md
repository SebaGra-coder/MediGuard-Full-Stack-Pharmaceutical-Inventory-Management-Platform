# MediGuard – Reliability and security review

Date: 2026-12-21

## Scope

This review is based on the uploaded MediGuard source archive and the separately supplied ESP32 firmware archive. Changes were made only in a local working copy. No database was connected, no migration was applied, and no GitHub branch was pushed or merged.

## Changes prepared

### Authentication and authorization
- Fixed the armadietto GET route so session authentication happens before cabinet permission checks.
- Added shared server-side session authentication for the endpoints that were hardened in this pass.
- Web Push subscription GET/POST now derive the user identity from the authenticated session; the client-supplied user ID is ignored.
- Account lookup no longer allows unauthenticated partial enumeration; authenticated exact-email lookup is required.
- IoT sync, audio generation and confirmation require an `X-IoT-Device-Token` mapped server-side to a patient UUID.

### Intake history and therapy lifecycle
- The historical intake table now has an optional therapy foreign key, because the therapy can be deleted while the historical record must survive.
- Added immutable snapshot fields for patient UUID, therapy name, dose, medicine name and AIC code.
- Added original event ID and archive timestamp.
- Historical `orario_effettivo` is nullable so missed intakes can also be retained.
- The migration backfills snapshot data for existing historical rows before changing the foreign key.
- Active intake rows use `ON DELETE RESTRICT`; therapy deletion explicitly archives completed/missed events and deletes pending rows in one transaction.
- The therapy delete modal now describes the actual retention behavior.
- Normal therapy API responses no longer include `assunzioni_passate`.

### Therapy and inventory validation
- Therapy creation supports the optional medicine association already represented in the Prisma schema and UI.
- Therapy creation and initial schedule generation run in one transaction.
- Therapy updates validate dose, dates and schedule times, and reconcile pending intake rows in a transaction.
- Adding a cabinet medicine now accepts quantity zero and validates quantity/date inputs.

### Scheduling and time-zone consistency
- Added `src/lib/date-time.mjs` as the single source of truth for medication calendar dates and wall-clock times.
- User-entered therapy dates and `HH:mm` values are interpreted in `Europe/Rome`, regardless of the host/server time zone. Database `DateTime` fields continue to store absolute UTC instants.
- Therapy creation/update, bulk intake generation, missed-dose rescheduling, daily API filters, push processing, IoT daily sync and the main therapy views now use the same conversion policy.
- The quick-assumption flow records the selected Rome-local time as the event instant and keeps the existing manual-entry behavior for the effective time.
- DST policy: a repeated local time uses its first occurrence; a nonexistent local time during the spring jump moves to the first valid minute after the gap.
- Existing database timestamps are not bulk-shifted or rewritten. Updating a therapy may reconcile its still-pending schedule; completed and archived records remain unchanged.
- Added deterministic tests for winter/summer offsets, both DST transitions, local-day boundaries and calendar-day arithmetic.

### Notifications
- Web Push registration checks HTTP status and handles an existing browser subscription.
- VAPID public key is read from `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, not hardcoded in the client.
- User-facing `check-now` is session-scoped and returns due intake records for the current user.
- The former global push processor has been moved to `/api/notifications/process` and requires `Authorization: Bearer <CRON_SECRET>`.

### Docker and documentation
- Docker Compose now uses `.env` and a dedicated `DATABASE_URL_DOCKER` connection using the `postgres` service hostname.
- The app container waits for PostgreSQL health and applies migrations before starting.
- README setup instructions distinguish host development from Docker operation.

### ESP32 firmware
- MediStation and MediPendant now send the device-token header for sync, confirmation and Pendant audio requests.
- User identity is derived by the server from the device token mapping rather than a query parameter.
- Wi-Fi credentials, server URL and device token are moved into an untracked `secrets.h`; `secrets.example.h` templates are supplied.

### Unused component cleanup note
- `src/components/navigation-menu.jsx` is currently not imported by the application, but it references `@/lib/utils`, `@radix-ui/react-navigation-menu`, `class-variance-authority` and `lucide-react`, which are not present in the current dependency set / source tree. It remains untouched because it is orphaned and adding packages for an unused component would expand the dependency surface without improving current runtime behavior. It must be completed or removed before being used.

## Migration notes

The migrations are:

- `prisma/migrations/20261221190000_preserve_intake_history_and_fix_relations/migration.sql`
- `prisma/migrations/20261221210000_add_idempotent_web_push_delivery/migration.sql`

Before applying it to any existing database:
1. Take a verified PostgreSQL backup.
2. Run `npx prisma validate`.
3. Review the migration SQL against the actual database schema.
4. Apply to a disposable database copy first.
5. Verify historical row counts and snapshots before applying to production.

The migration deduplicates legacy Web Push endpoints before adding a unique constraint. The retained row is the most recently created subscription for each endpoint.

## Verification status after the v5 handoff (2026-12-21)

### Passed
- The user ran `npm ci` successfully on Windows (409 packages installed).
- The user ran `npm run lint`: **0 errors and 33 warnings**. Remaining warnings are primarily unused variables/imports plus two missing React Hook dependencies; they are not lint failures, but the hook warnings deserve a targeted review before production.
- The user ran `npm run build`: Next.js 16.0.8 production build completed successfully, including TypeScript checks and static page generation (23/23).
- The 15 Node tests passed in this review environment, both with `TZ=UTC` and `TZ=America/Los_Angeles`.
- All JavaScript/MJS files passed `node --check` in this review environment.
- The v5 ZIP passed `unzip -t`.
- The v5 Git bundle passed `git bundle verify`; its HEAD and the source tree inside the v5 ZIP were compared and are identical.

### Still pending
- Prisma schema validation was not completed on the user's Windows run because `DATABASE_URL` was absent. This is an environment-variable prerequisite; `prisma validate` does not connect to PostgreSQL. Re-run it with a temporary syntactically valid PostgreSQL URL, then remove the temporary variable.
- `npm ci` reported **23 audit findings: 2 low, 6 moderate, 13 high and 2 critical**. The detailed `npm audit` report has not yet been reviewed. Do not run `npm audit fix --force` or blindly upgrade dependencies; first identify the affected direct/transitive packages and available non-breaking fixes.
- ESLint reports 33 warnings. In particular, the two `react-hooks/exhaustive-deps` warnings in `src/app/Pages/Assistito/[id]/page.jsx` need a focused correctness review; do not silence them without understanding callback dependencies.
- No disposable PostgreSQL instance has yet been used to apply and test the migrations. No real database was connected and no migration was applied.
- Docker/Podman and PostgreSQL server/client are not available in this review environment.
- Arduino CLI/PlatformIO and ESP32 board libraries are not available; firmware was inspected but not compiled or flashed.
- No full browser/API end-to-end test has been performed.
- Firmware still requires HTTPS certificate validation before handling real health data outside a trusted development network.

The `baseline-browser-mapping` package also emitted a stale-data notice during the build. This is a maintenance notice, not a build failure; update it only after checking compatibility and the audit report.

## Operational configuration required

1. Set `JWT_SECRET`, `CRON_SECRET`, database credentials and VAPID keys in the private `.env`.
2. Generate a unique device token of at least 32 characters.
3. Set `IOT_DEVICE_TOKENS_JSON` to map the actual patient UUID to that token.
4. Copy each firmware `secrets.example.h` to `secrets.h` and configure the same token and server URL.
5. Do not commit `.env` or `secrets.h`.

## Status

The v5 source passes the user-reported lint/build checks (lint has warnings only), and the deterministic tests and release artifacts pass the checks listed above. It is **not yet production-verified**. The next gates are Prisma validation with a temporary URL, review of the npm audit report, migration testing against a disposable PostgreSQL database, and then ESP32 compilation/hardware tests.


## Web Push delivery idempotency

The scheduled Web Push processor records each delivery in `notifica_web_push_delivery`.
The idempotency key is scoped to the Italian calendar date, therapy/cabinet item,
recipient subscription, and payload. A unique database constraint prevents two
concurrent cron executions from claiming the same active delivery. Failed sends can
be retried; abandoned `PROCESSING` claims can be reclaimed after the two-minute lease.

This provides duplicate suppression for normal retries and concurrent cron calls,
not mathematical exactly-once delivery: Web Push is an external side effect and a
process crash after the push provider accepts a message but before `SENT` is persisted
can cause a retry after the lease expires. The endpoint remains protected by `CRON_SECRET`.
The new migration creates only the delivery ledger table and does not rewrite existing
therapy, intake, archive, or subscription records.


## Second-pass therapy and notification hardening

- Web and manual intake confirmation now claim the pending/previous outcome with a conditional update and decrement stock in the same transaction. Concurrent confirmations cannot both win the event transition; insufficient stock rolls the event update back.
- Stock decrements are conditional on sufficient quantity and correct patient ownership. A confirmation of a therapy without a linked medicine remains valid without an inventory decrement.
- Repeated manual insertion at an existing therapy/time slot reuses that event; if it is still pending or missed and the request confirms it, the existing event is confirmed rather than creating a duplicate row.
- Bulk intake generation is serialized per therapy with a row lock and skips already-existing scheduled instants.
- Expired intake processing uses a conditional claim in a transaction and serializes queue extension per therapy. It rechecks current therapy state before scheduling and respects the therapy end date. GET still performs this legacy cleanup as a side effect; moving it to a dedicated scheduled worker remains a future architectural improvement.
- Deleting a single completed/missed intake now snapshots it into the hidden historical archive before removing the active row. Pending single events are simply removed.
- Therapy schedule inputs are normalized to unique HH:mm values to avoid duplicate daily slots.
- Web Push idempotency scopes now include the Rome-local minute, so two different scheduled doses on the same day do not suppress one another. The cron uses one captured instant and a 00-23 clock formatter, avoiding a possible 24:00 representation at midnight.
- Additional deterministic checks cover midnight formatting and distinct notification scopes for multiple daily doses.

## Additional checks after second pass

- `node --check` passed for all JavaScript and MJS files in the repository.
- TypeScript parser accepted all 28 JSX/TSX files.
- Date/time and notification delivery tests passed: 15 total, including delivery deduplication and concurrency cases.
- All 15 tests passed with both UTC and America/Los_Angeles host time zones.
- `git diff --check` passed for the prepared changes.
- Prisma CLI validation is pending only because the user's v5 command did not define `DATABASE_URL`; the user-reported lint and production build both completed, with lint warnings noted above. A live PostgreSQL integration test and physical firmware compile remain unverified.
- Therapy-row locks now serialize the critical intake lifecycle across web confirmation, IoT confirmation, manual/bulk creation, missed-dose queue extension, and archive/delete operations. The active event is re-read after acquiring the lock so a stale pre-transaction read cannot overwrite a concurrent state transition.
- Single-event deletion snapshots completed/missed events to `registro_assunzioni_passate`; only pending events are permanently removed.
- Duplicate HH:mm entries in therapy schedules are normalized to unique values.

- Caregiver push recipients are now filtered by the matching relationship permission: therapy alerts require `permessi_piano != NIENTE`; cabinet alerts require `permessi_armadietto != NIENTE`. This prevents background notifications from disclosing data to caregivers who cannot view that section.

- IoT confirmation now follows the same inventory fallback as web confirmation: if the linked package cannot cover the dose, it atomically tries same-AIC packages belonging to the same patient, ordered by earliest expiry. If no package can cover the dose, the event claim rolls back.

- Cabinet quantity updates now reject non-finite numeric values and compare expiry dates against the Europe/Rome start of the current day. Removing a package transfers therapies only to another same-AIC package that still has positive stock and is not past its expiry date; otherwise active therapies are paused as before.
- Replaced the orphaned `/aggiorna-quantita-note` development page, which contained hard-coded account/medicine UUIDs and used an obsolete API payload, with a redirect to the authenticated cabinet UI. The active EditMedicationModal already uses the supported API contract.

- Allergy severity input is now strictly validated as an integer from 1 to 5 on create and update, matching the UI's five-level display.

- Caregiver dashboard date ranges, daily adherence boundaries, last-activity time and next-dose display now use the same `Europe/Rome` helpers as therapy scheduling. The dashboard no longer relies on the server host's local `setHours()`/`toDateString()` behavior.

- Caregiver adherence calculations now exclude future doses from daily/weekly denominators; the dashboard evaluates only scheduled doses whose time has passed, while retaining future events for the next-dose indicator. The rolling weekly window includes today and the previous six calendar days in Europe/Rome.

- Expiry reminders now compare calendar dates consistently and include the expiry day itself (`0` days remaining) as an explicit “scade oggi” warning.

- IoT schedule payloads, caregiver dashboard dates/times, therapy calendar labels and date-only modal/profile displays now use explicit Europe/Rome or UTC date-only formatting. This avoids host/browser timezone drift and the 24:00 midnight edge case.

## Follow-up correction after the v5 user checks

- Reviewed the two `react-hooks/exhaustive-deps` warnings in `src/app/Pages/Assistito/[id]/page.jsx` and converted `fetchAllergies` and `initPage` to dependency-aware `useCallback` functions; the effects now depend on the stable callback references.
- Removed unused imports/hooks from this page (`Link`, `useRouter`, and the unused therapy-loading value).
- Fixed an authentication-state loading defect: when `/api/auth/me` reports an unauthenticated user, the page now clears its data-loading flag so the guest overlay can render instead of leaving the page on an indefinite spinner.
- The updated JSX/TSX source parses successfully (28 files, zero syntax diagnostics) and `git diff --check` passes. The user must rerun `npm run lint` and `npm run build` on this follow-up release; the earlier v5 output does not verify this later code change.

## Verification update after the v8 user run (2026-12-22)

The user executed the dependency remediation in the v8 working copy:

- Next.js and `eslint-config-next` were upgraded to 16.5.3.
- `npm audit fix` completed without `--force`.
- `npm ci` completed with 412 packages and `npm audit` reported **0 vulnerabilities**.
- `npx prisma validate` passed using a temporary local-format `DATABASE_URL`; no database connection or migration was performed.
- `npm run build` passed on Next.js 16.5.3, including TypeScript and static generation of 23/23 pages.
- `npm test` passed all 15 tests.
- `npm run lint` reported 12 errors and 36 warnings. Errors were concentrated in effect-driven async data loading, form resets, and two function declaration-order issues.

The exact `package.json` and `package-lock.json` produced by the user's `npm install` / `npm audit fix` are not included in the v8 archive currently available to this review. They must be merged into the next complete release so `npm ci` reproduces the audited dependency tree.

## v9 source candidate — lint remediation

- Authentication mode is now derived from the URL query parameter instead of duplicated React state; the login/register toggle updates the route.
- Async data-loader effects in patient details, dashboard and profile pages are explicitly documented as asynchronous lifecycle calls.
- Therapy data loaders are stable `useCallback` functions declared before effects, removing the function-before-declaration diagnostics and making effect dependencies explicit.
- The medication expiry date is derived from day/month/year inputs instead of mirrored into a second state variable.
- Modal-open form resets and short-query search cleanup are documented as intentional state transitions.
- Removed unused imports and dead logout handlers from pages where no UI action referenced them.

The v9 candidate has passed JavaScript/MJS syntax checks, JSX/TSX parsing (28 files, zero syntax errors), `git diff --check`, and all 15 automated tests. The 7 date/time tests also pass with both `TZ=UTC` and `TZ=America/Los_Angeles`.

ESLint, Next.js build and npm audit have not yet been rerun against the v9 source candidate because the locally audited v8 dependency lockfile is not available in this review workspace. No PostgreSQL migration, production database operation, GitHub push, or firmware flash has been performed.
