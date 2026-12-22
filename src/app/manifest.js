export default function manifest() {
  return {
    id: '/',
    name: 'MediGuard – Gestione farmaci e terapie',
    short_name: 'MediGuard',
    description: 'Applicazione dimostrativa per la gestione di farmaci, terapie e caregiver.',
    lang: 'it-IT',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    orientation: 'any',
    background_color: '#ffffff',
    theme_color: '#14b8a6',
    categories: ['health', 'medical', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  };
}
