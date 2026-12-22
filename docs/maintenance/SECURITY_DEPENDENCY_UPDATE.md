# Dependency security update — v8 user verification and v9 follow-up

## User-reported dependency remediation (2026-12-22)

In the v8 working copy, the user ran:

```powershell
npm install --save-exact next@16.5.3
npm install --save-dev --save-exact eslint-config-next@16.5.3
npm audit fix
```

The subsequent clean install completed with 412 packages and `npm audit` reported **0 vulnerabilities**. The user also confirmed:

- `npx prisma validate`: passed with a temporary `DATABASE_URL`.
- `npm run build`: passed on Next.js 16.5.3; 23/23 static pages generated.
- `npm test`: 15/15 tests passed.
- `npm run lint`: 12 errors and 36 warnings remained at that point.

Do not run `npm audit fix --force`. The prior audit report showed that force could select incompatible dependency changes.

## Files required to reproduce the audited dependency tree

The next source release must contain the exact `package.json` and `package-lock.json` from the user's v8 folder after the successful commands above. Those two files are not present in the v8 archive currently available in the review workspace; the archive still contains the original Next.js 16.0.8 lock state. Do not distribute a release that pairs the updated package manifest with the stale lockfile.

## Follow-up validation

After merging the audited dependency files with the v9 source candidate, run:

```powershell
npm ci
$env:DATABASE_URL = "postgresql://test:test@localhost:5432/mediguard_validate?schema=public"
npx prisma validate
Remove-Item Env:DATABASE_URL
npm run lint
npm run build
npm test
npm audit
```

`npm ci` must complete without lockfile errors, `npm audit` should remain at zero vulnerabilities, and lint must be reviewed against the v9 source. Database migrations must still be tested against a disposable PostgreSQL database before any production deployment.
