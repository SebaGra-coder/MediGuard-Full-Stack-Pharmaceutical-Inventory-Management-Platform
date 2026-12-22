self.addEventListener('push', function(event) {
  if (!event.data) return;

  let data;
  try {
    data = event.data.json();
  } catch (error) {
    console.error('Payload push non valido:', error);
    return;
  }

  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: data.data || { url: data.url || '/' },
    actions: Array.isArray(data.actions) ? data.actions : [],
    vibrate: [100, 50, 100]
  };

  event.waitUntil(self.registration.showNotification(data.title || 'MediGuard', options));
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const notificationData = event.notification.data || {};
  const targetUrl = notificationData.url || '/Pages/Terapie';

  if (event.action === 'confirm' && notificationData.id_evento) {
    event.waitUntil(
      fetch('/api/assunzione', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_evento: notificationData.id_evento,
          esito: true,
          orario_effettivo: new Date().toISOString()
        })
      }).then(async (response) => {
        if (!response.ok) throw new Error('Conferma assunzione non riuscita.');
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        clients.forEach((client) => client.postMessage({ type: 'REFRESH_DATA' }));
        if (clients.length === 0) await self.clients.openWindow(targetUrl);
      }).catch(async (error) => {
        console.error('Errore conferma da notifica:', error);
        await self.clients.openWindow(targetUrl);
      })
    );
    return;
  }

  event.waitUntil(self.clients.openWindow(targetUrl));
});
