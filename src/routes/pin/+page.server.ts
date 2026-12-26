import { fail, redirect } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { enrollPin, grantPinSession, hasPin, isPin, passedPin, pinContinue, verifyPin } from '$lib/server/pin';
import { continueURL } from '$lib/server/oauth-continue';
import type { Actions, PageServerLoad } from './$types';

const destination = (url: URL) => url.searchParams.has('client_id')
	? continueURL(url.searchParams)
	: pinContinue(url.searchParams.get('next'));

export const csr = false;

export const load: PageServerLoad = async event => {
	const session = event.locals.session;
	if (!session) redirect(303, `/login${new URL(destination(event.url), event.url).search}`);
	event.setHeaders({ 'cache-control': 'private, no-store', 'content-security-policy': "script-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
	const db = event.platform!.env.DB;
	if (await passedPin(db, session)) redirect(303, destination(event.url));
	return { setup: !(await hasPin(db, session.userId)) };
};

export const actions: Actions = {
	default: async event => {
		const session = event.locals.session;
		if (!session) redirect(303, '/login');
		const db = event.platform!.env.DB;
		const input = await event.request.formData();
		const pin = input.get('pin');
		if (!isPin(pin)) return fail(400, { message: 'Enter exactly one digit.' });
		if (!(await hasPin(db, session.userId))) {
			if (input.get('confirm') !== pin) return fail(400, { message: 'The two entries did not match.' });
			if (!(await enrollPin(db, env.BETTER_AUTH_SECRET, session.userId, pin))) return fail(409, { message: 'A PIN was just set. Enter it to continue.' });
		} else {
			const status = await verifyPin(db, env.BETTER_AUTH_SECRET, session.userId, pin);
			if (status === 'locked') return fail(429, { message: 'Too many attempts. Try again in 10 minutes.' });
			if (status !== 'verified') return fail(403, { message: 'That PIN did not match.' });
		}
		await grantPinSession(db, session);
		redirect(303, destination(event.url));
	}
};
