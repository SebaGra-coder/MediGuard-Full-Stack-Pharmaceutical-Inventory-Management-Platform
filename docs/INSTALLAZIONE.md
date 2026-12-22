# Installare e provare MediGuard

MediGuard è un progetto universitario dimostrativo. Non è un dispositivo medico, non sostituisce il parere di un professionista sanitario e non deve essere utilizzato per decisioni cliniche o per gestire terapie reali. Per le prove utilizzare esclusivamente dati fittizi.

## Requisiti

- PC Windows, macOS o Linux.
- Docker Desktop / Docker Engine con Docker Compose v2.
- Un browser moderno.
- Per installazione su smartphone e notifiche push: un indirizzo HTTPS raggiungibile dal dispositivo. Per un'installazione accessibile da Internet è necessario un dominio con certificato TLS pubblico valido e un server raggiungibile. Un esempio di configurazione Caddy è disponibile in `docs/Caddyfile.example`.

## 1. Preparazione

Clonare la repository e aprire la cartella:

```bash
git clone https://github.com/SebaGra-coder/MediGuard-Full-Stack-Pharmaceutical-Inventory-Management-Platform.git
cd MediGuard-Full-Stack-Pharmaceutical-Inventory-Management-Platform
npm ci
npm run setup
```

`npm run setup` crea `.env` senza sovrascrivere un file già esistente e genera password PostgreSQL, segreti JWT/cron e una coppia VAPID. Il file `.env` è escluso da Git: non condividerlo e non caricarlo nella repository.

Aprire `.env` e sostituire `VAPID_SUBJECT` con un indirizzo email di contatto effettivo, ad esempio `mailto:contatto@tuodominio.it`. La chiave VAPID pubblica viene esposta ai browser tramite `/api/notifications/config`; la chiave privata resta sul server.

## 2. Verifica prima dell'avvio

Su Windows PowerShell, eseguire il controllo raggruppato:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\scripts\verify.ps1
```

Lo script installa le dipendenze, crea `.env` solo se assente, esegue lint, test, build e validazione Compose. Non avvia container e non modifica un `.env` già presente.

## 3. Avvio con Docker

```bash
docker compose up -d --build
docker compose logs -f app
```

Al primo avvio il container applicativo esegue `prisma migrate deploy` e poi avvia Next.js. Il servizio `scheduler` richiama automaticamente il processore notifiche ogni minuto usando `CRON_SECRET`. L'applicazione è disponibile sul PC all'indirizzo `http://localhost:3000`.

Le porte PostgreSQL e Next.js sono associate a `127.0.0.1` per impostazione predefinita: non vengono esposte direttamente alla rete. Per renderla raggiungibile da altri dispositivi, usare un reverse proxy HTTPS sul PC host (ad esempio Caddy) e configurare il proxy verso `127.0.0.1:3000`. Non esporre PostgreSQL su Internet.

Per fermare i container mantenendo i dati:

```bash
docker compose down
```

Non utilizzare `docker compose down -v`: eliminerebbe il volume PostgreSQL.

## 4. Caricamento del catalogo farmaci

Dopo il primo avvio, importare il catalogo incluso nel progetto:

```bash
docker compose exec app npx prisma db seed
```

L'importazione usa `skipDuplicates` e può essere rieseguita senza duplicare gli AIC già presenti. L'operazione popola il catalogo generale, non crea utenti o dati clinici dimostrativi.

## 5. Primo accesso

Aprire l'applicazione, selezionare **Registrati** e creare un account di prova. Per le dimostrazioni utilizzare un'identità fittizia e non inserire dati personali o sanitari reali.

Ogni installazione mantiene il proprio database. Non riutilizzare account o credenziali tra installazioni diverse.

## 6. Installazione su smartphone (PWA)

MediGuard include un Web App Manifest, icone e un Service Worker. Da un browser compatibile:

- **Android:** aprire l'indirizzo HTTPS in Chrome o Edge, quindi scegliere dal menu del browser **Installa app** oppure **Aggiungi a schermata Home**.
- **iPhone/iPad:** su versioni compatibili di iOS/iPadOS (16.4 o successive), aprire il sito in Safari, usare **Condividi** e **Aggiungi alla schermata Home**. Le notifiche Web Push su iOS richiedono l'app aggiunta alla schermata Home.

Un certificato autofirmato o una CA locale non è adatto a distribuire l'app a persone esterne. Per un'installazione pubblica utilizzare HTTPS con certificato riconosciuto dal sistema operativo e dal browser.

## 7. Notifiche push

Le notifiche richiedono:

1. `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` validi nel `.env` del server.
2. Accesso all'app tramite HTTPS.
3. Un browser che supporti Web Push e il permesso notifiche concesso dall'utente.
4. L'utente autenticato e la sottoscrizione registrata sul server.
5. Un processo pianificato che richiami l'endpoint globale ogni minuto.

La sottoscrizione è associata al singolo browser/dispositivo: aver attivato le notifiche su un PC non impedisce di attivarle anche su uno smartphone con lo stesso account.

Per inviare una notifica di prova, accedere all'app e, dalla console sviluppatore del browser, eseguire:

```js
fetch('/api/test/push', { method: 'POST' })
  .then(async (response) => ({ status: response.status, body: await response.json() }))
  .then(console.log);
```

Il test invia una notifica alle sottoscrizioni dell'account autenticato. Le sottoscrizioni non più valide (HTTP 404/410) vengono rimosse.

### Promemoria automatici

L'endpoint `GET /api/notifications/process` è protetto da `CRON_SECRET`. Con Docker Compose è già presente un servizio scheduler che lo richiama ogni minuto. Se si esegue l'applicazione senza Compose, configurare uno scheduler fidato che invii ogni minuto l'header:

```http
Authorization: Bearer <CRON_SECRET>
```

Esempio di richiesta manuale dal server:

```bash
curl --fail --silent --show-error \
  -H "Authorization: Bearer $CRON_SECRET" \
  http://127.0.0.1:3000/api/notifications/process
```

Non inserire il segreto in JavaScript, pagine web o repository. Non esporre l'endpoint senza autenticazione. In assenza di uno scheduler, l'attivazione delle sottoscrizioni può riuscire ma i promemoria automatici non verranno elaborati regolarmente.

## 8. Backup e aggiornamenti

Prima di aggiornare l'applicazione o applicare nuove migrazioni, effettuare un backup del database. Esempio:

```bash
docker compose exec -T postgres pg_dump -U mediguard -d mediguard_db > mediguard-backup.sql
```

Dopo aver aggiornato il codice:

```bash
docker compose up -d --build
docker compose logs --tail=100 app
```

Conservare `.env` e il backup in luoghi sicuri e separati dalla repository.

## 9. Limiti e sicurezza

- MediGuard è un prototipo accademico/portfolio, non un prodotto sanitario certificato.
- Non inserire dati sanitari reali in una demo pubblica o condivisa.
- Un'installazione Internet richiede HTTPS, aggiornamenti regolari, backup, monitoraggio, gestione degli accessi e una revisione legale/privacy adeguata.
- La chiave VAPID privata, `JWT_SECRET`, `CRON_SECRET`, password database e token IoT sono segreti server-side.
- Le credenziali e i token IoT non devono essere inclusi in firmware o file condivisi in chiaro.
- L'integrazione ESP32 non è inclusa nel percorso di installazione standard e richiede firmware configurato separatamente.
