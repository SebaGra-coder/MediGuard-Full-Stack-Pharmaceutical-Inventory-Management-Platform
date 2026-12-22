import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import jwt from 'jsonwebtoken';
import { prisma } from '@/lib/prisma';
import { addCalendarDays, dateOnlyFromValue, getDateStringInTimeZone, getEndOfDayUtc, getStartOfDayUtc, getTimeStringInTimeZone, zonedDateTimeToUtc } from '@/lib/date-time.mjs';

/**
 * Verifica la sessione dell'utente autenticato.
 */
async function getAuthenticatedUser() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token');

  if (!token) {
    return {
      error: NextResponse.json(
        { success: false, error: 'Autenticazione richiesta.' },
        { status: 401 }
      )
    };
  }

  try {
    const secret = process.env.JWT_SECRET;

    if (!secret) {
      throw new Error('JWT_SECRET non configurato');
    }

    const decoded = jwt.verify(token.value, secret);

    if (!decoded.id) {
      throw new Error('Token senza ID utente');
    }

    const user = await prisma.utente.findUnique({
      where: { id_utente: decoded.id },
      select: { id_utente: true }
    });

    if (!user) {
      return {
        error: NextResponse.json(
          { success: false, error: 'Utente non trovato.' },
          { status: 401 }
        )
      };
    }

    return { userId: user.id_utente };

  } catch {
    return {
      error: NextResponse.json(
        { success: false, error: 'Sessione non valida.' },
        { status: 401 }
      )
    };
  }
}

/**
 * Verifica se l'utente può accedere alle terapie di un assistito.
 *
 * Proprietario: accesso completo.
 * Caregiver ADMIN: lettura e scrittura.
 * Caregiver SOLO_LETTURA: sola lettura.
 * Caregiver NIENTE: nessun accesso.
 */
async function checkPatientPermission(userId, patientId, requireWrite = false) {
  // L'assistito può gestire le proprie terapie.
  if (userId === patientId) {
    return { authorized: true, permission: 'OWNER' };
  }

  // Verifica la relazione tra caregiver e assistito.
  const relazione = await prisma.relazione.findFirst({
    where: {
      id_caregiver: userId,
      id_assistito: patientId
    },
    select: {
      permessi_piano: true
    }
  });

  if (!relazione) {
    return { authorized: false };
  }

  const permission = relazione.permessi_piano;

  if (permission === 'NIENTE') {
    return { authorized: false };
  }

  if (requireWrite && permission !== 'ADMIN') {
    return { authorized: false };
  }

  return {
    authorized: true,
    permission
  };
}

/**
 * GESTIONE POST: Registra una nuova assunzione (o mancata assunzione)
 * Supporta due modalità operative:
 * 1. Pianificazione Massiva: Genera automaticamente le assunzioni future basandosi su data inizio/fine e orari.
 * 2. Inserimento Singolo: Registra un evento specifico (utile per terapie "al bisogno" o aggiustamenti manuali).
 */

export async function POST(request) {
  try {
    // 1. Verifica autenticazione
    const auth = await getAuthenticatedUser();

    if (auth.error) {
      return auth.error;
    }

    const body = await request.json();
    const {
      id_terapia,
      data_inizio,
      data_fine,
      orari,
      data_programmata,
      orario_effettivo,
      esito
    } = body;

    // 2. Validazione
    if (!id_terapia) {
      return NextResponse.json(
        { success: false, error: "Dati mancanti: id_terapia." },
        { status: 400 }
      );
    }

    // 3. Recupera la terapia e verifica i permessi sul paziente
    const terapia = await prisma.piano_terapeutico.findUnique({
      where: { id_terapia: id_terapia },
      select: {
        id_terapia: true,
        id_paziente: true,
        id_farmaco_armadietto: true,
        dose_singola: true
      }
    });

    if (!terapia) {
      return NextResponse.json(
        { success: false, error: "Terapia non trovata." },
        { status: 404 }
      );
    }

    const permission = await checkPatientPermission(
      auth.userId,
      terapia.id_paziente,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: "Non hai i permessi per modificare questa terapia." },
        { status: 403 }
      );
    }

    // 4. Registra le assunzioni in modo atomico.
    const assunzioniCreate = await prisma.$transaction(async (tx) => {
      // Serializza le generazioni massive della stessa terapia, così due
      // richieste contemporanee non creano lo stesso slot due volte.
      await tx.$queryRaw`SELECT id_terapia FROM "piano_terapeutico" WHERE id_terapia = ${id_terapia}::uuid FOR UPDATE`;
      const currentTherapy = await tx.piano_terapeutico.findUnique({
        where: { id_terapia },
        select: { id_paziente: true, id_farmaco_armadietto: true, dose_singola: true }
      });
      if (!currentTherapy) throw new Error('THERAPY_NOT_FOUND');
      if (currentTherapy.id_paziente !== terapia.id_paziente) throw new Error('THERAPY_OWNERSHIP_CHANGED');

      if (data_inizio && Array.isArray(orari) && orari.length > 0) {
        const startDate = dateOnlyFromValue(data_inizio);
        if (!startDate) throw new Error('INVALID_START_DATE');
        const endDate = dateOnlyFromValue(data_fine) || addCalendarDays(startDate, 30);
        if (!endDate || endDate < startDate || orari.some((time) => typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
          throw new Error('INVALID_SCHEDULE');
        }

        const firstInstant = getStartOfDayUtc(startDate);
        const lastInstant = getEndOfDayUtc(endDate);
        const existing = await tx.registro_assunzioni.findMany({
          where: {
            id_terapia,
            data_programmata: { gte: firstInstant, lte: lastInstant }
          },
          select: { data_programmata: true }
        });
        const existingInstants = new Set(existing.map((item) => item.data_programmata.getTime()));
        const requestedInstants = new Map();

        for (let dateStr = startDate; dateStr <= endDate; dateStr = addCalendarDays(dateStr, 1)) {
          for (const time of [...new Set(orari)]) {
            const scheduled = zonedDateTimeToUtc(dateStr, time);
            if (scheduled && !existingInstants.has(scheduled.getTime())) {
              requestedInstants.set(scheduled.getTime(), scheduled);
            }
          }
        }

        const dates = [...requestedInstants.values()];
        if (dates.length > 0) {
          await tx.registro_assunzioni.createMany({
            data: dates.map((data_programmata) => ({
              id_terapia,
              data_programmata,
              orario_effettivo: null,
              esito: null
            }))
          });
          return tx.registro_assunzioni.findMany({
            where: { id_terapia, data_programmata: { in: dates } },
            orderBy: { data_programmata: 'asc' }
          });
        }
        return [];
      }

      if (!data_programmata) return [];
      const scheduledAt = new Date(data_programmata);
      if (Number.isNaN(scheduledAt.getTime())) throw new Error('INVALID_SCHEDULED_AT');
      if (esito !== undefined && typeof esito !== 'boolean') throw new Error('INVALID_OUTCOME');

      let effectiveAt = esito === true ? new Date() : null;
      if (orario_effettivo !== undefined && orario_effettivo !== null) {
        effectiveAt = new Date(orario_effettivo);
        if (Number.isNaN(effectiveAt.getTime())) throw new Error('INVALID_EFFECTIVE_AT');
      }

      const existingAtSameSlot = await tx.registro_assunzioni.findFirst({
        where: { id_terapia, data_programmata: scheduledAt },
        include: { terapia: true }
      });
      if (existingAtSameSlot) {
        if (esito !== true || existingAtSameSlot.esito === true) return [existingAtSameSlot];

        const claimed = await tx.registro_assunzioni.updateMany({
          where: { id_evento: existingAtSameSlot.id_evento, esito: existingAtSameSlot.esito },
          data: { esito: true, orario_effettivo: effectiveAt ?? new Date() }
        });
        if (claimed.count !== 1) throw new Error('INTAKE_ALREADY_CHANGED');

        if (currentTherapy.id_farmaco_armadietto) {
          const dose = Number(currentTherapy.dose_singola);
          if (!Number.isFinite(dose) || dose <= 0) throw new Error('INVALID_DOSE');
          const stock = await tx.farmaco_armadietto.updateMany({
            where: {
              id_farmaco_armadietto: currentTherapy.id_farmaco_armadietto,
              id_utente_proprietario: currentTherapy.id_paziente,
              quantita_rimanente: { gte: dose }
            },
            data: { quantita_rimanente: { decrement: dose } }
          });
          if (stock.count !== 1) throw new Error('STOCK_INSUFFICIENT');
        }

        const updatedExisting = await tx.registro_assunzioni.findUnique({
          where: { id_evento: existingAtSameSlot.id_evento },
          include: { terapia: true }
        });
        return [updatedExisting];
      }

      const created = await tx.registro_assunzioni.create({
        data: {
          id_terapia,
          data_programmata: scheduledAt,
          orario_effettivo: effectiveAt,
          esito: esito ?? null
        },
        include: { terapia: true }
      });

      // A quick/manual confirmation and its stock decrement are one transaction.
      // Therapies without a linked medicine remain valid and do not consume stock.
      if (created.esito === true && currentTherapy.id_farmaco_armadietto) {
        const dose = Number(currentTherapy.dose_singola);
        if (!Number.isFinite(dose) || dose <= 0) throw new Error('INVALID_DOSE');
        const stock = await tx.farmaco_armadietto.updateMany({
          where: {
            id_farmaco_armadietto: currentTherapy.id_farmaco_armadietto,
            id_utente_proprietario: currentTherapy.id_paziente,
            quantita_rimanente: { gte: dose }
          },
          data: { quantita_rimanente: { decrement: dose } }
        });
        if (stock.count !== 1) throw new Error('STOCK_INSUFFICIENT');
      }

      return [created];
    });

    return NextResponse.json({
      success: true,
      message: `Create ${assunzioniCreate.length} assunzioni correttamente.`,
      data: assunzioniCreate
    }, { status: 201 });

  } catch (error) {
    console.error("Errore registrazione assunzione:", error);

    if (error.code === 'P2003') {
      return NextResponse.json(
        { success: false, error: "Errore: Terapia non valida." },
        { status: 400 }
      );
    }
    const validationErrors = {
      INVALID_START_DATE: 'Data di inizio non valida.',
      INVALID_SCHEDULE: 'Intervallo o orari non validi.',
      INVALID_SCHEDULED_AT: 'Data programmata non valida.',
      INVALID_EFFECTIVE_AT: 'Orario effettivo non valido.',
      INVALID_OUTCOME: 'Esito dell’assunzione non valido.',
      INVALID_DOSE: 'Dose configurata non valida.',
      STOCK_INSUFFICIENT: 'Quantità insufficiente nell’armadietto.',
      INTAKE_ALREADY_CHANGED: 'L’assunzione è stata modificata da un’altra richiesta.',
      THERAPY_NOT_FOUND: 'Terapia non trovata.',
      THERAPY_OWNERSHIP_CHANGED: 'Il proprietario della terapia è cambiato.'
    };
    if (validationErrors[error.message]) {
      return NextResponse.json(
        { success: false, error: validationErrors[error.message] },
        { status: error.message === 'STOCK_INSUFFICIENT' ? 409 : 400 }
      );
    }

    return NextResponse.json(
      { success: false, error: "Errore interno durante il salvataggio delle assunzioni." },
      { status: 500 }
    );
  }
}


/**
 * GESTIONE GET: Recupera lo storico delle assunzioni
 * Include una logica di "pulizia automatica": verifica le assunzioni scadute da oltre 3 ore,
 * le segna come non assunte (esito: false) e tenta di riprogrammarle in coda.
 */

export async function GET(request) {
  try {
    // 1. Verifica autenticazione
    const auth = await getAuthenticatedUser();

    if (auth.error) {
      return auth.error;
    }

    const { searchParams } = new URL(request.url);

    const id_utente = searchParams.get('id_utente');
    const id_terapia = searchParams.get('id_terapia');
    const id_evento = searchParams.get('id_evento');
    const data_inizio = searchParams.get('data_inizio');
    const data_fine = searchParams.get('data_fine');
    const data_programmata = searchParams.get('data_programmata');

    if (!id_utente) {
      return NextResponse.json(
        { success: false, error: "ID utente obbligatorio" },
        { status: 400 }
      );
    }

    // 2. Verifica permessi sul paziente richiesto
    const permission = await checkPatientPermission(
      auth.userId,
      id_utente,
      false
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: "Non autorizzato ad accedere a queste assunzioni." },
        { status: 403 }
      );
    }

    // 3. Costruisce il filtro per limitare le operazioni
    // esclusivamente alle terapie dell'assistito autorizzato.
    const terapiaFilter = {
      id_paziente: id_utente
    };

    if (id_terapia) {
      terapiaFilter.id_terapia = id_terapia;
    }

    if (id_evento) {
      const evento = await prisma.registro_assunzioni.findFirst({
        where: {
          id_evento,
          terapia: terapiaFilter
        },
        select: { id_evento: true }
      });

      if (!evento) {
        return NextResponse.json(
          { success: false, error: "Assunzione non trovata." },
          { status: 404 }
        );
      }
    }

    // 4. Pulizia automatica delle assunzioni scadute.
    // Mantiene la soglia originale di 3 ore e limita l'elaborazione
    // alle terapie dell'assistito autorizzato.
    // SOLO_LETTURA può consultare, ma non attivare modifiche automatiche.
    if (permission.permission !== 'SOLO_LETTURA') {
      const threeHoursAgo = new Date(
        Date.now() - 3 * 60 * 60 * 1000
      );

      const assunzioniScadute = await prisma.registro_assunzioni.findMany({
        where: {
          esito: null,
          data_programmata: {
            lt: threeHoursAgo
          },
          terapia: terapiaFilter
        },
        include: {
          terapia: true
        }
      });

      for (const assunzione of assunzioniScadute) {
        await prisma.$transaction(async (tx) => {
          // Serialize queue extension per therapy. The conditional event update
          // is the claim: only one concurrent GET can process this missed dose.
          await tx.$queryRaw`SELECT id_terapia FROM "piano_terapeutico" WHERE id_terapia = ${assunzione.id_terapia}::uuid FOR UPDATE`;
          const claimed = await tx.registro_assunzioni.updateMany({
            where: {
              id_evento: assunzione.id_evento,
              esito: null,
              data_programmata: { lt: threeHoursAgo }
            },
            data: { esito: false }
          });
          if (claimed.count !== 1) return;

          const therapyState = await tx.piano_terapeutico.findUnique({
            where: { id_terapia: assunzione.id_terapia },
            select: { terapia_attiva: true, solo_al_bisogno: true, orari: true, data_fine: true }
          });
          if (therapyState?.terapia_attiva && !therapyState.solo_al_bisogno) {
            await riprogrammaInCoda(tx, assunzione.id_terapia, therapyState.orari, dateOnlyFromValue(therapyState.data_fine));
          }
        });
      }
    }

    // 5. Costruzione dei filtri di lettura
    const filtri = {
      terapia: {
        id_paziente: id_utente
      }
    };

    if (id_terapia) {
      filtri.id_terapia = id_terapia;
    }

    if (id_evento) {
      filtri.id_evento = id_evento;
    }

    // 6. Filtro per data specifica
    if (data_programmata) {
      const targetDate = dateOnlyFromValue(data_programmata);
      const inizioGiorno = targetDate ? getStartOfDayUtc(targetDate) : null;
      const fineGiorno = targetDate ? getEndOfDayUtc(targetDate) : null;

      if (!inizioGiorno || !fineGiorno) {
        return NextResponse.json(
          { success: false, error: "Data programmata non valida." },
          { status: 400 }
        );
      }

      filtri.data_programmata = { gte: inizioGiorno, lte: fineGiorno };
    }
    // 7. Filtro per intervallo di date
    else if (data_inizio || data_fine) {
      filtri.data_programmata = {};

      if (data_inizio) {
        const startDate = dateOnlyFromValue(data_inizio);
        const start = startDate ? getStartOfDayUtc(startDate) : null;
        if (!start) return NextResponse.json({ success: false, error: 'Data iniziale non valida.' }, { status: 400 });
        filtri.data_programmata.gte = start;
      }

      if (data_fine) {
        const endDate = dateOnlyFromValue(data_fine);
        const end = endDate ? getEndOfDayUtc(endDate) : null;
        if (!end) return NextResponse.json({ success: false, error: 'Data finale non valida.' }, { status: 400 });
        filtri.data_programmata.lte = end;
      }
    }

    // 8. Recupero assunzioni
    const assunzioni = await prisma.registro_assunzioni.findMany({
      where: filtri,
      orderBy: {
        data_programmata: 'desc'
      },
      include: {
        terapia: {
          include: {
            farmaco: {
              include: {
                farmaco: true
              }
            }
          }
        }
      }
    });

    return NextResponse.json({
      success: true,
      count: assunzioni.length,
      data: assunzioni
    }, { status: 200 });

  } catch (error) {
    console.error("Errore recupero assunzioni:", error);

    return NextResponse.json({
      success: false,
      error: "Errore interno durante il recupero dei dati."
    }, { status: 500 });
  }
}


/**
 * GESTIONE PUT: Aggiorna un'assunzione esistente
 * Gestisce la logica critica delle scorte: quando un'assunzione viene confermata,
 * scala la quantità dal farmaco corretto, cercando alternative se la scatola principale è vuota.
*/

export async function PUT(request) {
  try {
    const auth = await getAuthenticatedUser();
    if (auth.error) return auth.error;

    const body = await request.json();
    const { id_evento, esito, orario_effettivo } = body ?? {};
    if (typeof id_evento !== 'string' || !id_evento) {
      return NextResponse.json({ success: false, error: 'ID evento mancante.' }, { status: 400 });
    }
    if (esito !== undefined && typeof esito !== 'boolean') {
      return NextResponse.json({ success: false, error: 'Esito dell’assunzione non valido.' }, { status: 400 });
    }

    let effectiveAt;
    if (orario_effettivo !== undefined && orario_effettivo !== null) {
      effectiveAt = new Date(orario_effettivo);
      if (Number.isNaN(effectiveAt.getTime())) {
        return NextResponse.json({ success: false, error: 'Orario effettivo non valido.' }, { status: 400 });
      }
    }

    const current = await prisma.registro_assunzioni.findUnique({
      where: { id_evento },
      include: { terapia: { include: { farmaco: true } } }
    });
    if (!current) {
      return NextResponse.json({ success: false, error: 'Assunzione non trovata.' }, { status: 404 });
    }

    const permission = await checkPatientPermission(auth.userId, current.terapia.id_paziente, true);
    if (!permission.authorized) {
      return NextResponse.json({ success: false, error: 'Non hai i permessi per modificare questa assunzione.' }, { status: 403 });
    }

    const result = await prisma.$transaction(async (tx) => {
      let latest = await tx.registro_assunzioni.findUnique({
        where: { id_evento },
        include: { terapia: { include: { farmaco: true } } }
      });
      if (!latest) return { status: 404, body: { success: false, error: 'Assunzione non trovata.' } };

      // Use the therapy row as the common serialization point for confirmation,
      // missed-dose processing, and therapy deletion/archive operations.
      await tx.$queryRaw`SELECT id_terapia FROM "piano_terapeutico" WHERE id_terapia = ${latest.id_terapia}::uuid FOR UPDATE`;
      latest = await tx.registro_assunzioni.findUnique({
        where: { id_evento },
        include: { terapia: { include: { farmaco: true } } }
      });
      if (!latest) return { status: 404, body: { success: false, error: 'Assunzione non trovata.' } };
      if (latest.terapia.id_paziente !== current.terapia.id_paziente) {
        return { status: 409, body: { success: false, error: 'La terapia associata all’evento è cambiata.' } };
      }

      if (esito === true && latest.esito === true) {
        return { status: 200, body: { success: true, alreadyConfirmed: true, message: 'Assunzione già confermata.', data: latest } };
      }
      if (esito === false && latest.esito === true) {
        return { status: 409, body: { success: false, error: 'Non è possibile annullare una conferma senza una rettifica delle scorte.' } };
      }

      const dataToUpdate = {};
      if (esito !== undefined) dataToUpdate.esito = esito;
      if (esito === true && effectiveAt === undefined) dataToUpdate.orario_effettivo = new Date();
      else if (effectiveAt !== undefined) dataToUpdate.orario_effettivo = effectiveAt;
      if (Object.keys(dataToUpdate).length === 0) {
        return { status: 400, body: { success: false, error: 'Nessun dato da aggiornare.' } };
      }

      // Claim the state transition before touching stock. Concurrent confirmations
      // can only win once; a stock failure throws and rolls the claim back.
      const claimed = await tx.registro_assunzioni.updateMany({
        where: { id_evento, esito: latest.esito },
        data: dataToUpdate
      });
      if (claimed.count !== 1) {
        const afterRace = await tx.registro_assunzioni.findUnique({ where: { id_evento } });
        if (afterRace?.esito === true && esito === true) {
          return { status: 200, body: { success: true, alreadyConfirmed: true, message: 'Assunzione già confermata.', data: afterRace } };
        }
        return { status: 409, body: { success: false, error: 'L’assunzione è stata modificata da un’altra richiesta.' } };
      }

      if (esito === true && latest.esito !== true && latest.terapia.farmaco) {
        const medicine = latest.terapia.farmaco;
        const dose = Number(latest.terapia.dose_singola);
        if (!Number.isFinite(dose) || dose <= 0) throw new Error('INVALID_DOSE');

        let decremented = await tx.farmaco_armadietto.updateMany({
          where: {
            id_farmaco_armadietto: medicine.id_farmaco_armadietto,
            id_utente_proprietario: latest.terapia.id_paziente,
            quantita_rimanente: { gte: dose }
          },
          data: { quantita_rimanente: { decrement: dose } }
        });

        if (decremented.count !== 1) {
          const alternatives = await tx.farmaco_armadietto.findMany({
            where: {
              id_utente_proprietario: latest.terapia.id_paziente,
              codice_aic: medicine.codice_aic,
              quantita_rimanente: { gte: dose },
              id_farmaco_armadietto: { not: medicine.id_farmaco_armadietto }
            },
            orderBy: [{ data_scadenza: 'asc' }, { id_farmaco_armadietto: 'asc' }],
            select: { id_farmaco_armadietto: true }
          });

          for (const alternative of alternatives) {
            decremented = await tx.farmaco_armadietto.updateMany({
              where: {
                id_farmaco_armadietto: alternative.id_farmaco_armadietto,
                id_utente_proprietario: latest.terapia.id_paziente,
                quantita_rimanente: { gte: dose }
              },
              data: { quantita_rimanente: { decrement: dose } }
            });
            if (decremented.count === 1) break;
          }
        }

        if (decremented.count !== 1) throw new Error('STOCK_INSUFFICIENT');
      }

      const updated = await tx.registro_assunzioni.findUnique({ where: { id_evento } });
      return { status: 200, body: { success: true, message: 'Assunzione aggiornata correttamente.', data: updated } };
    });

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error('Errore aggiornamento assunzione:', error);
    const knownErrors = {
      INVALID_DOSE: { status: 422, message: 'Dose configurata non valida.' },
      STOCK_INSUFFICIENT: { status: 409, message: 'Quantità insufficiente nell’armadietto (tutte le confezioni).' }
    };
    if (knownErrors[error.message]) {
      return NextResponse.json({ success: false, error: knownErrors[error.message].message }, { status: knownErrors[error.message].status });
    }
    if (error.code === 'P2025') {
      return NextResponse.json({ success: false, error: 'Assunzione non trovata.' }, { status: 404 });
    }
    return NextResponse.json({ success: false, error: 'Errore interno durante l’aggiornamento dell’assunzione.' }, { status: 500 });
  }
}


/**
 * Funzione helper per riprogrammare un'assunzione in coda al piano terapeutico
 * Cerca l'ultimo slot occupato e ne crea uno nuovo successivo basandosi sugli orari della terapia.
 */
async function riprogrammaInCoda(tx, id_terapia, orari, therapyEndDate = null) {
  // 1. Troviamo l'ultima assunzione pianificata per questa terapia
  const lastAssunzione = await tx.registro_assunzioni.findFirst({
    where: { id_terapia: id_terapia },
    orderBy: { data_programmata: 'desc' }
  });

  // Procediamo solo se abbiamo una schedulazione valida e degli orari definiti
  if (lastAssunzione && Array.isArray(orari) && orari.length > 0) {
    // Ordiniamo gli orari per sicurezza (es. ["08:00", "20:00"])
    const sortedOrari = [...new Set(orari)].sort();

    const lastDate = new Date(lastAssunzione.data_programmata);
    const lastDateString = getDateStringInTimeZone(lastDate);
    const lastTime = getTimeStringInTimeZone(lastDate);
    const [lastH, lastM] = lastTime.split(':').map(Number);
    const lastTimeMins = lastH * 60 + lastM;

    let nextTimeStr = null;
    let addDay = false;

    // Cerchiamo il prossimo orario disponibile nello stesso giorno dell'ultima assunzione
    for (const o of sortedOrari) {
      const [h, m] = o.split(':').map(Number);
      const timeMins = h * 60 + m;
      if (timeMins > lastTimeMins) {
        nextTimeStr = o;
        break;
      }
    }

    // Se non troviamo un orario successivo nello stesso giorno, prendiamo il primo del giorno dopo
    if (!nextTimeStr) {
      nextTimeStr = sortedOrari[0];
      addDay = true;
    }

    // Calcoliamo il prossimo slot nel calendario locale Europe/Rome.
    const nextDateString = addDay ? addCalendarDays(lastDateString, 1) : lastDateString;
    if (therapyEndDate && nextDateString > therapyEndDate) return;
    const newDataProgrammata = zonedDateTimeToUtc(nextDateString, nextTimeStr);
    if (!newDataProgrammata) return;

    // Creiamo la nuova assunzione in coda
    await tx.registro_assunzioni.create({
      data: {
        id_terapia: id_terapia,
        data_programmata: newDataProgrammata,
        esito: null, // Pending
        orario_effettivo: null
      }
    });
  }
}

/**
 * GESTIONE DELETE: Rimuove un'assunzione
 * - Se invocata con id_terapia: Archivia le assunzioni passate nello storico e pulisce quelle future.
 * - Se invocata con id_evento: Elimina la singola assunzione.
 */

export async function DELETE(request) {
  try {
    // 1. Verifica autenticazione
    const auth = await getAuthenticatedUser();

    if (auth.error) {
      return auth.error;
    }

    const { searchParams } = new URL(request.url);
    const id_evento = searchParams.get('id_evento');
    const id_terapia = searchParams.get('id_terapia');

    // CASO 1: Archiviazione massiva per terapia
    if (id_terapia) {
      // 2. Verifica che la terapia esista
      const terapia = await prisma.piano_terapeutico.findUnique({
        where: { id_terapia: id_terapia },
        select: { id_paziente: true }
      });

      if (!terapia) {
        return NextResponse.json(
          { success: false, error: "Terapia non trovata." },
          { status: 404 }
        );
      }

      // 3. Verifica permessi di modifica
      const permission = await checkPatientPermission(
        auth.userId,
        terapia.id_paziente,
        true
      );

      if (!permission.authorized) {
        return NextResponse.json(
          { success: false, error: "Non hai i permessi per modificare questa terapia." },
          { status: 403 }
        );
      }

      // 4. Trova le assunzioni completate
      const archivedCount = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id_terapia FROM "piano_terapeutico" WHERE id_terapia = ${id_terapia}::uuid FOR UPDATE`;
        const assunzioniDaArchiviare = await tx.registro_assunzioni.findMany({
          where: { id_terapia, esito: { not: null } },
          include: {
            terapia: {
              include: {
                farmaco: { include: { farmaco: true } }
              }
            }
          }
        });

        if (assunzioniDaArchiviare.length > 0) {
          await tx.registro_assunzioni_passate.createMany({
            data: assunzioniDaArchiviare.map((a) => ({
              id_terapia: a.id_terapia,
              id_evento_originale: a.id_evento,
              id_paziente: a.terapia.id_paziente,
              nome_terapia: a.terapia.nome_utilita,
              dose_singola: a.terapia.dose_singola,
              nome_farmaco: a.terapia.farmaco?.farmaco?.denominazione ?? null,
              codice_aic: a.terapia.farmaco?.codice_aic ?? null,
              data_programmata: a.data_programmata,
              orario_effettivo: a.orario_effettivo,
              esito: a.esito
            }))
          });
        }

        await tx.registro_assunzioni.deleteMany({ where: { id_terapia } });
        return assunzioniDaArchiviare.length;
      });

      return NextResponse.json({
        success: true,
        message: `Archiviate ${archivedCount} assunzioni.`,
        count: archivedCount
      }, { status: 200 });
    }

    // CASO 2: Eliminazione singola per ID evento
    if (!id_evento) {
      return NextResponse.json(
        { success: false, error: "ID evento o ID terapia mancante." },
        { status: 400 }
      );
    }

    // 5. Recupera l'assunzione e la terapia collegata
    const assunzione = await prisma.registro_assunzioni.findUnique({
      where: { id_evento: id_evento },
      include: {
        terapia: {
          include: {
            farmaco: { include: { farmaco: true } }
          }
        }
      }
    });

    if (!assunzione) {
      return NextResponse.json(
        { success: false, error: "Assunzione non trovata." },
        { status: 404 }
      );
    }

    // 6. Verifica permessi di modifica
    const permission = await checkPatientPermission(
      auth.userId,
      assunzione.terapia.id_paziente,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: "Non hai i permessi per eliminare questa assunzione." },
        { status: 403 }
      );
    }

    const archived = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id_terapia FROM "piano_terapeutico" WHERE id_terapia = ${assunzione.id_terapia}::uuid FOR UPDATE`;
      const currentEvent = await tx.registro_assunzioni.findUnique({
        where: { id_evento },
        include: { terapia: { include: { farmaco: { include: { farmaco: true } } } } }
      });
      if (!currentEvent) throw new Error('INTAKE_NOT_FOUND');

      if (currentEvent.esito !== null) {
        await tx.registro_assunzioni_passate.create({
          data: {
            id_terapia: currentEvent.id_terapia,
            id_evento_originale: currentEvent.id_evento,
            id_paziente: currentEvent.terapia.id_paziente,
            nome_terapia: currentEvent.terapia.nome_utilita,
            dose_singola: currentEvent.terapia.dose_singola,
            nome_farmaco: currentEvent.terapia.farmaco?.farmaco?.denominazione ?? null,
            codice_aic: currentEvent.terapia.farmaco?.codice_aic ?? null,
            data_programmata: currentEvent.data_programmata,
            orario_effettivo: currentEvent.orario_effettivo,
            esito: currentEvent.esito
          }
        });
      }
      await tx.registro_assunzioni.delete({ where: { id_evento } });
      return currentEvent.esito !== null;
    });

    return NextResponse.json({
      success: true,
      archived,
      message: archived
        ? 'Assunzione spostata nello storico.'
        : 'Assunzione programmata eliminata.'
    }, { status: 200 });

  } catch (error) {
    console.error("Errore eliminazione/archiviazione assunzione:", error);

    if (error.code === 'P2025' || error.message === 'INTAKE_NOT_FOUND') {
      return NextResponse.json(
        { success: false, error: "Assunzione non trovata." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: false,
      error: "Errore interno durante l'eliminazione o l'archiviazione."
    }, { status: 500 });
  }
}