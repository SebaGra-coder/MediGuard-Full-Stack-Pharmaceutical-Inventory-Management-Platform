import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import jwt from 'jsonwebtoken';
import { prisma } from '@/lib/prisma';
import { addCalendarDays, dateOnlyFromValue, getDateStringInTimeZone, getStartOfDayUtc, zonedDateTimeToUtc } from '@/lib/date-time.mjs';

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
    if (!secret) throw new Error('JWT_SECRET non configurato');

    const decoded = jwt.verify(token.value, secret);

    if (!decoded.id) throw new Error('Token senza ID utente');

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

async function checkPatientPermission(userId, patientId, requireWrite = false) {
  if (userId === patientId) {
    return { authorized: true, permission: 'OWNER' };
  }

  const relazione = await prisma.relazione.findFirst({
    where: {
      id_caregiver: userId,
      id_assistito: patientId
    },
    select: {
      permessi_piano: true
    }
  });

  if (!relazione || relazione.permessi_piano === 'NIENTE') {
    return { authorized: false };
  }

  if (requireWrite && relazione.permessi_piano !== 'ADMIN') {
    return { authorized: false };
  }

  return {
    authorized: true,
    permission: relazione.permessi_piano
  };
}

/**
 * GESTIONE POST: Crea un nuovo piano terapeutico
 * @param {Request} request - Contiene il corpo della terapia (id_paziente, id_farmaco_armadietto, ecc.)
 */

export async function POST(request) {
  try {
    // 1. Verifica autenticazione
    const auth = await getAuthenticatedUser();

    if (auth.error) {
      return auth.error;
    }

    // 2. Legge il corpo della richiesta
    const body = await request.json();

    const {
      id_paziente,
      id_farmaco_armadietto,
      nome_utilita,
      dose_singola,
      solo_al_bisogno,
      terapia_attiva,
      data_inizio,
      data_fine,
      note,
      orari
    } = body;

    // 3. Validazione dei campi obbligatori
    if (!id_paziente) {
      return NextResponse.json(
        { success: false, error: "Mancanza dell'ID del paziente." },
        { status: 400 }
      );
    }

    if (typeof nome_utilita !== 'string' || !nome_utilita.trim()) {
      return NextResponse.json(
        { success: false, error: "Nome della terapia obbligatorio." },
        { status: 400 }
      );
    }

    const dose = Number(dose_singola);
    if (!Number.isFinite(dose) || dose <= 0) {
      return NextResponse.json(
        { success: false, error: "La dose singola deve essere un numero maggiore di zero." },
        { status: 400 }
      );
    }

    const isAsNeeded = Boolean(solo_al_bisogno);
    const schedule = Array.isArray(orari) ? [...new Set(orari)] : [];
    if (!isAsNeeded && (
      schedule.length === 0 ||
      schedule.some((time) => typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    )) {
      return NextResponse.json(
        { success: false, error: "Inserisci almeno un orario valido oppure seleziona 'al bisogno'." },
        { status: 400 }
      );
    }

    const startDate = data_inizio ? new Date(data_inizio) : null;
    const endDate = data_fine ? new Date(data_fine) : null;
    if ((startDate && Number.isNaN(startDate.getTime())) ||
        (endDate && Number.isNaN(endDate.getTime())) ||
        (startDate && endDate && endDate < startDate)) {
      return NextResponse.json(
        { success: false, error: "Intervallo di date della terapia non valido." },
        { status: 400 }
      );
    }

    // 4. Verifica i permessi sul paziente
    const permission = await checkPatientPermission(
      auth.userId,
      id_paziente,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: "Non hai i permessi per creare terapie per questo paziente." },
        { status: 403 }
      );
    }

    // 5. If a cabinet medicine is selected, it must belong to this patient.
    const medicineId = id_farmaco_armadietto || null;
    if (medicineId) {
      const medicine = await prisma.farmaco_armadietto.findUnique({
        where: { id_farmaco_armadietto: medicineId },
        select: { id_utente_proprietario: true }
      });

      if (!medicine) {
        return NextResponse.json(
          { success: false, error: "Farmaco nell'armadietto non trovato." },
          { status: 404 }
        );
      }
      if (medicine.id_utente_proprietario !== id_paziente) {
        return NextResponse.json(
          { success: false, error: "Il farmaco selezionato non appartiene all'armadietto del paziente." },
          { status: 403 }
        );
      }
    }

    // 6. Create the therapy and its schedule atomically.
    const nuovoPiano = await prisma.$transaction(async (tx) => {
      const therapy = await tx.piano_terapeutico.create({
        data: {
          id_paziente,
          id_farmaco_armadietto: medicineId,
          nome_utilita: nome_utilita.trim(),
          dose_singola: dose,
          solo_al_bisogno: isAsNeeded,
          terapia_attiva: terapia_attiva !== undefined ? Boolean(terapia_attiva) : true,
          data_inizio: startDate,
          data_fine: endDate,
          note: note || null,
          orari: isAsNeeded ? [] : schedule
        }
      });

      if (!isAsNeeded && therapy.terapia_attiva) {
        const todayDate = getDateStringInTimeZone();
        const startOfToday = getStartOfDayUtc(todayDate);
        const therapyStartDate = dateOnlyFromValue(therapy.data_inizio);
        const therapyEndDate = dateOnlyFromValue(therapy.data_fine);
        const generationStart = therapyStartDate && therapyStartDate > todayDate
          ? therapyStartDate
          : todayDate;
        const generationEnd = therapyEndDate || addCalendarDays(generationStart, 30);

        const intakesToCreate = [];
        for (let dateStr = generationStart; dateStr <= generationEnd; dateStr = addCalendarDays(dateStr, 1)) {
          for (const time of schedule) {
            const scheduledTime = zonedDateTimeToUtc(dateStr, time);
            if (scheduledTime && scheduledTime >= startOfToday) {
              intakesToCreate.push({
                id_terapia: therapy.id_terapia,
                data_programmata: scheduledTime,
                esito: null,
                orario_effettivo: null
              });
            }
          }
        }

        if (intakesToCreate.length > 0) {
          await tx.registro_assunzioni.createMany({ data: intakesToCreate });
        }
      }

      return therapy;
    });

    // 8. Risposta
    return NextResponse.json({
      success: true,
      message: "Piano terapeutico creato correttamente",
      data: nuovoPiano
    }, { status: 201 });

  } catch (error) {
    console.error("Errore creazione piano terapeutico:", error);

    if (error.code === 'P2003') {
      return NextResponse.json(
        { success: false, error: "Errore: Paziente o Farmaco Armadietto non validi." },
        { status: 400 }
      );
    }

    return NextResponse.json(
      { success: false, error: "Errore interno durante il salvataggio del piano." },
      { status: 500 }
    );
  }
}


/**
 * GESTIONE GET: Recupera tutti i piani terapeutici di un paziente
 * @param {Request} request - URL con parametro ?id_paziente=...
 *
export async function GET(request) {
  // Estrae i parametri dalla query string dell'URL
  const { searchParams } = new URL(request.url);
  const idPaziente = searchParams.get('id_paziente');

  // Verifica che sia stato fornito l'ID del paziente
  if (!idPaziente) {
    return NextResponse.json({ error: 'ID paziente mancante' }, { status: 400 });
  }

  try {
    // Cerca i piani terapeutici associati a quel paziente
    const piani = await prisma.piano_terapeutico.findMany({
      where: {
        id_paziente: idPaziente,
      },
      include: {
        // Include i dettagli del farmaco presente nell'armadietto [cite: 12]
        farmaco: {
          include: {
            // Include anche le info generali del farmaco (nome, principio attivo, ecc.) [cite: 7]
            farmaco: true 
          }
        },
        // Include anche le assunzioni programmate registrate 
        assunzioni: true 
      },
    });

    // Risponde con la lista dei piani (Status 200 OK)
    return NextResponse.json({ success: true, data: piani }, { status: 200 });
  } catch (error) {
    console.error("Errore recupero piani terapeutici:", error);
    return NextResponse.json({ error: 'Errore interno del server' }, { status: 500 });
  }
}
*/
// Esporta la funzione GET per gestire le richieste di lettura in modo dinamico

export async function GET(request) {
  try {
    // 1. Verifica autenticazione
    const auth = await getAuthenticatedUser();

    if (auth.error) {
      return auth.error;
    }

    // 2. Estrae i parametri dalla query string
    const { searchParams } = new URL(request.url);

    const id_terapia = searchParams.get('id_terapia');
    const id_paziente = searchParams.get('id_paziente');
    const id_farmaco_armadietto = searchParams.get('id_farmaco_armadietto');
    const nome_utilita = searchParams.get('nome_utilita');
    const solo_al_bisogno = searchParams.get('solo_al_bisogno');
    const terapia_attiva = searchParams.get('terapia_attiva');
    const data_inizio = searchParams.get('data_inizio');
    const data_fine = searchParams.get('data_fine');
    const note = searchParams.get('note');

    // 3. Il paziente deve essere sempre specificato
    if (!id_paziente) {
      return NextResponse.json(
        { success: false, error: "ID paziente mancante." },
        { status: 400 }
      );
    }

    // 4. Verifica i permessi di lettura sul paziente
    const permission = await checkPatientPermission(
      auth.userId,
      id_paziente,
      false
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: "Non hai i permessi per visualizzare le terapie di questo paziente." },
        { status: 403 }
      );
    }

    // 5. Costruisce i filtri Prisma
    // Il filtro del paziente è obbligatorio per impedire accessi globali
    const filtri = {
      id_paziente: id_paziente
    };

    if (id_terapia) {
      filtri.id_terapia = id_terapia;
    }

    if (id_farmaco_armadietto) {
      filtri.id_farmaco_armadietto = id_farmaco_armadietto;
    }

    if (nome_utilita) {
      filtri.nome_utilita = {
        contains: nome_utilita,
        mode: 'insensitive'
      };
    }

    if (solo_al_bisogno !== null) {
      filtri.solo_al_bisogno = solo_al_bisogno === 'true';
    }

    if (terapia_attiva !== null) {
      filtri.terapia_attiva = terapia_attiva === 'true';
    }

    if (data_inizio) {
      filtri.data_inizio = {
        gte: new Date(data_inizio)
      };
    }

    if (data_fine) {
      filtri.data_fine = {
        lte: new Date(data_fine)
      };
    }

    if (note) {
      filtri.note = {
        contains: note,
        mode: 'insensitive'
      };
    }

    // 6. Recupera i piani terapeutici autorizzati
    const pianiTerapeutici = await prisma.piano_terapeutico.findMany({
      where: filtri,
      include: {
        farmaco: {
          include: {
            farmaco: true
          }
        },
        assunzioni: true
      }
    });

    // 7. Restituisce i risultati
    return NextResponse.json({
      success: true,
      count: pianiTerapeutici.length,
      data: pianiTerapeutici
    }, { status: 200 });

  } catch (error) {
    console.error("Errore durante la ricerca dinamica dei piani:", error);

    return NextResponse.json({
      success: false,
      error: "Errore interno durante il recupero dei dati."
    }, { status: 500 });
  }
}


/**
 * GESTIONE PUT: Aggiorna un piano terapeutico esistente
 * @param {Request} request
 */

export async function PUT(request) {
  try {
    // 1. Verifica autenticazione
    const auth = await getAuthenticatedUser();

    if (auth.error) {
      return auth.error;
    }

    const body = await request.json();

    const {
      id_terapia,
      id_farmaco_armadietto,
      nome_utilita,
      dose_singola,
      solo_al_bisogno,
      terapia_attiva,
      data_inizio,
      data_fine,
      note,
      orari
    } = body;

    if (!id_terapia) {
      return NextResponse.json(
        { success: false, error: "ID terapia mancante" },
        { status: 400 }
      );
    }

    // 2. Recupera la terapia esistente
    const currentTherapy = await prisma.piano_terapeutico.findUnique({
      where: { id_terapia },
      select: {
        id_paziente: true,
        orari: true,
        solo_al_bisogno: true,
        terapia_attiva: true,
        data_inizio: true,
        data_fine: true
      }
    });

    if (!currentTherapy) {
      return NextResponse.json(
        { success: false, error: "Terapia non trovata" },
        { status: 404 }
      );
    }

    // 3. Verifica i permessi di modifica
    const permission = await checkPatientPermission(
      auth.userId,
      currentTherapy.id_paziente,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: "Non hai i permessi per modificare questa terapia." },
        { status: 403 }
      );
    }

    // 4. Se viene cambiato il farmaco, verifica che appartenga al paziente
    if (id_farmaco_armadietto) {
      const farmaco = await prisma.farmaco_armadietto.findUnique({
        where: { id_farmaco_armadietto },
        select: { id_utente_proprietario: true }
      });

      if (!farmaco) {
        return NextResponse.json(
          { success: false, error: "Farmaco nell'armadietto non trovato." },
          { status: 404 }
        );
      }
      if (farmaco.id_utente_proprietario !== currentTherapy.id_paziente) {
        return NextResponse.json(
          { success: false, error: "Il farmaco selezionato non appartiene all'armadietto del paziente." },
          { status: 403 }
        );
      }
    }

    // 5. Costruisce i dati da aggiornare
    const dataToUpdate = {};

    if (id_farmaco_armadietto !== undefined) {
      dataToUpdate.id_farmaco_armadietto = id_farmaco_armadietto || null;
    }

    if (nome_utilita !== undefined) {
      dataToUpdate.nome_utilita = nome_utilita;
    }

    if (dose_singola !== undefined) {
      const dose = Number(dose_singola);
      if (!Number.isFinite(dose) || dose <= 0) {
        return NextResponse.json(
          { success: false, error: "La dose singola deve essere un numero maggiore di zero." },
          { status: 400 }
        );
      }
      dataToUpdate.dose_singola = dose;
    }

    if (solo_al_bisogno !== undefined) {
      dataToUpdate.solo_al_bisogno = Boolean(solo_al_bisogno);
    }

    if (terapia_attiva !== undefined) {
      dataToUpdate.terapia_attiva = Boolean(terapia_attiva);
    }

    // Gestione date
    const parsedStart = data_inizio !== undefined
      ? (data_inizio ? new Date(data_inizio) : null)
      : null;
    const parsedEnd = data_fine !== undefined
      ? (data_fine ? new Date(data_fine) : null)
      : null;

    const effectiveStart = data_inizio !== undefined ? parsedStart : currentTherapy.data_inizio;
    const effectiveEnd = data_fine !== undefined ? parsedEnd : currentTherapy.data_fine;
    if ((parsedStart && Number.isNaN(parsedStart.getTime())) ||
        (parsedEnd && Number.isNaN(parsedEnd.getTime())) ||
        (effectiveStart && effectiveEnd && effectiveEnd < effectiveStart)) {
      return NextResponse.json(
        { success: false, error: "Intervallo di date della terapia non valido." },
        { status: 400 }
      );
    }

    if (data_inizio !== undefined) dataToUpdate.data_inizio = parsedStart;
    if (data_fine !== undefined) dataToUpdate.data_fine = parsedEnd;

    if (nome_utilita !== undefined) {
      if (typeof nome_utilita !== 'string' || !nome_utilita.trim()) {
        return NextResponse.json(
          { success: false, error: "Nome della terapia obbligatorio." },
          { status: 400 }
        );
      }
      dataToUpdate.nome_utilita = nome_utilita.trim();
    }

    if (note !== undefined) {
      dataToUpdate.note = note;
    }

    if (orari !== undefined) {
      if (!Array.isArray(orari) || orari.some((time) =>
        typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)
      )) {
        return NextResponse.json(
          { success: false, error: "Gli orari della terapia non sono validi." },
          { status: 400 }
        );
      }
      dataToUpdate.orari = [...new Set(orari)];
    }

    const effectiveAsNeeded = solo_al_bisogno !== undefined
      ? Boolean(solo_al_bisogno)
      : currentTherapy.solo_al_bisogno;
    const effectiveActive = terapia_attiva !== undefined
      ? Boolean(terapia_attiva)
      : currentTherapy.terapia_attiva;
    const effectiveTimes = orari !== undefined
      ? dataToUpdate.orari
      : (Array.isArray(currentTherapy.orari) ? [...new Set(currentTherapy.orari)] : []);

    if (effectiveActive && !effectiveAsNeeded && effectiveTimes.length === 0) {
      return NextResponse.json(
        { success: false, error: "Una terapia programmata deve avere almeno un orario." },
        { status: 400 }
      );
    }
    if (effectiveAsNeeded) dataToUpdate.orari = [];
    else if (orari === undefined && Array.isArray(currentTherapy.orari)) {
      const normalizedExistingTimes = [...new Set(currentTherapy.orari)];
      if (normalizedExistingTimes.length !== currentTherapy.orari.length) {
        dataToUpdate.orari = normalizedExistingTimes;
      }
    }

    // 6. Update the therapy and reconcile its pending schedule atomically.
    const updatedTerapia = await prisma.$transaction(async (tx) => {
      const updated = await tx.piano_terapeutico.update({
        where: { id_terapia },
        data: dataToUpdate
      });

      const todayDate = getDateStringInTimeZone();
      const startOfToday = getStartOfDayUtc(todayDate);

      const finalOrari = Array.isArray(updated.orari) ? [...new Set(updated.orari)] : [];
      const canSchedule = updated.terapia_attiva &&
        !updated.solo_al_bisogno &&
        finalOrari.length > 0;

      if (!canSchedule) {
        await tx.registro_assunzioni.deleteMany({
          where: {
            id_terapia,
            data_programmata: { gte: startOfToday },
            esito: null
          }
        });
        return updated;
      }

      const existingPending = await tx.registro_assunzioni.findMany({
        where: {
          id_terapia,
          data_programmata: { gte: startOfToday },
          esito: null
        },
        orderBy: { data_programmata: 'asc' }
      });

      const therapyStartDate = dateOnlyFromValue(updated.data_inizio);
      const therapyEndDate = dateOnlyFromValue(updated.data_fine);
      const generationStart = therapyStartDate && therapyStartDate > todayDate
        ? therapyStartDate
        : todayDate;
      const generationEnd = therapyEndDate || addCalendarDays(generationStart, 30);

      const desiredIntakes = [];
      for (let dateStr = generationStart; dateStr <= generationEnd; dateStr = addCalendarDays(dateStr, 1)) {
        for (const time of finalOrari) {
          const scheduledTime = zonedDateTimeToUtc(dateStr, time);
          if (scheduledTime) desiredIntakes.push(scheduledTime);
        }
      }

      const maxIndex = Math.max(existingPending.length, desiredIntakes.length);
      for (let i = 0; i < maxIndex; i++) {
        if (i < existingPending.length && i < desiredIntakes.length) {
          await tx.registro_assunzioni.update({
            where: { id_evento: existingPending[i].id_evento },
            data: { data_programmata: desiredIntakes[i] }
          });
        } else if (i < desiredIntakes.length) {
          await tx.registro_assunzioni.create({
            data: {
              id_terapia,
              data_programmata: desiredIntakes[i],
              esito: null,
              orario_effettivo: null
            }
          });
        } else {
          await tx.registro_assunzioni.delete({
            where: { id_evento: existingPending[i].id_evento }
          });
        }
      }

      return updated;
    });

    return NextResponse.json({
      success: true,
      message: "Terapia aggiornata con successo (e piano ricalcolato)",
      data: updatedTerapia
    }, { status: 200 });

  } catch (error) {
    console.error("Errore aggiornamento terapia:", error);

    return NextResponse.json(
      {
        success: false,
        error: "Errore durante l'aggiornamento"
      },
      { status: 500 }
    );
  }
}


/**
 * GESTIONE DELETE: Rimuove un piano terapeutico
 * @param {Request} request - URL con parametro ?id_terapia=...
 */

export async function DELETE(request) {
  try {
    // 1. Verifica autenticazione
    const auth = await getAuthenticatedUser();

    if (auth.error) {
      return auth.error;
    }

    // 2. Estrae l'ID della terapia
    const { searchParams } = new URL(request.url);
    const idTerapia = searchParams.get('id_terapia');

    if (!idTerapia) {
      return NextResponse.json(
        { success: false, error: "ID terapia mancante." },
        { status: 400 }
      );
    }

    // 3. Recupera la terapia e il paziente proprietario
    const terapia = await prisma.piano_terapeutico.findUnique({
      where: { id_terapia: idTerapia },
      include: {
        farmaco: {
          include: { farmaco: true }
        }
      }
    });

    if (!terapia) {
      return NextResponse.json(
        { success: false, error: "Terapia non trovata." },
        { status: 404 }
      );
    }

    // 4. Verifica i permessi di modifica
    const permission = await checkPatientPermission(
      auth.userId,
      terapia.id_paziente,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: "Non hai i permessi per eliminare questa terapia." },
        { status: 403 }
      );
    }

    // 5. Archive completed/missed events and delete pending rows atomically.
    // This also makes the DELETE endpoint safe when called without the UI's
    // preceding /api/assunzione request.
    const archivedCount = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id_terapia FROM "piano_terapeutico" WHERE id_terapia = ${idTerapia}::uuid FOR UPDATE`;
      const therapyToDelete = await tx.piano_terapeutico.findUnique({
        where: { id_terapia: idTerapia },
        include: { farmaco: { include: { farmaco: true } } }
      });
      if (!therapyToDelete) throw new Error('THERAPY_NOT_FOUND');
      const completedEvents = await tx.registro_assunzioni.findMany({
        where: {
          id_terapia: idTerapia,
          esito: { not: null }
        }
      });

      if (completedEvents.length > 0) {
        await tx.registro_assunzioni_passate.createMany({
          data: completedEvents.map((event) => ({
            id_terapia: idTerapia,
            id_evento_originale: event.id_evento,
            id_paziente: therapyToDelete.id_paziente,
            nome_terapia: therapyToDelete.nome_utilita,
            dose_singola: therapyToDelete.dose_singola,
            nome_farmaco: therapyToDelete.farmaco?.farmaco?.denominazione ?? null,
            codice_aic: therapyToDelete.farmaco?.codice_aic ?? null,
            data_programmata: event.data_programmata,
            orario_effettivo: event.orario_effettivo,
            esito: event.esito
          }))
        });
      }

      await tx.registro_assunzioni.deleteMany({
        where: { id_terapia: idTerapia }
      });

      await tx.piano_terapeutico.delete({
        where: { id_terapia: idTerapia }
      });

      return completedEvents.length;
    });

    // 6. Conferma l'eliminazione
    return NextResponse.json({
      success: true,
      message: `Piano terapeutico eliminato. Archiviate ${archivedCount} assunzioni completate o mancate.`
    }, { status: 200 });

  } catch (error) {
    console.error("Errore eliminazione piano:", error);

    if (error.code === 'P2025' || error.message === 'THERAPY_NOT_FOUND') {
      return NextResponse.json(
        { success: false, error: "Terapia non trovata." },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        success: false,
        error: "Impossibile eliminare il piano terapeutico."
      },
      { status: 500 }
    );
  }
}
