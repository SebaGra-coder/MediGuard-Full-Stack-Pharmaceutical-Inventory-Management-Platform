# Preparazione distribuzione — rispetto alla v11

Questa revisione prepara MediGuard v11 alla distribuzione come PWA installabile e installazione Docker riproducibile.

## Notifiche

- La chiave VAPID pubblica viene letta tramite endpoint server runtime, evitando che resti assente o obsoleta nel bundle compilato.
- Lo stato della sottoscrizione viene verificato per il browser corrente: una sottoscrizione desktop non nasconde più l'attivazione su Android.
- Il Service Worker viene registrato sulle visite HTTPS e usa le icone PWA incluse.
- L'endpoint di test push è POST e usa l'autenticazione condivisa, che rifiuta account disattivati.
- Le sottoscrizioni scadute (404/410) vengono eliminate.
- Gli endpoint push accettano solo host HTTPS dei principali servizi browser, riducendo il rischio di SSRF.
- Il processore notifiche non considera terapie o armadietti appartenenti a utenti disattivati e non invia notifiche a caregiver disattivati.

## Distribuzione

- Manifest PWA e icone 192/512 px, maskable e Apple touch icon.
- Script `npm run setup` per creare `.env` con segreti e chiavi VAPID casuali, senza sovrascrivere una configurazione esistente.
- Importazione catalogo documentata tramite `npx prisma db seed`.
- Scheduler Compose per invocare il processore notifiche ogni minuto.
- Porte app e database esposte solo su loopback per impostazione predefinita.
- Processo applicativo Docker eseguito come utente non-root.
- Healthcheck applicativo e `no-new-privileges`.
- Documentazione italiana di installazione, PWA, notifiche, backup, sicurezza e privacy.

## Verifiche eseguite in questo ambiente

- Suite Node: 22/22 test superati.
- Controlli sintattici Node sui file JavaScript/MJS modificati: superati.
- Parsing YAML del file Docker Compose: superato.
- Verifica presenza icone PNG e dimensioni: superata.

`npm ci` non è terminato in questo ambiente per indisponibilità/timeout del download dipendenze; pertanto ESLint e build Next.js non sono stati eseguiti su questa revisione. Devono essere eseguiti sul PC Windows o in CI prima della pubblicazione.
