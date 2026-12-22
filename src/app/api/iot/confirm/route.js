import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { authenticateIoTDevice } from '@/lib/iot-auth';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const deviceAuth = authenticateIoTDevice(request);
  if (!deviceAuth.ok) {
    return NextResponse.json(
      { success: false, error: deviceAuth.error },
      { status: deviceAuth.status }
    );
  }

  try {
    const body = await request.json();
    const { id_evento, timestamp } = body ?? {};

    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (typeof id_evento !== 'string' || !uuidPattern.test(id_evento)) {
      return NextResponse.json(
        { success: false, error: 'ID evento mancante o non valido.' },
        { status: 400 }
      );
    }

    let orarioEffettivo = new Date();
    if (timestamp !== undefined) {
      const seconds = Number(timestamp);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        return NextResponse.json(
          { success: false, error: 'Timestamp non valido.' },
          { status: 400 }
        );
      }
      orarioEffettivo = new Date(seconds * 1000);
      if (Number.isNaN(orarioEffettivo.getTime())) {
        return NextResponse.json(
          { success: false, error: 'Timestamp non valido.' },
          { status: 400 }
        );
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const eventReference = await tx.registro_assunzioni.findUnique({
        where: { id_evento },
        select: { id_terapia: true }
      });
      if (!eventReference) return { status: 404, body: { success: false, error: 'Assunzione non trovata.' } };

      await tx.$queryRaw`SELECT id_terapia FROM "piano_terapeutico" WHERE id_terapia = ${eventReference.id_terapia}::uuid FOR UPDATE`;
      const event = await tx.registro_assunzioni.findUnique({
        where: { id_evento },
        include: {
          terapia: {
            select: {
              id_paziente: true,
              id_farmaco_armadietto: true,
              dose_singola: true,
              farmaco: { select: { codice_aic: true } }
            }
          }
        }
      });
      if (!event) return { status: 404, body: { success: false, error: 'Assunzione non trovata.' } };
      if (event.terapia.id_paziente !== deviceAuth.userId) {
        return { status: 403, body: { success: false, error: 'Evento non appartenente al dispositivo.' } };
      }
      if (event.esito === true) {
        return { status: 200, body: { success: true, alreadyConfirmed: true, message: 'Assunzione già confermata.' } };
      }
      if (event.esito !== null) {
        return { status: 409, body: { success: false, error: 'L’evento non è più in attesa di conferma.' } };
      }

      const dose = Number(event.terapia.dose_singola);
      if (!Number.isFinite(dose) || dose <= 0) {
        return { status: 422, body: { success: false, error: 'Dose configurata non valida.' } };
      }

      // Claim the event first. The conditional update makes concurrent retries idempotent.
      const claimed = await tx.registro_assunzioni.updateMany({
        where: { id_evento, esito: null },
        data: { esito: true, orario_effettivo: orarioEffettivo }
      });

      if (claimed.count !== 1) {
        const latest = await tx.registro_assunzioni.findUnique({
          where: { id_evento },
          select: { esito: true }
        });
        if (latest?.esito === true) {
          return { status: 200, body: { success: true, alreadyConfirmed: true, message: 'Assunzione già confermata.' } };
        }
        return { status: 409, body: { success: false, error: 'Evento già elaborato.' } };
      }

      if (event.terapia.id_farmaco_armadietto) {
        let stockUpdate = await tx.farmaco_armadietto.updateMany({
          where: {
            id_farmaco_armadietto: event.terapia.id_farmaco_armadietto,
            id_utente_proprietario: deviceAuth.userId,
            quantita_rimanente: { gte: dose }
          },
          data: { quantita_rimanente: { decrement: dose } }
        });

        // Match the web flow: if the linked package is empty, consume the
        // earliest-expiring package with the same AIC from the same patient.
        if (stockUpdate.count !== 1 && event.terapia.farmaco?.codice_aic) {
          const alternatives = await tx.farmaco_armadietto.findMany({
            where: {
              id_utente_proprietario: deviceAuth.userId,
              codice_aic: event.terapia.farmaco.codice_aic,
              id_farmaco_armadietto: { not: event.terapia.id_farmaco_armadietto },
              quantita_rimanente: { gte: dose }
            },
            orderBy: [{ data_scadenza: 'asc' }, { id_farmaco_armadietto: 'asc' }],
            select: { id_farmaco_armadietto: true }
          });

          for (const alternative of alternatives) {
            stockUpdate = await tx.farmaco_armadietto.updateMany({
              where: {
                id_farmaco_armadietto: alternative.id_farmaco_armadietto,
                id_utente_proprietario: deviceAuth.userId,
                quantita_rimanente: { gte: dose }
              },
              data: { quantita_rimanente: { decrement: dose } }
            });
            if (stockUpdate.count === 1) break;
          }
        }

        if (stockUpdate.count !== 1) {
          // Throwing rolls back the event claim too.
          const error = new Error('STOCK_INSUFFICIENT');
          throw error;
        }
      }

      return { status: 200, body: { success: true, message: 'Assunzione registrata.' } };
    });

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    if (error.message === 'STOCK_INSUFFICIENT') {
      return NextResponse.json(
        { success: false, error: 'Quantità insufficiente nell’armadietto.' },
        { status: 409 }
      );
    }
    console.error('[IoT] Errore Confirm:', error);
    return NextResponse.json(
      { success: false, error: 'Errore interno del server.' },
      { status: 500 }
    );
  }
}
