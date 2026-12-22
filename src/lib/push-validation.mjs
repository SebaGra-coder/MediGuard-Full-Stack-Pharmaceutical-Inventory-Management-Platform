const ALLOWED_PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com'
]);

export function isValidSubscription(subscription) {
  if (
    !subscription ||
    typeof subscription.endpoint !== 'string' ||
    subscription.endpoint.length > 2048 ||
    !subscription.keys ||
    typeof subscription.keys.p256dh !== 'string' ||
    typeof subscription.keys.auth !== 'string'
  ) return false;

  try {
    const endpoint = new URL(subscription.endpoint);
    const host = endpoint.hostname.toLowerCase();
    const knownPushProvider = ALLOWED_PUSH_HOSTS.has(host) || host.endsWith('.notify.windows.com');

    // Only accept standard HTTPS endpoints from known browser push services.
    // This prevents arbitrary user-supplied URLs from becoming server-side requests.
    return endpoint.protocol === 'https:' &&
      !endpoint.username &&
      !endpoint.password &&
      (!endpoint.port || endpoint.port === '443') &&
      knownPushProvider;
  } catch {
    return false;
  }
}
