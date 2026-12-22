import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getDateStringInTimeZone, getEndOfDayUtc, getStartOfDayUtc, getTimeStringInTimeZone } from '@/lib/date-time.mjs';
import { authenticateIoTDevice } from '@/lib/iot-auth';

// Importiamo la mappa dei farmaci (quella con 4000 voci)
import { audioMap } from '@/lib/audioMap';

// Mappa delle DOSI (Numeri -> ID File Audio cartella 02)
const doseMap = {
  "0.5": 1,
  "1": 2,
  "2": 3,
  "3": 4,
  "4": 5,
  "5": 6,
  "6": 7,
  "7": 8,
  "8": 9,
  "9": 10,
  "10": 11
};

export const dynamic = 'force-dynamic';

// ============================================================================
// 2. GENERATORE AUDIO PER MEDI-PENDANT (Google TTS)
// ============================================================================
async function generateTTSHex(text) {
  try {
    const ttsUrl = new URL('https://translate.google.com/translate_tts');
    ttsUrl.searchParams.set('ie', 'UTF-8');
    ttsUrl.searchParams.set('q', text);
    ttsUrl.searchParams.set('tl', 'it');
    ttsUrl.searchParams.set('client', 'tw-ob');
    ttsUrl.searchParams.set('total', '1');
    ttsUrl.searchParams.set('idx', '0');
    ttsUrl.searchParams.set('textlen', String(text.length));
    ttsUrl.searchParams.set('prev', 'input');
    const response = await fetch(ttsUrl, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) return '';
    const arrayBuffer = await response.arrayBuffer();
    const voiceBuffer = Buffer.from(arrayBuffer);
    
    // 50 byte di silenzio iniziale
    const silenceHex = "FFFB90C4000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000".repeat(50);
    const silenceBuffer = Buffer.from(silenceHex, 'hex');
    const combinedBuffer = Buffer.concat([silenceBuffer, voiceBuffer]);
    
    return combinedBuffer.toString('hex').toUpperCase(); 
  } catch (error) {
    console.error("Errore TTS:", error);
    return ""; 
  }
}

// ============================================================================
// 3. API HANDLER PRINCIPALE
// ============================================================================
export async function GET(request) {
  const deviceAuth = authenticateIoTDevice(request);
  if (!deviceAuth.ok) {
    return NextResponse.json(
      { error: deviceAuth.error },
      { status: deviceAuth.status }
    );
  }

  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('mode');

  // Audio generation is also restricted to registered devices.
  if (mode === 'audio') {
    const text = searchParams.get('text');
    if (!text || text.length > 300) {
      return NextResponse.json({ error: 'Testo mancante o troppo lungo.' }, { status: 400 });
    }
    const hexAudio = await generateTTSHex(text);
    if (!hexAudio) {
      return NextResponse.json({ error: 'Generazione audio non disponibile.' }, { status: 502 });
    }
    return new NextResponse(hexAudio, { headers: { 'Content-Type': 'text/plain' } });
  }

  const userId = deviceAuth.userId;

  try {
    const todayDate = getDateStringInTimeZone();
    const startOfDay = getStartOfDayUtc(todayDate);
    const endOfDay = getEndOfDayUtc(todayDate);

    const assunzioni = await prisma.registro_assunzioni.findMany({
      where: {
        terapia: { id_paziente: userId, terapia_attiva: true },
        data_programmata: { gte: startOfDay, lte: endOfDay },
        esito: null,
        orario_effettivo: null
      },
      include: {
        terapia: {
          include: { farmaco: { include: { farmaco: true } } }
        }
      },
      orderBy: { data_programmata: 'asc' }
    });

    const schedule = [];
    for (const evento of assunzioni) {
      const d = new Date(evento.data_programmata);
      const timeStr = getTimeStringInTimeZone(d);

      const nomeFarmaco = evento.terapia.farmaco?.farmaco?.denominazione || evento.terapia.nome_utilita || 'Farmaco';
      const dose = evento.terapia.dose_singola;
      const textToSpeak = `è ora di prendere ${dose} di ${nomeFarmaco}`;
      const nomeClean = nomeFarmaco.toUpperCase().trim();
      let audioId = audioMap[nomeClean] || 0;

      if (!audioId) {
        const match = Object.keys(audioMap).find((key) => nomeClean.includes(key));
        if (match) audioId = audioMap[match];
      }

      const doseClean = String(dose ?? '').toUpperCase().trim();
      const doseId = doseMap[doseClean] || 0;

      schedule.push({
        id_evento: evento.id_evento,
        time: timeStr,
        drug: nomeFarmaco,
        text_tts: textToSpeak,
        audio_id: audioId,
        dose_id: doseId,
        taken: false
      });
    }

    return NextResponse.json({ schedule });
  } catch (error) {
    console.error('Errore API Sync:', error);
    return NextResponse.json({ error: 'Errore interno del server.' }, { status: 500 });
  }
}
