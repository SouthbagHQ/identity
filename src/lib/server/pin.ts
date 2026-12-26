const DIGIT = /^[0-9]$/;
const LOCK_MS = 10 * 60 * 1000;
const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
export const isPin = (input: unknown): input is string => typeof input === 'string' && input.length === 1 && DIGIT.test(input);

const keyFor = (secret: string | undefined) => {
	if (!secret) throw new Error('PIN verifier secret is not configured');
	return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
};
const data = (userId: string, salt: string, pin: string) => encoder.encode(JSON.stringify(['identity-pin-v1', userId, salt, pin]));
export const hasPin = async (db: D1Database, userId: string) => Boolean(await db.prepare('SELECT 1 FROM identity_pins WHERE user_id = ?').bind(userId).first());

export async function enrollPin(db: D1Database, secret: string | undefined, userId: string, pin: unknown) {
	if (!isPin(pin)) return false;
	const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
	const verifier = b64(new Uint8Array(await crypto.subtle.sign('HMAC', await keyFor(secret), data(userId, salt, pin))));
	const result = await db.prepare('INSERT INTO identity_pins (user_id, salt, verifier, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO NOTHING').bind(userId, salt, verifier, Date.now()).run();
	return result.meta.changes === 1;
}

export async function verifyPin(db: D1Database, secret: string | undefined, userId: string, pin: unknown, now = Date.now()) {
	if (!isPin(pin)) return 'invalid';
	const key = await keyFor(secret);
	// Atomically reserve an attempt for this Identity sub across all devices and callers.
	const row = await db.prepare(`UPDATE identity_pins SET
		failure_count = CASE WHEN locked_until > 0 THEN 1 ELSE failure_count + 1 END,
		locked_until = CASE WHEN locked_until = 0 AND failure_count >= 2 THEN ? ELSE 0 END
		WHERE user_id = ? AND locked_until <= ? RETURNING salt, verifier, locked_until`)
		.bind(now + LOCK_MS, userId, now).first<{salt:string; verifier:string; locked_until:number}>();
	if (!row) return await hasPin(db, userId) ? 'locked' : 'setup';
	const valid = await crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(row.verifier), x => x.charCodeAt(0)), data(userId, row.salt, pin));
	if (!valid) return row.locked_until ? 'locked' : 'invalid';
	await db.prepare('UPDATE identity_pins SET failure_count = 0, locked_until = 0 WHERE user_id = ?').bind(userId).run();
	return 'verified';
}

export async function grantPinSession(db: D1Database, session: {id: string; userId: string; expiresAt: Date}) {
	await db.batch([
		db.prepare('DELETE FROM identity_pin_sessions WHERE expires_at <= ?').bind(Date.now()),
		db.prepare('INSERT OR REPLACE INTO identity_pin_sessions (session_id, user_id, expires_at) VALUES (?, ?, ?)').bind(session.id, session.userId, session.expiresAt.getTime()),
	]);
}
export const passedPin = async (db: D1Database, session: {id: string; userId: string}) => Boolean(await db.prepare(
	'SELECT 1 FROM identity_pin_sessions WHERE session_id = ? AND user_id = ? AND expires_at > ?'
).bind(session.id, session.userId, Date.now()).first());

export function pinContinue(raw: string | null) {
	if (raw?.startsWith('/api/auth/oauth2/authorize?') && !/[\r\n]/.test(raw)) return raw;
	return '/home';
}
export const pinChallenge = (next: string) => `/pin?next=${encodeURIComponent(next)}`;
