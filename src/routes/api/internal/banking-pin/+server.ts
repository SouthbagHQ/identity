import { json, type RequestHandler } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { authenticateInternal } from '$lib/server/internal-api';
import { hasPin, verifyPin } from '$lib/server/pin';

export const POST: RequestHandler = async event => {
	const auth = await authenticateInternal(event);
	if (auth instanceof Response) return auth;
	const answer = (status: string, code = 200) => json({ status }, { status: code, headers: { 'cache-control': 'no-store' } });
	if (auth.actor !== 'southbag-online-banking') return answer('forbidden', 403);
	const input = (await event.request.json().catch(() => null)) as {userId?: unknown; pin?: unknown} | null;
	if (typeof input?.userId !== 'string' || !input.userId) return answer('invalid', 400);
	const db = event.platform!.env;
	const user = await db.DB.prepare('SELECT frozen FROM user WHERE id = ?').bind(input.userId).first<{frozen:number}>();
	if (!user || user.frozen === 1) return answer('frozen', 423);
	if (input.pin === undefined) return answer(await hasPin(db.DB, input.userId) ? 'required' : 'setup');
	return answer(await verifyPin(db.DB, env.BETTER_AUTH_SECRET, input.userId, input.pin));
};
