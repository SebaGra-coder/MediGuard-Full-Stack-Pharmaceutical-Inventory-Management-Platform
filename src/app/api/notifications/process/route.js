import { prisma } from '@/lib/prisma';
import { NextResponse } from 'next/server';
import webpush from 'web-push';
import { timingSafeEqual } from 'node:crypto';
import { createNotificationDeliveryKey, createNotificationScopeKey, deliverNotificationOnce } from '@/lib/notification-delivery.mjs';
import { addCalendarDays, dateOnlyFromValue, differenceInCalendarDays, getDateStringInTimeZone, getEndOfDayUtc, getStartOfDayUtc, getTimeStringInTimeZone, zonedDateTimeToUtc } from '@/lib/date-time.mjs';



export async function GET(request) {
    const cronSecret = process.env.CRON_SECRET;
    const authorization = request.headers.get('authorization') || '';
    const expectedAuthorization = cronSecret ? `Bearer ${cronSecret}` : '';
    const providedBytes = Buffer.from(authorization, 'utf8');
    const expectedBytes = Buffer.from(expectedAuthorization, 'utf8');
    const authorized = Boolean(
        cronSecret &&
        providedBytes.length === expectedBytes.length &&
        timingSafeEqual(providedBytes, expectedBytes)
    );
    if (!authorized) {
        return NextResponse.json({ error: 'Non autorizzato.' }, { status: 401 });
    }

    try {
        if (
            !process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ||
            !process.env.VAPID_PRIVATE_KEY
        ) {
            return NextResponse.json(
                { error: 'Configurazione Web Push non disponibile.' },
                { status: 500 }
            );
        }

        webpush.setVapidDetails(
            process.env.VAPID_SUBJECT || 'mailto:example@yourdomain.com',
            process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
            process.env.VAPID_PRIVATE_KEY
        );
        // Use one instant for the clock comparison and its idempotency scope.
        // The helper enforces a 00-23 hour cycle (some it-IT formatters emit 24:00).
        const now = new Date();
        const oraItaliana = getTimeStringInTimeZone(now);

        // Controlla se è una richiesta forzata (es. dal pulsante di test)
        const { searchParams } = new URL(request.url);
        const forceCheck = searchParams.get('force') === 'true';

        console.log(`Check-now globale: controllo farmaci per le ore ${oraItaliana} (Force: ${forceCheck})`);

        // Sets per evitare notifiche doppie (Terapia vs Armadietto)
        const medicinesWithStockWarning = new Set();
        const medicinesWithExpiryWarning = new Set();
        const notificheInviate = [];

        // ---------------------------------------------------------
        // 1. CONTROLLO TERAPIE (Logica Predittiva e Contestuale)
        // ---------------------------------------------------------
        const terapieAttive = await prisma.piano_terapeutico.findMany({
            where: {
                terapia_attiva: true,
                paziente: { is: { account_attivo: true } }
            },
            include: {
                paziente: {
                    include: {
                        notifiche: true, // Include le sottoscrizioni push dell'utente
                        assistito: { // Relazioni dove l'utente è l'assistito
                            // Do not disclose therapy details to a caregiver whose plan permission is NIENTE.
                            where: { permessi_piano: { not: 'NIENTE' } },
                            include: {
                                caregiver: { // L'utente che fa da caregiver
                                    include: {
                                        notifiche: true
                                    }
                                }
                            }
                        }
                    }
                },
                farmaco: {
                    include: {
                        farmaco: true
                    }
                }
            }
        });

        // Calcolo orario per ritardo (30 minuti fa)
        const localDate = getDateStringInTimeZone(now);
        // Force checks are manual diagnostics: allow a new test in a later minute,
        // while still suppressing duplicate concurrent clicks in the same minute.
        const notificationScope = forceCheck
            ? `${localDate}:force:${Math.floor(now.getTime() / 60_000)}`
            : localDate;
        // A therapy may have several doses on the same day. Include the current
        // Rome-local minute so the morning reminder cannot suppress an evening one.
        const scheduledDeliveryScope = createNotificationScopeKey({
            baseScope: notificationScope,
            scheduledLocalTime: oraItaliana
        });
        const thirtyMinsAgo = new Date(now.getTime() - 30 * 60000);
        const oraMeno30 = getTimeStringInTimeZone(thirtyMinsAgo);

        for (const terapia of terapieAttive) {
            const orariArray = Array.isArray(terapia.orari) ? [...new Set(terapia.orari)] : [];
            const messagesToSend = [];
            const caregiverMessagesToSend = []; // Messaggi specifici per i caregiver

            // --- A. PROMEMORIA ASSUNZIONE (Legato all'orario) ---
            // Se forceCheck è true, inviamo il promemoria per testare (se ci sono orari definiti)
            if (orariArray.includes(oraItaliana) || (forceCheck && orariArray.length > 0)) {

                // Cerca l'evento specifico di oggi nel registro assunzioni per l'ID
                const oggiInizio = getStartOfDayUtc(localDate);
                const oggiFine = getEndOfDayUtc(localDate);
                const targetTime = zonedDateTimeToUtc(localDate, oraItaliana);
                const targetTimeEnd = targetTime ? new Date(targetTime.getTime() + 60_000) : null;

                const assunzioneRecord = await prisma.registro_assunzioni.findFirst({
                    where: {
                        id_terapia: terapia.id_terapia,
                        data_programmata: forceCheck
                            ? { gte: oggiInizio, lte: oggiFine }
                            : { gte: targetTime, lt: targetTimeEnd },
                        esito: null // Solo quelle non ancora confermate
                    },
                    orderBy: { data_programmata: 'asc' }
                });

                messagesToSend.push({
                    title: `Promemoria: ${terapia.farmaco?.farmaco?.denominazione || 'Farmaco'}`,
                    body: `È il momento di assumere la tua dose di ${terapia.dose_singola}.`,
                    data: {
                        url: '/Pages/Terapie',
                        id_evento: assunzioneRecord?.id_evento
                    },
                    actions: assunzioneRecord ? [
                        { action: 'confirm', title: '✅ Conferma Assunzione' }
                    ] : []
                });
            }

            // --- A.1 CONTROLLO RITARDO ASSUNZIONE (30 min dopo orario previsto) ---
            if (orariArray.includes(oraMeno30)) {
                const lateDate = getDateStringInTimeZone(thirtyMinsAgo);
                const targetTime = zonedDateTimeToUtc(lateDate, oraMeno30);
                const targetTimeEnd = targetTime ? new Date(targetTime.getTime() + 60_000) : null;

                // Cerchiamo l'assunzione esatta prevista trenta minuti fa, ancora pending.
                const assunzioneInRitardo = targetTime && targetTimeEnd
                    ? await prisma.registro_assunzioni.findFirst({
                        where: {
                            id_terapia: terapia.id_terapia,
                            data_programmata: { gte: targetTime, lt: targetTimeEnd },
                            esito: null
                        }
                    })
                    : null;

                if (assunzioneInRitardo) {
                    caregiverMessagesToSend.push({
                        title: `⚠️ Ritardo Assunzione: ${terapia.paziente.nome} ${terapia.paziente.cognome}`,
                        body: `L'assistito non ha confermato l'assunzione di ${terapia.farmaco?.farmaco?.denominazione} prevista per le ${oraMeno30}.`,
                        data: { url: `/Pages/Assistito/${terapia.paziente.id_utente}` }
                    });
                }
            }


            // --- B. AVVISI DI STATO (Slegati dall'orario) ---
            // Eseguiti una volta al giorno (es. 09:00) o se forzati manualmente
            if (oraItaliana === '09:00' || forceCheck) {

                // 1. Controllo Scadenza (Intermittente: 5, 3, 2 giorni)
                if (terapia.farmaco && terapia.farmaco.data_scadenza) {
                    const expiryDate = dateOnlyFromValue(terapia.farmaco.data_scadenza);
                    const diffDays = expiryDate
                        ? differenceInCalendarDays(localDate, expiryDate)
                        : null;

                    if (diffDays < 0) {
                        const msg = {
                            title: `⛔ FARMACO SCADUTO: ${terapia.farmaco?.farmaco.denominazione}`,
                            body: `Attenzione! Il farmaco per la tua terapia è scaduto. Non assumerlo.`,
                            data: { url: '/Pages/Terapie' }
                        };
                        messagesToSend.push(msg);

                        // Avviso anche Caregiver
                        caregiverMessagesToSend.push({
                            title: `⛔ Scadenza Farmaco: ${terapia.paziente.nome}`,
                            body: `Il farmaco ${terapia.farmaco?.farmaco.denominazione} dell'assistito è scaduto.`,
                            data: { url: `/Pages/Assistito/${terapia.paziente.id_utente}` }
                        });

                        medicinesWithExpiryWarning.add(terapia.id_farmaco_armadietto);
                    } else if ([5, 3, 2, 0].includes(diffDays)) {
                        // Notifica intermittente; zero indica che la scadenza è oggi.
                        const msg = {
                            title: diffDays === 0
                                ? `⚠️ Scadenza Oggi: ${terapia.farmaco?.farmaco.denominazione}`
                                : `⚠️ Scadenza Imminente: ${terapia.farmaco?.farmaco.denominazione}`,
                            body: diffDays === 0
                                ? 'Il farmaco per la tua terapia scade oggi.'
                                : `Il farmaco per la tua terapia scade tra ${diffDays} giorni.`,
                            data: { url: '/Pages/Terapie' }
                        };
                        messagesToSend.push(msg);

                        // Avviso anche Caregiver
                        caregiverMessagesToSend.push({
                            title: `⚠️ Scadenza Imminente: ${terapia.paziente.nome}`,
                            body: `Il farmaco ${terapia.farmaco?.farmaco.denominazione} scade tra ${diffDays} giorni.`,
                            data: { url: `/Pages/Assistito/${terapia.paziente.id_utente}` }
                        });

                        medicinesWithExpiryWarning.add(terapia.id_farmaco_armadietto);
                    }
                }

                // 2. Controllo Scorte (Notifica Separata e Predittiva)
                if (terapia.farmaco && terapia.farmaco.quantita_rimanente !== null) {
                    const stock = terapia.farmaco.quantita_rimanente;
                    const dose = Number(terapia.dose_singola) || 0;
                    const numAssunzioni = Array.isArray(terapia.orari) ? terapia.orari.length : 0;
                    const consumoGiornaliero = dose * numAssunzioni;

                    let scortaBassa = false;

                    if (terapia.data_fine) {
                        const oggi = new Date();
                        const dataFine = dateOnlyFromValue(terapia.data_fine);
                        const fine = dataFine ? getEndOfDayUtc(dataFine) : null;

                        if (fine && fine >= oggi) {
                            const diffMs = fine.getTime() - oggi.getTime();
                            const giorniRimanenti = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
                            const fabbisognoTotale = consumoGiornaliero * giorniRimanenti;
                            if (stock < fabbisognoTotale) scortaBassa = true;
                        }
                    } else {
                        // Terapia continuativa: avvisa se scorta < 3 giorni (o <= 3 unità fallback)
                        const soglia = consumoGiornaliero > 0 ? (consumoGiornaliero * 3) : 3;
                        if (stock <= soglia) scortaBassa = true;
                    }

                    if (scortaBassa) {
                        const msgTitle = stock === 0 ? `⚠️ Scorta finita: ${terapia.farmaco?.farmaco?.denominazione}` : `⚠️ Scorta insufficiente: ${terapia.farmaco?.farmaco?.denominazione}`;
                        const msgBody = stock === 0 ? `Rimangono 0 unità. Impossibile proseguire la terapia.` : `Scorta non sufficiente per coprire il piano terapeutico (${stock} rimasti).`;

                        messagesToSend.push({
                            title: msgTitle,
                            body: msgBody,
                            data: { url: '/Pages/Terapie' }
                        });

                        // Avviso Caregiver
                        caregiverMessagesToSend.push({
                            title: `⚠️ Problema Scorte: ${terapia.paziente.nome}`,
                            body: `L'assistito ha scorte insufficienti di ${terapia.farmaco?.farmaco?.denominazione} (${stock} rimasti).`,
                            data: { url: `/Pages/Assistito/${terapia.paziente.id_utente}` }
                        });

                        medicinesWithStockWarning.add(terapia.id_farmaco_armadietto);
                    }
                }
            }

            // --- C. INVIO NOTIFICHE PAZIENTE ---
            if (messagesToSend.length > 0 && terapia.paziente.notifiche && terapia.paziente.notifiche.length > 0) {
                for (const msg of messagesToSend) {
                    const payload = JSON.stringify(msg);
                    console.log(`🔔 [TEST] Notifica PAZIENTE per ${terapia.farmaco?.farmaco?.denominazione}:`, payload);
                    terapia.paziente.notifiche.forEach(sub => {
                        notificheInviate.push(
                            sendNotificationSafely(sub, payload, `${scheduledDeliveryScope}:therapy:${terapia.id_terapia}`)
                        );
                    });
                }
            }

            // --- D. INVIO NOTIFICHE CAREGIVER ---
            if (caregiverMessagesToSend.length > 0 && terapia.paziente.assistito && terapia.paziente.assistito.length > 0) {
                // Iteriamo su tutte le relazioni di assistenza per trovare i caregiver
                for (const relazione of terapia.paziente.assistito) {
                    const caregiver = relazione.caregiver;
                    if (caregiver && caregiver.account_attivo && caregiver.notifiche && caregiver.notifiche.length > 0) {
                        for (const msg of caregiverMessagesToSend) {
                            const payload = JSON.stringify(msg);
                            console.log(`🔔 [TEST] Notifica CAREGIVER (${caregiver.email}) per ${terapia.paziente.nome}:`, payload);
                            caregiver.notifiche.forEach(sub => {
                                notificheInviate.push(
                                    sendNotificationSafely(sub, payload, `${scheduledDeliveryScope}:therapy:${terapia.id_terapia}:caregiver`)
                                );
                            });
                        }
                    }
                }
            }
        }

        // ---------------------------------------------------------
        // 2. CONTROLLO ARMADIETTO (Logica Assoluta e Generale)
        // ---------------------------------------------------------
        if (oraItaliana === '09:00' || forceCheck) {
            // Trova farmaci con scorta bassa (<=5) o in scadenza (<=15gg)
            const farmaciArmadietto = await prisma.farmaco_armadietto.findMany({
                where: {
                    utente: { is: { account_attivo: true } },
                    OR: [
                        { quantita_rimanente: { lte: 5 } },
                        { data_scadenza: { lte: getEndOfDayUtc(addCalendarDays(localDate, 15)) } }
                    ]
                },
                include: {
                    utente: {
                        include: {
                            notifiche: true,
                            assistito: { // Include solo caregiver autorizzati all'armadietto
                                where: { permessi_armadietto: { not: 'NIENTE' } },
                                include: {
                                    caregiver: {
                                        include: { notifiche: true }
                                    }
                                }
                            }
                        }
                    },
                    farmaco: true
                }
            });

            for (const farmaco of farmaciArmadietto) {
                if (!farmaco.utente) continue;

                const messagesToSend = [];
                const caregiverMessagesToSend = [];

                // A. Controllo Scadenza (Generale)
                if (farmaco.data_scadenza) {
                    // Se già notificato dalla terapia, salta per evitare doppi avvisi
                    if (!medicinesWithExpiryWarning.has(farmaco.id_farmaco_armadietto)) {
                        const expiryDate = dateOnlyFromValue(farmaco.data_scadenza);
                        const diffDays = expiryDate
                            ? differenceInCalendarDays(localDate, expiryDate)
                            : null;

                        if (diffDays < 0) {
                            const msg = {
                                title: `⛔ Armadietto: ${farmaco.farmaco.denominazione} SCADUTO`,
                                body: `Un farmaco nel tuo armadietto è scaduto.`,
                                data: { url: '/Pages/Armadietto' }
                            };
                            messagesToSend.push(msg);

                            caregiverMessagesToSend.push({
                                title: `⛔ Armadietto: ${farmaco.utente.nome}`,
                                body: `Il farmaco ${farmaco.farmaco.denominazione} nell'armadietto dell'assistito è scaduto.`,
                                data: { url: `/Pages/Assistito/${farmaco.utente.id_utente}` }
                            });

                        } else if ([15, 7, 1, 0].includes(diffDays)) {
                            const msg = {
                                title: `⚠️ Armadietto: ${farmaco.farmaco.denominazione}`,
                                body: diffDays === 0 ? 'Scade oggi.' : `Scade tra ${diffDays} giorni.`,
                                data: { url: '/Pages/Armadietto' }
                            };
                            messagesToSend.push(msg);

                            caregiverMessagesToSend.push({
                                title: `⚠️ Armadietto: ${farmaco.utente.nome}`,
                                body: diffDays === 0
                                    ? `Il farmaco ${farmaco.farmaco.denominazione} dell'assistito scade oggi.`
                                    : `Il farmaco ${farmaco.farmaco.denominazione} dell'assistito scade tra ${diffDays} giorni.`,
                                data: { url: `/Pages/Assistito/${farmaco.utente.id_utente}` }
                            });
                        }
                    }
                }

                // B. Controllo Scorte (Generale - Soglia fissa 5)
                if (farmaco.quantita_rimanente !== null && farmaco.quantita_rimanente <= 5) {
                    // Se già notificato dalla terapia, salta
                    if (!medicinesWithStockWarning.has(farmaco.id_farmaco_armadietto)) {
                        const msg = {
                            title: `⚠️ Armadietto: Scorta bassa per ${farmaco.farmaco.denominazione}`,
                            body: `Rimangono solo ${farmaco.quantita_rimanente} unità.`,
                            data: { url: '/Pages/Armadietto' }
                        };
                        messagesToSend.push(msg);

                        caregiverMessagesToSend.push({
                            title: `⚠️ Armadietto: ${farmaco.utente.nome}`,
                            body: `Scorta bassa di ${farmaco.farmaco.denominazione} per l'assistito (${farmaco.quantita_rimanente} rimasti).`,
                            data: { url: `/Pages/Assistito/${farmaco.utente.id_utente}` }
                        });
                    }
                }

                // Invio notifiche Utente
                if (messagesToSend.length > 0 && farmaco.utente.notifiche && farmaco.utente.notifiche.length > 0) {
                    for (const msg of messagesToSend) {
                        const payload = JSON.stringify(msg);
                        console.log(`🔔 [TEST] Notifica ARMADIETTO per ${farmaco.farmaco.denominazione}:`, payload);
                        farmaco.utente.notifiche.forEach(sub => {
                            notificheInviate.push(sendNotificationSafely(sub, payload, `${scheduledDeliveryScope}:cabinet:${farmaco.id_farmaco_armadietto}`));
                        });
                    }
                }

                // Invio notifiche Caregiver
                if (caregiverMessagesToSend.length > 0 && farmaco.utente.assistito && farmaco.utente.assistito.length > 0) {
                    for (const relazione of farmaco.utente.assistito) {
                        const caregiver = relazione.caregiver;
                        if (caregiver && caregiver.account_attivo && caregiver.notifiche && caregiver.notifiche.length > 0) {
                            for (const msg of caregiverMessagesToSend) {
                                const payload = JSON.stringify(msg);
                                console.log(`🔔 [TEST] Notifica CAREGIVER ARMADIETTO (${caregiver.email}):`, payload);
                                caregiver.notifiche.forEach(sub => {
                                    notificheInviate.push(sendNotificationSafely(sub, payload, `${scheduledDeliveryScope}:cabinet:${farmaco.id_farmaco_armadietto}:caregiver`));
                                });
                            }
                        }
                    }
                }
            }
        }

        // Attendi il completamento di tutti gli invii
        const deliveryResults = await Promise.all(notificheInviate);
        const deliveredCount = deliveryResults.filter((result) => result?.sent).length;
        const skippedCount = deliveryResults.filter((result) => result?.skipped).length;
        const failedCount = deliveryResults.filter((result) => result?.error).length;

        return NextResponse.json({
            success: true,
            orario_controllato: oraItaliana,
            notifiche_processate: deliveredCount,
            notifiche_saltate: skippedCount,
            notifiche_fallite: failedCount
        });

    } catch (error) {
        console.error("Errore check-now globale:", error);
        return NextResponse.json({ error: 'Errore interno del server' }, { status: 500 });
    }
}

// Invio idempotente per destinatario e contesto: un retry del cron non duplica
// le notifiche già consegnate e due cron concorrenti non inviano lo stesso avviso.
async function sendNotificationSafely(sub, payload, scopeKey) {
    const idempotencyKey = createNotificationDeliveryKey({
        scopeKey,
        subscriptionId: sub.id_sottoscrizione,
        payload
    });

    return deliverNotificationOnce({
        prisma,
        idempotencyKey,
        send: async () => {
            const pushConfig = {
                endpoint: sub.endpoint_browser,
                keys: sub.chiavi_cifratura_json
            };
            try {
                await webpush.sendNotification(pushConfig, payload);
                return true;
            } catch (error) {
                if (error.statusCode === 410 || error.statusCode === 404) {
                    await prisma.sottoscrizione_web_push.deleteMany({
                        where: { id_sottoscrizione: sub.id_sottoscrizione }
                    });
                }
                throw error;
            }
        }
    });
}
