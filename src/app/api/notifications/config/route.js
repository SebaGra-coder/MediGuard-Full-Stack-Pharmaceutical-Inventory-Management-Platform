import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// The VAPID public key is public by design. Returning it at runtime avoids
// baking deployment-specific keys into the client bundle during `next build`.
export async function GET() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '';
  const privateKeyConfigured = Boolean(process.env.VAPID_PRIVATE_KEY);
  const enabled = Boolean(publicKey && privateKeyConfigured);
  return NextResponse.json(
    { enabled, publicKey: enabled ? publicKey : null },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}
