# MediGuard – Full-Stack Pharmaceutical Inventory Management Platform

MediGuard is an academic full-stack web application prototype designed to demonstrate medication inventory management, therapy scheduling, caregiver coordination, Web Push notifications, and an ESP32 integration. It is intended for evaluation and portfolio demonstrations, not for clinical use or real patient data.

The platform combines a web application, a PostgreSQL database, and IoT integration to provide a centralized environment for medication management.

## Orari delle terapie e fuso orario

Gli orari inseriti dall'utente (date di calendario e valori `HH:mm`) sono interpretati nel fuso `Europe/Rome`, indipendentemente dal fuso configurato sul server. Gli istanti vengono salvati nel database come timestamp assoluti UTC e riconvertiti in `Europe/Rome` per schermate, promemoria e sincronizzazione IoT.

Durante il passaggio all'ora legale, un orario locale inesistente viene spostato al primo minuto valido successivo. Durante il ritorno all'ora solare, quando un orario locale si ripete, viene scelta la prima occorrenza. I record già presenti non vengono convertiti o riscritti automaticamente: la correzione riguarda le nuove pianificazioni e la riconciliazione esplicita delle assunzioni ancora pendenti quando una terapia viene aggiornata.

Per verificare le conversioni temporali: `npm run test:date-time`.

## Features

### Medication Management
- Manage personal medication inventories.
- Track medication quantities and expiration dates.
- Add, update, and remove medications.
- Search for medication information.

### Therapy Management
- Create and manage medication therapies.
- Organize medication schedules and dosage information.
- Track medication intake.
- Preserve completed and missed intake records in a separate historical table when a therapy is removed; archived records are excluded from normal therapy responses.
- Receive notifications related to scheduled medication activities.

### User and Caregiver Management
- User registration and authentication.
- Manage caregiver–assisted person relationships.
- Link accounts through dedicated connection codes.
- Provide caregivers with access to relevant assisted-person information.

### Notifications
- Web Push notification support.
- Medication-related reminders and notifications.
- Backend endpoints for managing push subscriptions.

### IoT Integration
- Integration with ESP32-based devices.
- Communication between the web application and connected hardware.
- Support for synchronization and device confirmation workflows.

## Application Screenshots

The following screenshots show the actual application interface. The displayed information is fictional demonstration data.

### User Dashboard

![MediGuard user dashboard](docs/screenshots/dashboard.png)

### Medication Inventory

![MediGuard medication inventory](docs/screenshots/medicine-inventory.png)

### Therapy Management

![MediGuard therapy management](docs/screenshots/therapies.png)

### Medication Search

![MediGuard medication search](docs/screenshots/medicine-search.png)

### Caregiver Management

![MediGuard caregiver management](docs/screenshots/caregiver-management.png)

### Caregiver Dashboard

![MediGuard caregiver dashboard](docs/screenshots/caregiver-dashboard.png)

## Architecture

MediGuard is built around a full-stack web architecture.

- **Frontend:** Next.js and React provide the user interface and application navigation.
- **Backend:** Next.js API Routes implement the application's server-side functionality and REST-style endpoints.
- **Database:** PostgreSQL stores application data.
- **ORM:** Prisma manages database access and schema definition.
- **Containerization:** Docker and Docker Compose support the application environment and database setup.
- **IoT:** ESP32-based devices communicate with the application through dedicated API endpoints.

The application includes separate modules for authentication, medication management, therapies, caregiver relationships, notifications, and IoT communication.

## Technology Stack

| Category | Technologies |
|---|---|
| Frontend | Next.js, React, JavaScript |
| Styling | CSS Modules, CSS |
| Backend | Next.js API Routes |
| Database | PostgreSQL |
| ORM | Prisma |
| Authentication | JWT, bcryptjs |
| Notifications | Web Push |
| Containerization | Docker, Docker Compose |
| IoT | ESP32, embedded integration |

## Project Structure

```text
mediguard/
├── prisma/
│   └── schema.prisma
├── public/
├── src/
│   ├── app/
│   │   ├── api/
│   │   └── Pages/
│   ├── components/
│   └── ...
├── .dockerignore
├── .env.example
├── .gitignore
├── Dockerfile
├── docker-compose.yml
├── package.json
└── README.md
```

## Installazione e demo

La guida completa in italiano è disponibile in [docs/INSTALLAZIONE.md](docs/INSTALLAZIONE.md). Include configurazione Docker, inizializzazione del catalogo, installazione PWA su smartphone, notifiche push, backup e limiti di sicurezza.

> **Nota importante:** MediGuard è un prototipo accademico/portfolio, non un dispositivo medico o un prodotto sanitario certificato. Per le dimostrazioni usare esclusivamente dati fittizi.

## Getting Started

### Prerequisites

- Git
- Node.js 20+ and npm
- Docker Engine/Desktop with Docker Compose (for the containerized setup)

### 1. Clone and configure

Download and extract the current release archive `MediGuard-release-prep-v11.zip` before following these instructions. The public repository's default branch must be synchronized with this release before it is used as the installation source.

From the extracted project directory:

```bash
npm ci
npm run setup
```

The setup command creates a local `.env` with strong random secrets and a matching VAPID key pair. Set `VAPID_SUBJECT` to a real contact email before enabling Web Push. Never commit or share `.env`.

### 2. Run with Docker Compose

The Compose configuration reads `.env`, starts PostgreSQL, waits for its health check, then starts the application. The app container overrides `DATABASE_URL` with `DATABASE_URL_DOCKER`, which uses the Compose service hostname `postgres`. Both application and database ports are bound to loopback by default; use a reverse proxy with trusted HTTPS for access from other devices.

```bash
docker compose up -d --build
docker compose logs -f app
```

The container runs `prisma migrate deploy` before starting Next.js. Open `http://localhost:3000`. To import the medication catalogue once, run `docker compose exec app npx prisma db seed`.

To stop the application without deleting database data:

```bash
docker compose down
```

Do not use `docker compose down -v` unless you intentionally want to delete the PostgreSQL volume and all stored data.

### 3. Run locally without Docker

Start PostgreSQL separately, then set `DATABASE_URL` in `.env` to the host-accessible database URL (normally `localhost`). Install dependencies and apply migrations:

```bash
npm ci
npx prisma generate
npx prisma migrate deploy
npm run dev
```

Do not run the local development server and the Compose app on the same host port at the same time unless you change one of their port mappings.

### 4. IoT device authentication

The IoT endpoints reject requests without a device token. Configure `IOT_DEVICE_TOKENS_JSON` in the server `.env` as a JSON object mapping the patient's user UUID to one or more long, unique device tokens:

```dotenv
IOT_DEVICE_TOKENS_JSON='{"USER_UUID":["STATION_TOKEN","PENDANT_TOKEN"]}'
```

Generate a token (for example with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`), then set the server mapping and the corresponding token in each device. You can share one token or use a separate token for each device. Copy each `secrets.example.h` to `secrets.h` in its device folder and configure Wi-Fi, `MEDIGUARD_SERVER_BASE_URL`, and `MEDIGUARD_IOT_DEVICE_TOKEN`. The user UUID is no longer sent as a query parameter; the server derives the authorized user from the token mapping. Add the actual user UUID (available from `/api/auth/me` while signed in) as the JSON key in `IOT_DEVICE_TOKENS_JSON`.

**Important:** do not use device tokens or real health data over an untrusted network or plain HTTP. Configure HTTPS and validate the server certificate in the ESP32 firmware before real-world use. Keep `secrets.h` out of Git and rotate device tokens if firmware is shared publicly.

### 5. Global notification processing

The user-facing `/api/terapia/check-now` endpoint only returns due intakes for the authenticated user. Global push processing is separated into `/api/notifications/process` and requires:

```http
Authorization: Bearer <CRON_SECRET>
```

Do not expose `CRON_SECRET` in frontend code. The processor must be called by a trusted scheduler every minute because scheduled reminders are evaluated against the current local minute. See [docs/INSTALLAZIONE.md](docs/INSTALLAZIONE.md) for the authenticated request and push test procedure. The VAPID public key is loaded at runtime from `/api/notifications/config`, so changing it does not require rebuilding the client bundle.

## Available Scripts

| Command | Description |
|---|---|
| `npm run dev` | Starts the development server |
| `npm run build` | Creates a production build |
| `npm run start` | Starts the production server |
| `npm run lint` | Runs ESLint |
| `npm run setup` | Generates a local `.env` with unique secrets and VAPID keys |
| `npm run db:seed` | Imports the medication catalogue into the configured database |
| `npm test` | Runs the automated test suite |

## My Contribution

MediGuard was developed as a team project. My contribution covered a substantial part of the application's development and technical coordination.

My responsibilities included:

- Technical supervision and coordination of development activities.
- Frontend implementation and interface integration.
- Backend development through Next.js API Routes.
- Integration of API modules developed by other team members.
- Database and application component integration.
- Docker and deployment environment configuration.
- Coordination between the web application and IoT-related components.

This experience involved working across the full-stack architecture, integrating independently developed components, and maintaining consistency between frontend, backend, database, and external hardware.

## Project Context

MediGuard was developed as an academic team project between November 2025 and February 2026.

The project explored the integration of web technologies, database management, notifications, and IoT devices in the context of medication and caregiver management.

The application is currently maintained as a portfolio project.

## Repository

[GitHub – MediGuard](https://github.com/SebaGra-coder/MediGuard-Full-Stack-Pharmaceutical-Inventory-Management-Platform)

### Web Push delivery deduplication

The protected notification processor stores delivery claims in `notifica_web_push_delivery`
to suppress duplicate sends caused by repeated or concurrent cron requests. Failed
deliveries are retryable. As with any external push provider, a crash between provider
acceptance and local acknowledgement can still result in a retry; delivery is not an
exactly-once guarantee. Apply the migration only after a database backup and a test
run against a disposable database.

## Privacy and demonstration safety

MediGuard is an academic/portfolio prototype, not a certified medical device or healthcare service. Use synthetic data only. Before allowing external users to submit personal data, complete and review the privacy notice in `docs/PRIVACY_TEMPLATE.md`, define retention/deletion procedures, and review hosting, access control, backups, and security operations. The template is not a substitute for legal review.
