import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNotificationDeliveryKey,
  createNotificationScopeKey,
  deliverNotificationOnce
} from '../src/lib/notification-delivery.mjs';

function createFakePrisma() {
  const rows = new Map();
  return {
    rows,
    notifica_web_push_delivery: {
      async create({ data }) {
        if (rows.has(data.chiave_idempotenza)) {
          const error = new Error('Unique constraint');
          error.code = 'P2002';
          throw error;
        }
        rows.set(data.chiave_idempotenza, { ...data });
        return rows.get(data.chiave_idempotenza);
      },
      async updateMany({ where, data }) {
        const row = rows.get(where.chiave_idempotenza);
        if (!row) return { count: 0 };
        const expired = row.stato === 'PROCESSING' && row.lease_scadenza < where.OR[1].lease_scadenza.lt;
        const failed = row.stato === 'FAILED';
        if (!expired && !failed) return { count: 0 };
        const { tentativi, ...otherData } = data;
        Object.assign(row, otherData);
        if (tentativi?.increment) row.tentativi += tentativi.increment;
        return { count: 1 };
      },
      async update({ where, data }) {
        const row = rows.get(where.chiave_idempotenza);
        if (!row) throw new Error('Missing delivery row');
        Object.assign(row, data);
        return row;
      }
    }
  };
}

test('la chiave è stabile per lo stesso destinatario e contenuto, ma cambia per destinatario', () => {
  const input = { scopeKey: '2026-12-21:therapy:therapy-1', subscriptionId: 'sub-1', payload: '{"title":"Dose"}' };
  assert.equal(createNotificationDeliveryKey(input), createNotificationDeliveryKey(input));
  assert.notEqual(createNotificationDeliveryKey(input), createNotificationDeliveryKey({ ...input, subscriptionId: 'sub-2' }));
});


test('orari diversi della stessa terapia hanno scope di consegna distinti', () => {
  const morning = createNotificationScopeKey({ baseScope: '2026-12-22:therapy:t-1', scheduledLocalTime: '08:00' });
  const evening = createNotificationScopeKey({ baseScope: '2026-12-22:therapy:t-1', scheduledLocalTime: '20:00' });
  assert.notEqual(morning, evening);
  assert.equal(
    createNotificationDeliveryKey({ scopeKey: morning, subscriptionId: 'sub-1', payload: '{"title":"Dose"}' }) ===
    createNotificationDeliveryKey({ scopeKey: evening, subscriptionId: 'sub-1', payload: '{"title":"Dose"}' }),
    false
  );
});

test('lo stesso orario locale mantiene uno scope stabile tra retry', () => {
  const first = createNotificationScopeKey({ baseScope: '2026-12-22:therapy:t-1', scheduledLocalTime: '08:00' });
  const retry = createNotificationScopeKey({ baseScope: '2026-12-22:therapy:t-1', scheduledLocalTime: '08:00' });
  assert.equal(first, retry);
});

test('una notifica SENT non viene inviata nuovamente', async () => {
  const prisma = createFakePrisma();
  let sends = 0;
  const args = { prisma, idempotencyKey: 'key-1', send: async () => { sends += 1; } };
  assert.deepEqual(await deliverNotificationOnce(args), { sent: true, skipped: false });
  assert.deepEqual(await deliverNotificationOnce(args), { sent: false, skipped: true });
  assert.equal(sends, 1);
});

test('una consegna FAILED può essere ritentata', async () => {
  const prisma = createFakePrisma();
  let sends = 0;
  const args = { prisma, idempotencyKey: 'key-2', send: async () => { sends += 1; if (sends === 1) throw new Error('temporary'); } };
  assert.deepEqual(await deliverNotificationOnce(args), { sent: false, skipped: false, error: true });
  assert.deepEqual(await deliverNotificationOnce(args), { sent: true, skipped: false });
  assert.equal(sends, 2);
});

test('una richiesta concorrente non reclama una consegna ancora in lease', async () => {
  const prisma = createFakePrisma();
  let sends = 0;
  const args = { prisma, idempotencyKey: 'key-3', now: new Date('2026-12-21T12:00:00Z'), send: async () => { sends += 1; } };
  await prisma.notifica_web_push_delivery.create({ data: {
    chiave_idempotenza: 'key-3', stato: 'PROCESSING', tentativi: 1,
    lease_scadenza: new Date('2026-12-21T12:02:00Z')
  } });
  assert.deepEqual(await deliverNotificationOnce(args), { sent: false, skipped: true });
  assert.equal(sends, 0);
});


test('una consegna PROCESSING scaduta può essere recuperata', async () => {
  const prisma = createFakePrisma();
  const now = new Date('2026-12-21T12:05:00Z');
  await prisma.notifica_web_push_delivery.create({ data: {
    chiave_idempotenza: 'key-4', stato: 'PROCESSING', tentativi: 1,
    lease_scadenza: new Date('2026-12-21T12:02:00Z')
  } });
  let sends = 0;
  const result = await deliverNotificationOnce({
    prisma, idempotencyKey: 'key-4', now, send: async () => { sends += 1; }
  });
  assert.deepEqual(result, { sent: true, skipped: false });
  assert.equal(sends, 1);
  assert.equal(prisma.rows.get('key-4').tentativi, 2);
});

test('due esecuzioni concorrenti non inviano due volte la stessa notifica', async () => {
  const prisma = createFakePrisma();
  let sends = 0;
  const args = { prisma, idempotencyKey: 'key-5', send: async () => {
    sends += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
  } };
  const results = await Promise.all([deliverNotificationOnce(args), deliverNotificationOnce(args)]);
  assert.equal(sends, 1);
  assert.equal(results.filter((result) => result.sent).length, 1);
  assert.equal(results.filter((result) => result.skipped).length, 1);
});
