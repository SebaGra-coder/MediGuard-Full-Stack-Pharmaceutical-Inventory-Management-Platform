import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidSubscription } from '../src/lib/push-validation.mjs';

const keys = { p256dh: 'public-key', auth: 'auth-secret' };

for (const endpoint of [
  'https://fcm.googleapis.com/fcm/send/test-endpoint',
  'https://updates.push.services.mozilla.com/wpush/v2/test-endpoint',
  'https://web.push.apple.com/test-endpoint',
  'https://wns2-example.notify.windows.com/w/?token=test'
]) {
  test(`accetta endpoint push browser HTTPS: ${new URL(endpoint).hostname}`, () => {
    assert.equal(isValidSubscription({ endpoint, keys }), true);
  });
}

test('rifiuta URL non HTTPS e host arbitrari', () => {
  assert.equal(isValidSubscription({ endpoint: 'http://fcm.googleapis.com/test', keys }), false);
  assert.equal(isValidSubscription({ endpoint: 'https://example.com/collect', keys }), false);
});

test('rifiuta endpoint con credenziali o porte non standard', () => {
  assert.equal(isValidSubscription({ endpoint: 'https://user:pass@fcm.googleapis.com/test', keys }), false);
  assert.equal(isValidSubscription({ endpoint: 'https://fcm.googleapis.com:8443/test', keys }), false);
});

test('rifiuta sottoscrizioni malformate e payload incompleti', () => {
  assert.equal(isValidSubscription(null), false);
  assert.equal(isValidSubscription({ endpoint: 'https://fcm.googleapis.com/test' }), false);
  assert.equal(isValidSubscription({ endpoint: 'not-a-url', keys }), false);
});
