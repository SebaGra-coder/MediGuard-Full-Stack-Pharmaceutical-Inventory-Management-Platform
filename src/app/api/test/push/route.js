
import { prisma } from '@/lib/prisma';
import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/auth';
import webpush from 'web-push';

export const dynamic = 'force-dynamic';

export async function POST() {
  const auth = await getAuthenticatedUser();
  if (auth.error) return auth.error;

  try {
    // A test notification can only be sent to subscriptions owned by the
    // currently authenticated, active account.
    // 4. Verifica la configurazione Web Push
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
      process.env.VAPID_SUBJECT || 'mailto:test@example.com',
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
      process.env.VAPID_PRIVATE_KEY
    );

    // 5. Cerca esclusivamente le sottoscrizioni dell'utente autenticato
    const subscriptions = await prisma.sottoscrizione_web_push.findMany({
      where: { id_utente: auth.userId }
    });

    if (subscriptions.length === 0) {
      return NextResponse.json({
        success: true,
        message: 'Nessuna sottoscrizione attiva trovata per questo utente.',
        risultati: []
      });
    }

    // 6. Prepara il messaggio
    const payload = JSON.stringify({
      title: '🧪 Test Notifica',
      body: 'Se leggi questo messaggio, il sistema funziona perfettamente!',
      url: '/'
    });

    // 7. Invia la notifica ai dispositivi dell'utente
    const results = await Promise.all(
      subscriptions.map(async (sub) => {
        try {
          const pushConfig = {
            endpoint: sub.endpoint_browser,
            keys: sub.chiavi_cifratura_json
          };

          await webpush.sendNotification(pushConfig, payload);

          return {
            device: sub.user_agent,
            status: 'Inviata'
          };
        } catch (err) {
          console.error('Errore invio Web Push:', err);
          if (err.statusCode === 404 || err.statusCode === 410) {
            await prisma.sottoscrizione_web_push.deleteMany({
              where: { id_sottoscrizione: sub.id_sottoscrizione }
            });
          }

          return {
            device: sub.user_agent,
            status: 'Fallita',
            statusCode: err.statusCode || null
          };
        }
      })
    );

    return NextResponse.json({
      success: true,
      risultati: results
    });

  } catch (error) {
    console.error('Errore endpoint test Web Push:', error);

    return NextResponse.json(
      { error: 'Errore interno del server.' },
      { status: 500 }
    );
  }
}
