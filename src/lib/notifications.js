let cachedPushConfig = null;

export async function preloadPushConfig() {
  try {
    const response = await fetch('/api/notifications/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('Configurazione notifiche non disponibile.');
    cachedPushConfig = await response.json();
    return cachedPushConfig;
  } catch (error) {
    cachedPushConfig = { enabled: false, publicKey: null };
    console.error('Precaricamento configurazione Web Push non riuscito:', error);
    return cachedPushConfig;
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  return Uint8Array.from([...rawData].map((character) => character.charCodeAt(0)));
}

export async function subscribeUserToPush() {
  if (typeof window === 'undefined') return false;

  if (!window.isSecureContext) {
    alert('Le notifiche push richiedono una connessione sicura HTTPS (localhost è consentito per lo sviluppo).');
    return false;
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    alert('Il tuo browser non supporta le notifiche push.');
    return false;
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      alert('Devi consentire le notifiche per riceverle.');
      return false;
    }

    const authResponse = await fetch('/api/auth/me', { cache: 'no-store' });
    if (!authResponse.ok) throw new Error('Impossibile verificare la sessione.');
    const authData = await authResponse.json();
    if (!authData.isAuthenticated) {
      alert('Devi effettuare l’accesso per attivare le notifiche.');
      return false;
    }

    const pushConfig = cachedPushConfig || await preloadPushConfig();
    if (!pushConfig.enabled || !pushConfig.publicKey) {
      throw new Error('Le notifiche push non sono configurate su questo server.');
    }

    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    let subscription = await registration.pushManager.getSubscription();
    const expectedApplicationKey = urlBase64ToUint8Array(pushConfig.publicKey);
    const currentApplicationKey = subscription?.options?.applicationServerKey;
    const sameApplicationKey = currentApplicationKey &&
      currentApplicationKey.byteLength === expectedApplicationKey.byteLength &&
      expectedApplicationKey.every((value, index) => value === new Uint8Array(currentApplicationKey)[index]);

    if (subscription && !sameApplicationKey) {
      await subscription.unsubscribe();
      subscription = null;
    }

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedApplicationKey
      });
    }

    const response = await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ subscription: subscription.toJSON() })
    });

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      throw new Error(errorBody.error || `Registrazione notifiche fallita (${response.status}).`);
    }

    const result = await response.json();
    if (!result.success) throw new Error(result.error || 'Registrazione notifiche non riuscita.');
    return true;
  } catch (error) {
    console.error('Errore attivazione notifiche:', error);
    alert(error.message || 'Impossibile attivare le notifiche.');
    return false;
  }
}
