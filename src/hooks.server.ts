import { json, redirect, type Handle, type RequestEvent } from '@sveltejs/kit';
import { building } from '$app/environment';
import { createAuth } from '$lib/server/auth';
import { corsHeaders, withCors } from '$lib/server/cors';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { configurePile } from '$lib/server/palantir';
import { passedPin, pinChallenge } from '$lib/server/pin';

const SOCIAL_CALLBACK = 'https://social.southbag.cc/auth/callback';
const dashboard = /^\/(home|account|agents|developer|security|southbag-id|unfreeze)(?:\/|$)/;

async function isSocialOAuth(event: RequestEvent) {
	const path = event.url.pathname;
	let query = event.url.searchParams;
	if (path.startsWith('/api/auth/') && event.request.method === 'POST') {
		if (!event.request.headers.get('content-type')?.includes('application/json')) return false;
		const body = (await event.request.clone().json().catch(() => null)) as {oauth_query?: unknown} | null;
		query = new URLSearchParams(typeof body?.oauth_query === 'string' ? body.oauth_query : '');
	}
	const clientId = query.get('client_id');
	if (!clientId || query.get('redirect_uri') !== SOCIAL_CALLBACK) return false;
	const client = await event.platform!.env.DB.prepare('SELECT redirect_uris, name, disabled FROM oauth_client WHERE client_id = ?')
		.bind(clientId).first<{redirect_uris:string; name:string; disabled:number}>();
	if (!client || client.disabled || client.name !== 'Southbag Social') return false;
	try {
		const allowed = JSON.parse(client.redirect_uris);
		return Array.isArray(allowed) && allowed.length === 1 && allowed[0] === SOCIAL_CALLBACK;
	} catch { return false; }
}

const handleBetterAuth: Handle = async ({ event, resolve }) => {
	configurePile(event.platform?.env?.PILE_INGEST_TOKEN);
	if (!event.platform?.env?.DB) throw new Error('D1 binding "DB" not found - are you running with wrangler?');

	event.locals.auth = createAuth(event.platform.env.DB);

	const { auth } = event.locals;
	const session = await auth.api.getSession({ headers: event.request.headers });

	if (session) {
		event.locals.session = session.session;
		event.locals.user = session.user;
	}

	const path = event.url.pathname;
	if (path.startsWith('/api/auth/') || path === '/consent' || path === '/login') {
		event.locals.socialOAuth = await isSocialOAuth(event);
	}
	if (session && (dashboard.test(path) || (path === '/consent' && !event.locals.socialOAuth))) {
		if (!(await passedPin(event.platform.env.DB, session.session))) {
			const next = path === '/consent' ? `/api/auth/oauth2/authorize${event.url.search}` : '/home';
			redirect(303, pinChallenge(next));
		}
	}

	if (path.startsWith('/api/auth/')) {
		const origin = event.request.headers.get('origin');

		if (event.request.method === 'OPTIONS') {
			return new Response(null, {
				status: 204,
				headers: corsHeaders(
					origin,
					event.request.headers.get('access-control-request-headers'),
				),
			});
		}

		if (session && /^\/api\/auth\/(token|update-user|change-password|delete-user|two-factor\/(enable|disable)|southbag-id(?:\/|$))/.test(path)
			&& !(await passedPin(event.platform.env.DB, session.session))) {
			return withCors(json({ code: 'PIN_REQUIRED', message: 'Complete the Southbag PIN prompt first.' }, { status: 403 }), origin);
		}
		return withCors(await auth.handler(event.request), origin);
	}

	return svelteKitHandler({ event, resolve, auth, building });
};

export const handle: Handle = handleBetterAuth;
