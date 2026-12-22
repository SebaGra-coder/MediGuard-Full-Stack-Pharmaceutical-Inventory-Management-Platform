import { createHash } from 'node:crypto';

const LEASE_DURATION_MS = 2 * 60 * 1000;

/** Add the scheduled Italian wall-clock minute to a recurring notification scope.
 * This keeps multiple doses in the same day independent while retries in the
 * same minute still share one idempotency key.
 */
export function createNotificationScopeKey({ baseScope, scheduledLocalTime }) {
    if (typeof baseScope !== 'string' || !baseScope) {
        throw new TypeError('baseScope must be a non-empty string');
    }
    if (typeof scheduledLocalTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduledLocalTime)) {
        throw new TypeError('scheduledLocalTime must use HH:mm');
    }
    return `${baseScope}:at:${scheduledLocalTime}`;
}

export function createNotificationDeliveryKey({ scopeKey, subscriptionId, payload }) {
    return createHash('sha256')
        .update(`${scopeKey}\n${subscriptionId}\n${payload}`)
        .digest('hex');
}

/**
 * Claims a delivery record before sending. Unique keys serialize concurrent
 * cron executions. Failed sends can be retried; abandoned claims expire after
 * a short lease. A crash after the external push succeeds but before SENT is
 * persisted can still cause a retry: Web Push has no exactly-once transaction.
 */
export async function deliverNotificationOnce({ prisma, idempotencyKey, send, now = new Date() }) {
    const leaseExpiresAt = new Date(now.getTime() + LEASE_DURATION_MS);
    const createData = {
        chiave_idempotenza: idempotencyKey,
        stato: 'PROCESSING',
        tentativi: 1,
        lease_scadenza: leaseExpiresAt
    };

    try {
        await prisma.notifica_web_push_delivery.create({ data: createData });
    } catch (error) {
        if (error?.code !== 'P2002') throw error;

        const reclaimed = await prisma.notifica_web_push_delivery.updateMany({
            where: {
                chiave_idempotenza: idempotencyKey,
                OR: [
                    { stato: 'FAILED' },
                    { stato: 'PROCESSING', lease_scadenza: { lt: now } }
                ]
            },
            data: {
                stato: 'PROCESSING',
                lease_scadenza: leaseExpiresAt,
                tentativi: { increment: 1 },
                ultimo_errore: null
            }
        });

        if (reclaimed.count !== 1) return { sent: false, skipped: true };
    }

    try {
        await send();
        await prisma.notifica_web_push_delivery.update({
            where: { chiave_idempotenza: idempotencyKey },
            data: { stato: 'SENT', data_invio: new Date(), ultimo_errore: null }
        });
        return { sent: true, skipped: false };
    } catch (error) {
        await prisma.notifica_web_push_delivery.update({
            where: { chiave_idempotenza: idempotencyKey },
            data: {
                stato: 'FAILED',
                ultimo_errore: String(error?.message || error).slice(0, 2000)
            }
        });
        return { sent: false, skipped: false, error: true };
    }
}
