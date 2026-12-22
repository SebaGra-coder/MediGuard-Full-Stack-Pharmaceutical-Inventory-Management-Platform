// Importa l'oggetto per gestire le risposte HTTP in Next.js (App Router) 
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
 * Funzione per gestire le richieste HTTP POST alla rotta /api/armadietto
 * @param {Request} request - L'oggetto della richiesta in arrivo dal client
 * 
 
 */

export async function POST(request) {
  try {
    const auth = await getAuthenticatedUser();
    if (auth.error) return auth.error;
    // Legge il corpo della richiesta (il JSON inviato dal client) 
    const body = await request.json();

    // Estrae i dati inviati dal client (id_utente_proprietario, codice_aic, ecc.) 
    const {
      id_utente_proprietario,
      codice_aic,
      data_scadenza,
      lotto_produzione,
      quantita_rimanente
    } = body;

    // VALIDAZIONE: Verifica che i campi fondamentali siano presenti 
    if (!id_utente_proprietario) {
      return NextResponse.json(
        { success: false, error: "Mancanza dell'ID dell'utente proprietario." },
        { status: 400 }
      );
    }

    const permission = await checkCabinetPermission(
      auth.userId,
      id_utente_proprietario,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: 'Non autorizzato a modificare questo armadietto.' },
        { status: 403 }
      );
    }

    // VALIDAZIONE: Verifica che i campi fondamentali siano presenti
    if (!codice_aic) {
      return NextResponse.json(
        { success: false, error: "Mancanza del codice AIC del farmaco." },
        { status: 400 }
      );
    }



    // VALIDAZIONE: Verifica che i campi fondamentali siano presenti 
    if (!data_scadenza) {
      return NextResponse.json(
        { success: false, error: "Mancanza della data di scadenza del farmaco." },
        { status: 400 }
      );
    }

    if (quantita_rimanente === undefined || quantita_rimanente === null || quantita_rimanente === '') {
      return NextResponse.json(
        { success: false, error: "Quantità rimanente obbligatoria." },
        { status: 400 }
      );
    }

    const quantity = Number(quantita_rimanente);
    if (!Number.isFinite(quantity) || quantity < 0) {
      return NextResponse.json(
        { success: false, error: "La quantità deve essere un numero maggiore o uguale a zero." },
        { status: 400 }
      );
    }

    const expirationDate = new Date(data_scadenza);
    if (Number.isNaN(expirationDate.getTime())) {
      return NextResponse.json(
        { success: false, error: "Data di scadenza non valida." },
        { status: 400 }
      );
    }

    // OPERAZIONE SUL DATABASE: Utilizza Prisma per creare il record
    const nuovoFarmaco = await prisma.farmaco_armadietto.create({
      data: {
        // L'ID primario (UUID) viene generato automaticamente dal database 

        // Associa il farmaco all'utente (deve essere un UUID valido esistente) [cite: 2, 10]
        id_utente_proprietario: id_utente_proprietario,

        // Associa il farmaco alla tabella 'farmaci' tramite l'AIC [cite: 7, 10]
        codice_aic: codice_aic,

        // Converte la stringa ISO ricevuta in un oggetto Date per il database 
        data_scadenza: expirationDate,

        // Inserisce la stringa del lotto di produzione 
        lotto_produzione: lotto_produzione,

        // Assicura che la quantità sia trattata come numero decimale (Float) 
        quantita_rimanente: quantity,
      },
    });

    // RISPOSTA DI SUCCESSO: Restituisce l'esito positivo e il record creato 
    return NextResponse.json({
      success: true,
      message: "Farmaco caricato correttamente nel tuoarmadietto",
      data: nuovoFarmaco
    }, { status: 201 });

  } catch (error) {
    // Log dell'errore sul server per monitoraggio
    console.error("Errore durante il caricamento del farmaco:", error);

    // GESTIONE ERRORI SPECIFICI: Chiave esterna non trovata (P2003) 
    // Accade se l'utente o il codice AIC non esistono nel DB
    if (error.code === 'P2003') {
      return NextResponse.json(
        { success: false, error: "Errore: Utente o Codice AIC non presenti nel sistema." },
        { status: 400 }
      );
    }

    // Risposta generica per altri tipi di errore (connessione, ecc.) 
    return NextResponse.json(
      { success: false, error: "Errore interno durante il salvataggio dei dati." },
      { status: 500 }
    );
  }
}
/**
 * 
 * Funzione per gestire le richieste GET  
 * @param {Request} request - L'UUID utente
 * @returns {Promise<NextResponse>} - JSON con tutti i campi di Farmaco_armadietto e Farmaci
 * 
 */
// Esporta la funzione GET per gestire le richieste in lettura
export async function GET(request) {
  // Crea un oggetto URL dalla richiesta per estrarre i parametri
  try {
    const auth = await getAuthenticatedUser();
    if (auth.error) return auth.error;

    const { searchParams } = new URL(request.url);
    const idUtente = searchParams.get('id_utente');

    if (!idUtente) {
      return NextResponse.json({ error: 'ID utente mancante' }, { status: 400 });
    }

    const permission = await checkCabinetPermission(auth.userId, idUtente);
    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: 'Non autorizzato a visualizzare questo armadietto.' },
        { status: 403 }
      );
    }
    // Utilizza il modello 'farmaco_armadietto' definito nello schema
    const armadietto = await prisma.farmaco_armadietto.findMany({
      where: {
        // Filtra i record per l'ID utente fornito
        id_utente_proprietario: idUtente,
      },
      include: {
        // Esegue una JOIN con la tabella 'farmaci' usando la relazione codice_aic
        // Questo permette di ottenere anche 'denominazione', 'ragione_sociale', ecc.
        farmaco: true,
        terapia: {
          where: { terapia_attiva: true }
        }
      },
    });

    // Restituisce i dati trovati con successo (status 200)
    return NextResponse.json({ data: armadietto }, { status: 200 });
  } catch (error) {
    // In caso di errore del database, logga l'errore e risponde con 500
    console.error("Errore ricerca armadietto:", error);
    return NextResponse.json({ error: 'Errore interno del server' }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const auth = await getAuthenticatedUser();
    if (auth.error) return auth.error;
    // Estrae i parametri dall'URL (es: ?id_farmaco=...)
    const { searchParams } = new URL(request.url);
    const idFarmacoArmadietto = searchParams.get('id_farmaco');

    // Se l'ID del record nell'armadietto non è presente, restituisce errore 400
    if (!idFarmacoArmadietto) {
      return NextResponse.json({ success: false, error: 'ID farmaco mancante' }, { status: 400 });
    }

    const farmacoEsistente = await prisma.farmaco_armadietto.findUnique({
      where: {
        id_farmaco_armadietto: idFarmacoArmadietto
      },
      select: {
        id_utente_proprietario: true
      }
    });

    if (!farmacoEsistente) {
      return NextResponse.json(
        { success: false, error: 'Farmaco non trovato nell’armadietto.' },
        { status: 404 }
      );
    }

    const permission = await checkCabinetPermission(
      auth.userId,
      farmacoEsistente.id_utente_proprietario,
      true
    );

    if (!permission.authorized) {
      return NextResponse.json(
        { success: false, error: 'Non autorizzato a eliminare questo farmaco.' },
        { status: 403 }
      );
    }

    // Utilizziamo una transazione per essere sicuri che se una operazione fallisce, l'altra non venga eseguita
    const risultato = await prisma.$transaction(async (tx) => {

      // 1. Cerchiamo il farmaco nell'armadietto attivo prima di eliminarlo per recuperarne i dati
      const farmacoDaSpostare = await tx.farmaco_armadietto.findUnique({
        where: { id_farmaco_armadietto: idFarmacoArmadietto },
      });

      // Se il farmaco non esiste nell'armadietto attivo, lanciamo un errore
      if (!farmacoDaSpostare) {
        throw new Error("Farmaco non trovato nell'armadietto");
      }

      // 2. Creiamo il record nella tabella 'farmaco_armadietto_disuso' con i dati appena recuperati
      const recordDisuso = await tx.farmaco_armadietto_disuso.create({
        data: {
          id_utente_proprietario: farmacoDaSpostare.id_utente_proprietario,
          codice_aic: farmacoDaSpostare.codice_aic,
          data_scadenza: farmacoDaSpostare.data_scadenza,
          lotto_produzione: farmacoDaSpostare.lotto_produzione,
          quantita_rimanente: farmacoDaSpostare.quantita_rimanente,
        },
      });

      // 2.1 Cerchiamo se esiste un'altra scatola dello stesso farmaco (stesso AIC, stesso utente)
      //     Escludiamo ovviamente quella che stiamo eliminando.
      //     Ordiniamo per data di scadenza (o creazione) per prendere la "migliore" alternativa (es. quella che scade prima).
      const altroFarmaco = await tx.farmaco_armadietto.findFirst({
        where: {
          id_utente_proprietario: farmacoDaSpostare.id_utente_proprietario,
          codice_aic: farmacoDaSpostare.codice_aic,
          id_farmaco_armadietto: { not: idFarmacoArmadietto },
          quantita_rimanente: { gt: 0 },
          data_scadenza: { gte: getStartOfDayUtc(getDateStringInTimeZone()) }
        },
        orderBy: {
          data_scadenza: 'asc'
        }
      });

      if (altroFarmaco) {
        // SCENARIO A: Esiste un'altra scatola.
        // Spostiamo TUTTE le terapie (attive e non) collegate al farmaco vecchio su quello nuovo.
        // In questo modo la terapia NON si ferma e punta alla nuova disponibilità.
        await tx.piano_terapeutico.updateMany({
          where: {
            id_farmaco_armadietto: idFarmacoArmadietto
          },
          data: {
            id_farmaco_armadietto: altroFarmaco.id_farmaco_armadietto
          }
        });
      } else {
        // SCENARIO B: Non esistono altre scatole.
        // Il comportamento rimane quello precedente: mettiamo in pausa le terapie attive.
        // L'eliminazione del record (step 3) imposterà id_farmaco_armadietto a NULL (grazie a onDelete: SetNull nel DB),
        // ma noi forziamo lo stato 'terapia_attiva' a false per indicare lo stop.
        await tx.piano_terapeutico.updateMany({
          where: {
            id_farmaco_armadietto: idFarmacoArmadietto,
            terapia_attiva: true
          },
          data: {
            terapia_attiva: false
          }
        });
      }

      // 3. Eliminiamo il record originale dalla tabella 'farmaco_armadietto'
      await tx.farmaco_armadietto.delete({
        where: { id_farmaco_armadietto: idFarmacoArmadietto },
      });

      return recordDisuso;
    });

    // Risponde con successo includendo i dati del farmaco spostato
    return NextResponse.json({
      message: 'Farmaco spostato nell’armadietto in disuso con successo',
      data: risultato
    }, { status: 200 });

  } catch (error) {
    // Logga l'errore sul server per debugging
    console.error("Errore durante lo spostamento in disuso:", error);

    // Gestione errore specifico: ID non valido (es. non è un UUID)
    if (error.code === 'P2023') {
      return NextResponse.json({
        success: false,
        error: "ID farmaco non valido (formato errato)"
      }, { status: 400 });
    }

    // Gestione specifica se il farmaco non è stato trovato (errore lanciato manualmente)
    if (error.message === "Farmaco non trovato nell'armadietto") {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }

    // Gestione errore Prisma: Record da eliminare non trovato (caso limite concorrenza)
    if (error.code === 'P2025') {
      return NextResponse.json({
        success: false,
        error: "Il farmaco non esiste o è già stato eliminato."
      }, { status: 404 });
    }

    // Gestione errore Prisma: Violazione vincolo integrità (es. utente non più esistente)
    if (error.code === 'P2003') {
      return NextResponse.json({
        success: false,
        error: "Impossibile completare l'operazione: violazione dei vincoli dei dati (es. utente non trovato)."
      }, { status: 400 });
    }

    // Restituisce errore 500 generico
    return NextResponse.json({
      success: false,
      error: 'Impossibile completare l\'operazione di dismissione'
    }, { status: 500 });
  }
}