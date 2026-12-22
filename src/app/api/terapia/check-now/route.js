import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthenticatedUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await getAuthenticatedUser();
  if (auth.error) return auth.error;

  try {
    const now = new Date();
    const lookback = new Date(now.getTime() - 3 * 60 * 60 * 1000);

    const dueEvents = await prisma.registro_assunzioni.findMany({
      where: {
        terapia: {
          id_paziente: auth.userId,
          terapia_attiva: true
        },
        data_programmata: { gte: lookback, lte: now },
        esito: null
      },
      include: {
        terapia: {
          select: {
            dose_singola: true,
            nome_utilita: true,
            farmaco: {
              select: {
                farmaco: { select: { denominazione: true } }
              }
            }
          }
        }
      },
      orderBy: { data_programmata: 'asc' }
    });

    const daPrendere = dueEvents.map((event) => ({
      id_evento: event.id_evento,
      nome_farmaco:
        event.terapia.farmaco?.farmaco?.denominazione ||
        event.terapia.nome_utilita ||
        'Farmaco',
      dose_singola: event.terapia.dose_singola,
      data_programmata: event.data_programmata
    }));

    return NextResponse.json({ success: true, daPrendere });
  } catch (error) {
    console.error('Errore controllo assunzioni imminenti:', error);
    return NextResponse.json(
      { success: false, error: 'Errore interno del server.' },
      { status: 500 }
    );
  }
}
