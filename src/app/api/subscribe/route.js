import { prisma } from '@/lib/prisma';
import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/auth';
import { isValidSubscription } from '@/lib/push-validation.mjs';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const auth = await getAuthenticatedUser();
  if (auth.error) return auth.error;

  try {
    const { subscription } = await request.json();
    if (!isValidSubscription(subscription)) {
      return NextResponse.json(
        { success: false, error: 'Sottoscrizione Web Push non valida.' },
        { status: 400 }
      );
    }

    const userAgent = (request.headers.get('user-agent') || 'Unknown').slice(0, 512);
    const existing = await prisma.sottoscrizione_web_push.findFirst({
      where: { endpoint_browser: subscription.endpoint }
    });

    const data = {
      id_utente: auth.userId,
      endpoint_browser: subscription.endpoint,
      chiavi_cifratura_json: subscription.keys,
      user_agent: userAgent
    };

    const saved = existing
      ? await prisma.sottoscrizione_web_push.update({
          where: { id_sottoscrizione: existing.id_sottoscrizione },
          data
        })
      : await prisma.sottoscrizione_web_push.create({
          data: { ...data, data_creazione: new Date() }
        });

    return NextResponse.json({ success: true, id: saved.id_sottoscrizione });
  } catch (error) {
    console.error('Errore salvataggio push:', error);
    return NextResponse.json(
      { success: false, error: 'Errore interno del server.' },
      { status: 500 }
    );
  }
}

export async function GET(request) {
  const auth = await getAuthenticatedUser();
  if (auth.error) return auth.error;

  try {
    // The status is browser-specific: another device's subscription must not
    // hide the activation control on this browser (e.g. desktop vs Android).
    const endpoint = new URL(request.url).searchParams.get('endpoint');
    if (!endpoint || endpoint.length > 2048 || !endpoint.startsWith('https://')) {
      return NextResponse.json({ hasSubscription: false });
    }

    const subscription = await prisma.sottoscrizione_web_push.findFirst({
      where: { id_utente: auth.userId, endpoint_browser: endpoint },
      select: { id_sottoscrizione: true }
    });
    return NextResponse.json({ hasSubscription: Boolean(subscription) });
  } catch (error) {
    console.error('Errore GET sottoscrizione:', error);
    return NextResponse.json(
      { error: 'Errore interno del server.' },
      { status: 500 }
    );
  }
}
