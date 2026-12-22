import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import webpush from 'web-push';

const envPath = '.env';
if (existsSync(envPath)) {
  console.error('Il file .env esiste già. Per sicurezza non verrà sovrascritto.');
  process.exit(1);
}

const postgresPassword = randomBytes(32).toString('base64url');
const jwtSecret = randomBytes(48).toString('base64url');
const cronSecret = randomBytes(48).toString('base64url');
const vapidKeys = webpush.generateVAPIDKeys();

const content = `# Generated locally by npm run setup. Never commit this file.\nPOSTGRES_USER=mediguard\nPOSTGRES_PASSWORD=${postgresPassword}\nPOSTGRES_DB=mediguard_db\n\nDATABASE_URL=postgresql://mediguard:${postgresPassword}@localhost:5432/mediguard_db?schema=public\nDATABASE_URL_DOCKER=postgresql://mediguard:${postgresPassword}@postgres:5432/mediguard_db?schema=public\n\nJWT_SECRET=${jwtSecret}\nCRON_SECRET=${cronSecret}\n\nNEXT_PUBLIC_VAPID_PUBLIC_KEY=${vapidKeys.publicKey}\nVAPID_PRIVATE_KEY=${vapidKeys.privateKey}\nVAPID_SUBJECT=mailto:admin@example.com\n\nIOT_DEVICE_TOKENS_JSON={}\n`;

writeFileSync(envPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
console.log('Configurazione .env creata.');
console.log('Segreti JWT, CRON, password PostgreSQL e chiavi VAPID generati casualmente.');
console.log('IMPORTANTE: modifica VAPID_SUBJECT con un indirizzo email di contatto reale prima di attivare le notifiche in un’installazione pubblica.');
console.log('Non condividere e non caricare .env su GitHub.');
