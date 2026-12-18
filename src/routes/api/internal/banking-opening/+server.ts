import { json, type RequestHandler } from '@sveltejs/kit';
import { authenticateInternal } from '$lib/server/internal-api';

/** Banking only: eligibility data for a first account opening. No profile fields. */
export const GET: RequestHandler = async (event) => {
	const auth = await authenticateInternal(event);
	if (auth instanceof Response) return auth;
	if (auth.actor !== 'southbag-online-banking') return json({ error: 'forbidden' }, { status: 403 });
	const userId = event.url.searchParams.get('userId');
	if (!userId) return json({ error: 'userId is required' }, { status: 400 });
	const user = await event.platform!.env.DB.prepare('SELECT created_at, frozen FROM user WHERE id = ?')
		.bind(userId).first<{ created_at: number; frozen: number }>();
	if (!user) return json({ error: 'unknown_user' }, { status: 404 });
	return json({ createdAt: user.created_at, frozen: user.frozen === 1 }, { headers: { 'cache-control': 'no-store' } });
};
