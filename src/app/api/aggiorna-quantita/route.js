import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import jwt from 'jsonwebtoken';
import { prisma } from '@/lib/prisma';
import { getDateStringInTimeZone, getStartOfDayUtc } from '@/lib/date-time.mjs';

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

async function checkCabinetPermission(userId, patientId, requireWrite = false) {
  if (userId === patientId) {
    return { authorized: true, permission: 'OWNER' };
  }

  const relazione = await prisma.relazione.findFirst({
    where: {
      id_caregiver: userId,
      id_assistito: patientId
    },
    select: {
      permessi_armadietto: true
    }
  });

  if (!relazione || relazione.permessi_armadietto === 'NIENTE') {
    return { authorized: false };
  }

  if (requireWrite && relazione.permessi_armadietto !== 'ADMIN') {
    return { authorized: false };
  }

  return {
    authorized: true,
    permission: relazione.permessi_armadietto
  };
}

/**
 * PUT → Aggiorna quantità, data di scadenza e registra note
 * IMPLEMENTAZIONE ROBUSTA PER DEBUGGING APPROFONDITO
 */
export async function PUT(request) {
  try {
    let body;

    const auth = await getAuthenticatedUser();
    if (auth.error) return auth.error;
    // 1. Controllo Parsing JSON
    try {
      body = await request.json();
    } catch (e) {
      console.error("Errore Parsing JSON:", e);
      return NextResponse.json(
        { success: false, error: "JSON non valido o malformato", details: e.message },
        { status: 400 }
      );
    }

    const {
      id_farmaco_armadietto,
      quantita_rimanente,
      data_scadenza,
    } = body;

    // 2. Controllo ID mancante
    if (!id_farmaco_armadietto) {
      return NextResponse.json(
        { success: false, error: "ID farmaco armadietto mancante nel body" },
        { status: 400 }
      );
    }

    // 3. Controllo Payload Vuoto (Nessun dato da aggiornare)
    if (quantita_rimanente === undefined && data_scadenza === undefined) {
      return NextResponse.json(
        { success: false, error: "Nessun campo da aggiornare fornito (quantita_rimanente o data_scadenza mancanti)" },
        { status: 400 }
      );
    }

    // 4. Recupero record e check esistenza (404)
    const record = await prisma.farmaco_armadietto.findUnique({
      where: { id_farmaco_armadietto: id_farmaco_armadietto },
      select: {
        id_utente_proprietario: true,
        id_farmaco_armadietto: true,
        quantita_rimanente: true,
        data_scadenza: true
      }
    });

    if (!record) {
      return NextResponse.json(
        { success: false, error: `Farmaco con ID ${id_farmaco_armadietto} non trovato nell'armadietto` },
        { status: 404 }
      );
    }

    const permission = await checkCabinetPermission(
      auth.userId,
      record.id_utente_proprietario,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: 'Non autorizzato ad aggiornare questo farmaco.' },
        { status: 403 }
      );
    }

    const dataToUpdate = {};

    // 5. Validazione Approfondita Quantità
    if (quantita_rimanente !== undefined) {
      const qty = typeof quantita_rimanente === 'number'
        ? quantita_rimanente
        : (typeof quantita_rimanente === 'string' && quantita_rimanente.trim()
          ? Number(quantita_rimanente.trim())
          : Number.NaN);

      if (!Number.isFinite(qty)) {
        return NextResponse.json(
          { success: false, error: "Il valore di 'quantita_rimanente' non è un numero valido" },
          { status: 400 }
        );
      }

      if (qty < 0) {
        return NextResponse.json(
          { success: false, error: "La quantità non può essere negativa" },
          { status: 400 }
        );
      }

      dataToUpdate.quantita_rimanente = qty;
    }

    // 6. Validazione Approfondita Data
    if (data_scadenza) {
      const parsedDate = new Date(data_scadenza);
      const startOfTodayRome = getStartOfDayUtc(getDateStringInTimeZone());

      // Check validità formato data
      if (isNaN(parsedDate.getTime())) {
        return NextResponse.json(
          { success: false, error: `Formato data non valido: ${data_scadenza}` },
          { status: 400 }
        );
      }

      // Check logico: date passate
      const isSameDate = record.data_scadenza && record.data_scadenza.getTime() === parsedDate.getTime();

      if (!isSameDate && parsedDate < startOfTodayRome) {
        return NextResponse.json(
          {
            success: false,
            error: "La data di scadenza non può essere precedente a oggi",
            debug_info: { fornita: parsedDate.toISOString(), oggi: startOfTodayRome.toISOString() }
          },
          { status: 400 }
        );
      }

      dataToUpdate.data_scadenza = parsedDate;
    }

    // 7. Esecuzione Aggiornamento
    const aggiornato = await prisma.farmaco_armadietto.update({
      where: { id_farmaco_armadietto: id_farmaco_armadietto },
      data: dataToUpdate
    });

    console.log("Modifica registrata:", {
      id: id_farmaco_armadietto,
      modifiche: dataToUpdate
    });

    return NextResponse.json({
      success: true,
      message: "Aggiornamento completato con successo",
      data: {
        id_farmaco_armadietto: aggiornato.id_farmaco_armadietto,
        quantita_attuale: aggiornato.quantita_rimanente,
        data_scadenza_attuale: aggiornato.data_scadenza
      }
    });

  } catch (error) {
    console.error("Errore critico durante PUT:", error);

    // 8. Gestione Errori Prisma Specifici per Debug
    let errorMessage = "Errore interno del server";
    let errorDetails = error.message;

    if (error.code) {
      switch (error.code) {
        case 'P2025':
          errorMessage = "Record da aggiornare non trovato (concorrenza o ID errato)";
          break;
        case 'P2002':
          errorMessage = "Violazione vincolo di unicità";
          break;
        case 'P2003':
          errorMessage = "Violazione vincolo chiave esterna (ID non valido)";
          break;
        default:
          errorMessage = `Errore Database: ${error.code}`;
      }
    }

    return NextResponse.json({
      success: false,
      error: errorMessage,
      raw_error: errorDetails,
      code: error.code
    }, { status: 500 });
  }
}

/**
 * GET → Recupera lo stato attuale del farmaco (Quantità + Scadenza)
 */
export async function GET(request) {
  try {
    const auth = await getAuthenticatedUser();
    if (auth.error) return auth.error;
    const { searchParams } = new URL(request.url);
    const id_farmaco_armadietto = searchParams.get("id_farmaco_armadietto");

    if (!id_farmaco_armadietto) {
      return NextResponse.json(
        { success: false, message: "ID farmaco armadietto mancante" },
        { status: 400 }
      );
    }

    const record = await prisma.farmaco_armadietto.findUnique({
      where: { id_farmaco_armadietto: id_farmaco_armadietto },
      select: {
        id_utente_proprietario: true,
        quantita_rimanente: true,
        data_scadenza: true,
        farmaco: {
          select: {
            denominazione: true, // [cite: 3]
            codice_aic: true     // [cite: 2]
          }
        }
      }
    });

    if (!record) {
      return NextResponse.json(
        { success: false, message: "Farmaco non trovato" },
        { status: 404 }
      );
    }

    const permission = await checkCabinetPermission(
      auth.userId,
      record.id_utente_proprietario
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: 'Non autorizzato a visualizzare questo farmaco.' },
        { status: 403 }
      );
    }

    delete record.id_utente_proprietario;

    return NextResponse.json({
      success: true,
      data: record
    });

  } catch (error) {
    console.error("Errore GET:", error);
    return NextResponse.json({ success: false, error: "Errore server" }, { status: 500 });
  }
}