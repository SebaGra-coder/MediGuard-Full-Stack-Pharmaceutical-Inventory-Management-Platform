import { timingSafeEqual } from 'node:crypto';

/**
 * Autentica i dispositivi fisici tramite una mappa server-side:
 * IOT_DEVICE_TOKENS_JSON={"<user-uuid>":["<station-secret>","<pendant-secret>"]}
 * Il client non può scegliere liberamente l'utente: l'identità deriva dal token.
 */
export function authenticateIoTDevice(request) {
  const rawConfig = process.env.IOT_DEVICE_TOKENS_JSON;
  const suppliedToken = request.headers.get('x-iot-device-token');

  if (!rawConfig || !suppliedToken || suppliedToken.length > 512) {
    return { ok: false, status: 401, error: 'Dispositivo non autenticato.' };
  }

  let tokenMap;
  try {
    tokenMap = JSON.parse(rawConfig);
  } catch {
    console.error('IOT_DEVICE_TOKENS_JSON non contiene JSON valido.');
    return { ok: false, status: 500, error: 'Configurazione dispositivi non valida.' };
  }

  if (!tokenMap || typeof tokenMap !== 'object' || Array.isArray(tokenMap)) {
    return { ok: false, status: 500, error: 'Configurazione dispositivi non valida.' };
  }

  const supplied = Buffer.from(suppliedToken, 'utf8');
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  for (const [userId, configuredTokens] of Object.entries(tokenMap)) {
    if (!uuidPattern.test(userId)) continue;
    const expectedTokens = Array.isArray(configuredTokens)
      ? configuredTokens
      : [configuredTokens];

    for (const expectedToken of expectedTokens) {
      if (typeof expectedToken !== 'string' || expectedToken.length < 32) continue;
      const expected = Buffer.from(expectedToken, 'utf8');
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) {
        return { ok: true, userId };
      }
    }
  }

  return { ok: false, status: 401, error: 'Credenziali dispositivo non valide.' };
}
