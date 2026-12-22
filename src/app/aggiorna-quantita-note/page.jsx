import { redirect } from 'next/navigation';

// This legacy test page contained hard-coded user and medicine UUIDs and sent
// a payload that no longer matched the authenticated cabinet API. Keep the
// old URL working without exposing or using those development identifiers.
export default function LegacyQuantityPage() {
  redirect('/Pages/Armadietto');
}
