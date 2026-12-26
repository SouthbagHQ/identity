import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { enrollPin, hasPin, verifyPin, grantPinSession, passedPin, pinContinue } from '../src/lib/server/pin.ts';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE identity_pins(user_id TEXT PRIMARY KEY, verifier TEXT NOT NULL, salt TEXT NOT NULL, failure_count INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE TABLE identity_pin_sessions(session_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);`);
  const db = {
    prepare(sql) { return { bind(...args) { return {
      first: async () => sqlite.prepare(sql).get(...args),
      run: async () => ({ meta: sqlite.prepare(sql).run(...args) }),
    }; } }; },
    batch: statements => Promise.all(statements.map(s => s.run())),
  };
  return { db, sqlite };
}
const secret = 'unit-test-only';
test('one ASCII digit including zero; first setup wins; account verifier not plaintext', async () => {
  const { db, sqlite } = fixture();
  assert.equal(await verifyPin(db, secret, 'acct', '0'), 'setup');
  for (const bad of [0, '', '00', '５', '0\n']) assert.equal(await enrollPin(db, secret, 'acct', bad), false);
  assert.equal(await enrollPin(db, secret, 'acct', '0'), true);
  assert.equal(await enrollPin(db, secret, 'acct', '1'), false);
  assert.equal(await hasPin(db, 'acct'), true);
  assert.notEqual(sqlite.prepare('SELECT verifier FROM identity_pins').get().verifier, '0');
  assert.equal(await verifyPin(db, secret, 'acct', '0'), 'verified');
});
test('attempt count is account-scoped and expires; no session reuse for a new login', async () => {
  const { db } = fixture();
  await enrollPin(db, secret, 'a', '9');
  const now = Date.now();
  assert.deepEqual((await Promise.all(Array.from({length: 9}, () => verifyPin(db, secret, 'a', '0', now)))).sort(), ['invalid','invalid',...Array(7).fill('locked')]);
  assert.equal(await verifyPin(db, secret, 'a', '9', now), 'locked');
  assert.equal(await verifyPin(db, secret, 'a', '9', now + 600001), 'verified');
  const session = { id: 's1', userId: 'a', expiresAt: new Date(now + 3600000) };
  await grantPinSession(db, session);
  assert.equal(await passedPin(db, session), true);
  assert.equal(await passedPin(db, {...session, id:'s2'}), false);
  assert.equal(await passedPin(db, {...session, userId:'b'}), false);
  assert.equal(pinContinue('//elsewhere.test'), '/home');
  assert.equal(pinContinue('/api/auth/oauth2/authorize?client_id=test'), '/api/auth/oauth2/authorize?client_id=test');
});
