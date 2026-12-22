import { cookies } from 'next/headers';
import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export async function getAuthenticatedUser() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token');

  if (!token?.value) {
    return {
      error: NextResponse.json(
        { success: false, error: 'Autenticazione richiesta.' },
        { status: 401 }
      )
    };
  }

  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET non configurato');

    const decoded = jwt.verify(token.value, secret);
    if (!decoded?.id || typeof decoded.id !== 'string') {
      throw new Error('Token senza ID utente valido');
    }

    const user = await prisma.utente.findUnique({
      where: { id_utente: decoded.id },
      select: { id_utente: true, account_attivo: true }
    });

    if (!user || !user.account_attivo) {
      return {
        error: NextResponse.json(
          { success: false, error: 'Utente non autorizzato.' },
          { status: 401 }
        )
      };
    }

    return { userId: user.id_utente };
  } catch {
    return {
      error: NextResponse.json(
        { success: false, error: 'Sessione non valida.' },
        { status: 401 }
      )
    };
  }
}

export async function checkPatientPermission(userId, patientId, requireWrite = false) {
  if (userId === patientId) return { authorized: true, permission: 'OWNER' };

  const relation = await prisma.relazione.findFirst({
    where: { id_caregiver: userId, id_assistito: patientId },
    select: { permessi_piano: true }
  });

  if (!relation || relation.permessi_piano === 'NIENTE') {
    return { authorized: false };
  }

  if (requireWrite && relation.permessi_piano !== 'ADMIN') {
    return { authorized: false };
  }

  return { authorized: true, permission: relation.permessi_piano };
}
