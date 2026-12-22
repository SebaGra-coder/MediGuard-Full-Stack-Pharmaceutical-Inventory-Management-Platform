# MediGuard — release readiness

## Included in this package

- [x] Runtime delivery of the public VAPID key (no build-time client key dependency).
- [x] Browser-specific push subscription status, allowing the same account to subscribe independently on desktop and Android.
- [x] Service Worker registration on secure app visits.
- [x] PWA manifest, install metadata and 192/512 px app icons.
- [x] Notification test endpoint uses authenticated POST and only targets the active account's subscriptions.
- [x] Expired push endpoints (404/410) are removed after delivery attempts.
- [x] Login rejects disabled accounts.
- [x] Docker runtime runs as a non-root user.
- [x] PostgreSQL and app ports bind to loopback by default.
- [x] Compose scheduler invokes the protected push processor every minute.
- [x] Local secret/VAPID setup script.
- [x] Italian installation, backup and privacy preparation documentation.

## Still required before inviting external testers

- [ ] Run `npm ci`, `npm run lint`, `npm test` and `npm run build` in the target Windows/Docker environment.
- [ ] Run `docker compose config` and a clean installation against a disposable database.
- [ ] Test install prompt and push delivery on a physical Android device over a publicly trusted HTTPS origin.
- [ ] Test iOS only if support is part of the intended release; Web Push requires an installed Home Screen web app on supported iOS versions.
- [ ] Complete and review `docs/PRIVACY_TEMPLATE.md`; do not collect real health data before this is done.
- [ ] Choose hosting, domain, backup location, monitoring and update process.
- [ ] Synchronize the public GitHub default branch and publish this exact archive as a tagged release before directing users to GitHub for installation.
- [ ] Decide the repository's software license before inviting reuse or redistribution.
- [ ] Create synthetic demo accounts/data and verify their reset/deletion procedure.

## Release boundaries

This package is an installable/evaluable academic prototype, not a certified medical device or production healthcare service. Do not use real patient data. No deployment, public repository push, DNS change or external service activation is performed by this package.
