import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
// Assicurati che il percorso di importazione sia corretto in base a dove hai salvato il file
import MedicationReminder from "@/components/modals/MedicationReminder"; 
import ClientLayout from "@/components/layout/ClientLayout";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#14b8a6',
};

export const metadata = {
  title: "MediGuard",
  description: "Prototipo dimostrativo per la gestione di farmaci, terapie e caregiver.",
  locale: "it",
  manifest: "/manifest.webmanifest",
  applicationName: "MediGuard",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "MediGuard",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({ children }) {
  return (
    <html lang="it">
      {/* Aggiungi suppressHydrationWarning qui */}
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
        suppressHydrationWarning 
      >
        <ClientLayout>
            {/* Non serve più passare userId come prop */}
            <MedicationReminder />
            
            {children}
        </ClientLayout>
      </body>
    </html>
  );
}