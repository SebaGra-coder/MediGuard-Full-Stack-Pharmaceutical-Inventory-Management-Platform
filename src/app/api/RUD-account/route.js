import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/prisma';
import jwt from 'jsonwebtoken';
import { addCalendarDays, getDateStringInTimeZone, getStartOfDayUtc, getTimeStringInTimeZone } from '@/lib/date-time.mjs';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  try {
    const url = new URL(req.url);
    const queryParams = Object.fromEntries(url.searchParams.entries());

    // 1. Identificazione della modalità
    // Controlla se l'URL contiene il flag "me" (es. ?me oppure ?me=true)
    const isMeAction = url.searchParams.has('me');

    // Altri filtri definiscono una ricerca pubblica
    const isSearch = queryParams.email || queryParams.nome || queryParams.cognome || queryParams.id;

    // 2. Gestione Token
    const cookieStore = await cookies();
    const token = cookieStore.get('session_token')?.value;
    let decoded = null;

    if (token) {
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch {
        return NextResponse.json({ message: 'Sessione scaduta o invalida' }, { status: 401 });
      }
    }

    // 3. Configurazione Campi Consentiti
    const allowedFieldsSearch = ['id_utente', 'email', 'nome', 'cognome'];
    const allowedFieldsPersonal = [
      'id_utente', 'email', 'nome', 'cognome', 'data_nascita', 'allergie',
      'permessi_armadietto', 'permessi_piano', 'caregiver', 'assistito',
      'armadietto', 'terapie', 'codici_generati'
    ];
    const fieldAliases = { DOB: 'data_nascita' };

    let selectFields = {};
    let allowedFields = [];

    // --- LOGICA DI SELEZIONE ---
    if (isMeAction) {
      // Caso ?me -> Carica tutto il profilo personale
      if (!decoded) {
        return NextResponse.json({ message: 'Autenticazione richiesta' }, { status: 401 });
      }
      allowedFields = allowedFieldsPersonal;

      // Inizializza selectFields
      allowedFieldsPersonal.forEach(f => {
        if (f === 'caregiver') {
          // Se richiesto il campo caregiver, includiamo i dettagli necessari per la dashboard.
          selectFields[f] = {
            select: {
              id_relazione: true,
              id_assistito: true,
              permessi_armadietto: true,
              permessi_piano: true,
              assistito: {
                select: {
                  id_utente: true,
                  nome: true,
                  cognome: true,
                  email: true,
                  data_nascita: true
                }
              }
            }
          };
        } else if (f === 'assistito') {
          // Se richiesto il campo assistito (i miei caregiver), includiamo i dettagli del caregiver
          selectFields[f] = {
            select: {
              id_relazione: true,
              id_caregiver: true,
              caregiver: {
                select: {
                  id_utente: true,
                  nome: true,
                  cognome: true,
                  email: true
                }
              },
              permessi_armadietto: true,
              permessi_piano: true
            }
          };
        } else {
          selectFields[f] = true;
        }
      });
    } else if (isSearch) {
      // Account lookup is private and exact-match only. Public partial searches
      // would make it possible to enumerate registered users and their emails.
      if (!decoded) {
        return NextResponse.json({ message: 'Autenticazione richiesta' }, { status: 401 });
      }
      if (!queryParams.email || queryParams.nome || queryParams.cognome || queryParams.id) {
        return NextResponse.json(
          { message: 'La ricerca account richiede un indirizzo email esatto.' },
          { status: 400 }
        );
      }
      allowedFields = allowedFieldsSearch;
      allowedFieldsSearch.forEach(f => selectFields[f] = true);
    } else {
      return NextResponse.json({ message: 'Specificare ?me o un parametro di ricerca' }, { status: 400 });
    }

    // 4. Sovrascrittura dinamica se l'utente specifica "fields" nell'URL
    if (queryParams.fields) {
      const requested = queryParams.fields.split(',').map(s => s.trim()).filter(Boolean);
      const customSelect = {};
      requested.forEach(f => {
        const realField = fieldAliases[f] || f;
        if (allowedFields.includes(realField)) {
          // Se è il campo caregiver e siamo in modalità ME, preserviamo la struttura complessa
          if (realField === 'caregiver' && isMeAction) {
            customSelect[realField] = selectFields[realField];
          } else {
            customSelect[realField] = true;
          }
        }
      });
      if (Object.keys(customSelect).length > 0) {
        selectFields = customSelect; // Sostituisce la selezione predefinita
      }
    }

    // 5. Esecuzione Query
    if (isMeAction) {
      const utente = await prisma.utente.findUnique({
        where: { id_utente: decoded.id },
        select: selectFields
      });

      // --- POST-PROCESSING per Statistiche Dashboard Caregiver ---
      // --- POST-PROCESSING per Statistiche Dashboard Caregiver ---
      if (utente && utente.caregiver && Array.isArray(utente.caregiver)) {
        const now = new Date();
        const todayDate = getDateStringInTimeZone(now);
        const todayStart = getStartOfDayUtc(todayDate);
        const weekStart = getStartOfDayUtc(addCalendarDays(todayDate, -6));

        utente.caregiver = await Promise.all(
          utente.caregiver.map(async (relazione) => {
            const paziente = relazione.assistito;

            if (!paziente) return relazione;

            // Verifica separatamente i permessi dei due ambiti.
            const canReadCabinet =
              relazione.permessi_armadietto !== 'NIENTE';

            const canReadPlan =
              relazione.permessi_piano !== 'NIENTE';

            // Intervallo temporale calcolato sul calendario italiano, non sul fuso server.
            // Carica soltanto i dati autorizzati dalla relazione.
            const [armadietto, terapie] = await Promise.all([
              canReadCabinet
                ? prisma.farmaco_armadietto.findMany({
                  where: {
                    id_utente_proprietario: paziente.id_utente
                  },
                  include: {
                    farmaco: true
                  }
                })
                : Promise.resolve([]),

              canReadPlan
                ? prisma.piano_terapeutico.findMany({
                  where: {
                    id_paziente: paziente.id_utente,
                    terapia_attiva: true
                  },
                  include: {
                    assunzioni: {
                      where: {
                        data_programmata: {
                          gte: weekStart
                        }
                      }
                    }
                  }
                })
                : Promise.resolve([])
            ]);

            // Non vengono restituiti dati non autorizzati.
            paziente.armadietto = armadietto;
            paziente.terapie = terapie;

            // Raccoglie le assunzioni della settimana.
            let allAssunzioniWeek = [];

            if (canReadPlan) {
              terapie.forEach(t => {
                if (t.assunzioni) {
                  allAssunzioniWeek = allAssunzioniWeek.concat(t.assunzioni);
                }
              });
            }

            // Filtra le assunzioni di oggi.
            const assunzioniOggi = allAssunzioniWeek.filter(a => {
              const d = new Date(a.data_programmata);

              return d >= todayStart && d <= now;
            });

            // Calcolo aderenza giornaliera.
            let adherenceToday = 100;

            if (assunzioniOggi.length > 0) {
              const taken = assunzioniOggi.filter(a => a.esito === true).length;
              adherenceToday = Math.round(
                (taken / assunzioniOggi.length) * 100
              );
            }

            // Weekly adherence counts only doses whose scheduled time has passed;
            // future doses must not lower the patient's adherence percentage.
            const assunzioniSettimanaScadute = allAssunzioniWeek.filter(
              a => new Date(a.data_programmata) <= now
            );
            let adherenceWeek = 100;

            if (assunzioniSettimanaScadute.length > 0) {
              const taken = assunzioniSettimanaScadute.filter(a => a.esito === true).length;
              adherenceWeek = Math.round(
                (taken / assunzioniSettimanaScadute.length) * 100
              );
            }

            // Calcolo alert: assunzioni mancate o in ritardo.
            const alerts = allAssunzioniWeek.filter(a => {
              const d = new Date(a.data_programmata);

              const isRecent =
                d > new Date(now.getTime() - 24 * 60 * 60 * 1000) &&
                d <= now;

              const isMissed = a.esito === false;

              const isLate =
                a.esito === null &&
                d < new Date(now.getTime() - 60 * 60 * 1000);

              return isRecent && (isMissed || isLate);
            }).length;

            // Scorte basse: solo se il caregiver può leggere l'armadietto.
            const lowStock = canReadCabinet
              ? armadietto.filter(f => f.quantita_rimanente < 5).length
              : null;

            // Ultima attività: solo se può leggere il piano terapeutico.
            let lastActivity = 'N/A';

            if (canReadPlan) {
              const userTherapies = await prisma.piano_terapeutico.findMany({
                where: {
                  id_paziente: paziente.id_utente
                },
                select: {
                  id_terapia: true
                }
              });

              const therapyIds = userTherapies.map(t => t.id_terapia);

              if (therapyIds.length > 0) {
                const lastIntake = await prisma.registro_assunzioni.findFirst({
                  where: {
                    id_terapia: {
                      in: therapyIds
                    },
                    orario_effettivo: {
                      not: null
                    }
                  },
                  orderBy: {
                    orario_effettivo: 'desc'
                  }
                });

                if (lastIntake?.orario_effettivo) {
                  const laDate = new Date(lastIntake.orario_effettivo);

                  if (getDateStringInTimeZone(laDate) === todayDate) {
                    lastActivity = getTimeStringInTimeZone(laDate);
                  } else {
                    lastActivity = new Intl.DateTimeFormat('it-IT', {
                      dateStyle: 'short',
                      timeZone: 'Europe/Rome'
                    }).format(laDate);
                  }
                }
              }
            }

            // Prossima dose.
            const futureAssunzioni = allAssunzioniWeek.filter(
              a => new Date(a.data_programmata) > now && a.esito === null
            );

            futureAssunzioni.sort(
              (a, b) =>
                new Date(a.data_programmata) - new Date(b.data_programmata)
            );

            let nextDose = 'Nessuna';

            if (futureAssunzioni.length > 0) {
              nextDose = getTimeStringInTimeZone(new Date(futureAssunzioni[0].data_programmata));
            } else if (alerts > 0) {
              nextDose = 'In ritardo';
            } else {
              nextDose = 'Tutto ok';
            }

            // Stato dashboard, calcolato solo sui dati accessibili.
            let status = 'ok';

            if (canReadPlan && (alerts > 0 || adherenceToday < 50)) {
              status = 'alert';
            } else if (
              (canReadPlan && adherenceToday < 80) ||
              (canReadCabinet && lowStock > 2)
            ) {
              status = 'warning';
            }

            if (!canReadPlan && !canReadCabinet) {
              status = 'unavailable';
            }

            return {
              ...relazione,
              assistito: {
                ...paziente,
                dashboardStats: {
                  adherenceToday: canReadPlan ? adherenceToday : null,
                  adherenceWeek: canReadPlan ? adherenceWeek : null,
                  alerts: canReadPlan ? alerts : null,
                  lowStock,
                  lastActivity: canReadPlan ? lastActivity : 'Non disponibile',
                  nextDose: canReadPlan ? nextDose : 'Non disponibile',
                  status
                }
              }
            };
          })
        );
      }
    } else {
      const utenti = await prisma.utente.findMany({
        where: { email: { equals: queryParams.email, mode: 'insensitive' } },
        take: 1,
        select: selectFields
      });
      return NextResponse.json(utenti, { status: 200 });
    }

  } catch (error) {
    console.error("Errore RUD-account:", error);
    return NextResponse.json({ message: 'Errore interno' }, { status: 500 });
  }
}


export async function PUT(req) {
  try {
    // Recupera il token dai cookie
    const cookieStore = await cookies();
    const token = cookieStore.get('session_token')?.value;

    if (!token) {
      return NextResponse.json({ message: 'Non autenticato' }, { status: 401 });
    }

    // Verifica il token
    const secret = process.env.JWT_SECRET;
    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch {
      return NextResponse.json({ message: 'Sessione scaduta o invalida' }, { status: 401 });
    }

    // Leggi il body della richiesta
    const body = await req.json();

    const allowedUpdateFields = [
      'email',
      'password',
      'nome',
      'cognome',
      'data_nascita'
    ];
    // Filtra i campi dal body
    const updateData = {};
    for (const field of allowedUpdateFields) {
      if (body[field] !== undefined) {
        if (field === 'password') {
          // Cifra la password
          const bcrypt = await import('bcryptjs');
          updateData.password_cifrata = await bcrypt.hash(body[field], 10);
        } else if (field === 'data_nascita') {
          updateData[field] = new Date(body[field]);
        } else {
          updateData[field] = body[field];
        }
      }
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ message: 'Nessun campo valido da aggiornare' }, { status: 400 });
    }

    // Aggiorna l'utente
    await prisma.utente.update({
      where: { id_utente: decoded.id },
      data: updateData
    });

    return NextResponse.json({ message: 'Dati aggiornati con successo' }, { status: 200 });

  } catch (error) {
    console.error("Errore aggiornamento dati:", error);
    if (error.code === 'P2025') {
      return NextResponse.json({ message: 'Utente non trovato' }, { status: 404 });
    }
    return NextResponse.json({ message: 'Errore interno' }, { status: 500 });
  }
}


export async function DELETE() {
  try {
    // Recupera il token dai cookie
    const cookieStore = await cookies();
    const token = cookieStore.get('session_token')?.value;

    if (!token) {
      return NextResponse.json({ message: 'Non autorizzato' }, { status: 401 });
    }

    // Verifica il token e ottiene i dati dell'utente
    const secret = process.env.JWT_SECRET;
    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch {
      return NextResponse.json({ message: 'Sessione non valida o scaduta' }, { status: 401 });
    }

    const userId = decoded.id; // L'ID estratto dal JWT

    // Cancella l'utente dal database tramite Prisma
    await prisma.utente.delete({
      where: { id_utente: userId }
    });

    // Cancella il cookie di sessione
    cookieStore.delete('session_token');

    return NextResponse.json({ message: 'Account eliminato con successo' }, { status: 200 });

  } catch (error) {
    console.error("Errore durante l'eliminazione:", error);

    // Gestione errore se l'utente non esiste più nel DB
    if (error.code === 'P2025') {
      return NextResponse.json({ message: 'Utente non trovato' }, { status: 404 });
    }

    return NextResponse.json({ message: 'Errore interno del server' }, { status: 500 });
  }
}