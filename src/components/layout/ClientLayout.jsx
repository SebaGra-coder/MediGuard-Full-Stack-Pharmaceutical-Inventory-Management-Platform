'use client';

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { Navbar } from "@/components/layout/Navbar";
import { preloadPushConfig } from "@/lib/notifications";

export default function ClientLayout({ children }) {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    if (!window.isSecureContext) return;

    preloadPushConfig();
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .catch((error) => console.error('Registrazione Service Worker non riuscita:', error));
  }, []);

  // Non mostrare la Navbar nella pagina di autenticazione
  // Aggiusta il controllo se il percorso cambia o se ci sono altre pagine senza navbar
  const showNavbar = !pathname?.includes("/Pages/Autenticazione");

  return (
    <>
      {showNavbar && <Navbar />}
      {children}
    </>
  );
}
