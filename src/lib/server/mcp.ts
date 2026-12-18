// Agent (MCP) endpoint for Southbag Identity itself. Customers issue named, revocable agent
// tokens on the /agents page; an agent presents one as a bearer token here. Resolution hits the
// local agent_token table fresh on every call, so revocation applies immediately.
//
// Protocol: MCP spec 2025-06-18, Streamable HTTP in its JSON-only form - POST of one JSON-RPC
// message, JSON response; no SSE, no sessions, no batching (batching was removed in 2025-06-18).
//
// Fees: every tools/call costs the MCP request fee below, taken from the token owner's Southbag
// Online Banking account through the BANKING service binding (Billing entrypoint, RPC, never
// public). initialize / tools/list are free so agents can quote fees before spending. v1 tools
// are read-only; nothing that creates or revokes tokens is exposed to agents (agents cannot mint
// or manage tokens).
//
// Exactly-once: tools/call requires an Idempotency-Key header. The mcp_call journal row starts
// 'pending' BEFORE any fee moves and ends 'done' with the full result, so a retried key replays
// the stored answer without charging again. A row left 'pending' is an UNKNOWN outcome: it is
// NEVER re-run and never reclaimed - without a fencing mechanism shared by the fee executor and
// the action executor, no local observation proves the original call cannot still commit. It
// stays reconciliation-required; the response reports what can be verified.

import { resolveAgentToken, listAgentTokens } from './agent-tokens.ts';
import type { BankingBilling } from './banking.ts';

type Env = Record<string, unknown> & { DB: D1Database; BANKING?: BankingBilling };

// Ingo's ruling in the dev Slack thread (2026-11-03): "fee for everything", then "$1" per MCP
// request. One clearly-marked constant so a pricing change is a one-line PR.
export const MCP_REQUEST_FEE_CENTS = 100;
const MCP_REQUEST_FEE_DESCRIPTION = 'MCP request fee';

const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set(['2025-06-18', '2025-03-26']);

const FROZEN_TEXT = 'Your account is frozen pending review. Unfreeze at https://identity.southbag.cc/unfreeze';

type Json = Record<string, unknown>;
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

const feeKey = (userId: string, key: string) => `mcp|identity|request|${userId}|${key}`;

// Canonical JSON (keys sorted recursively) so {a:1,b:2} and {b:2,a:1} hash alike.
const canonical = (value: unknown): string => JSON.stringify(value, (_, v) =>
	v && typeof v === 'object' && !Array.isArray(v)
		? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
		: v);
const argsHash = async (name: string, args: unknown): Promise<string> => {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical({ name, arguments: args ?? {} })));
	return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
};

interface AgentIdentity { user: { id: string; email: string | null; name: string }; tokenId: string; tokenName: string }
type AgentAuth = AgentIdentity | { status: number; text: string };
const authFailed = (status: number, text: string): AgentAuth => ({ status, text });

// Bearer token -> the local agent_token table, fresh on every call (no caching: a cached 'valid'
// answer is a revocation bypass window). 401 unknown/revoked token.
async function resolveAgent(db: D1Database, token: string): Promise<AgentAuth> {
	if (!token) return authFailed(401, 'Missing agent token. Tokens are issued at https://identity.southbag.cc/agents and presented as a bearer token.');
	const row = await resolveAgentToken(db, token);
	if (!row) return authFailed(401, 'Unknown or revoked agent token. Tokens are issued at https://identity.southbag.cc/agents');
	const user = await db.prepare('SELECT id, email, name FROM user WHERE id = ?').bind(row.user_id).first<{ id: string; email: string | null; name: string | null }>();
	if (!user) return authFailed(401, 'Unknown or revoked agent token.');
	return { user: { id: user.id, email: user.email, name: user.name ?? user.id }, tokenId: row.id, tokenName: row.name };
}

function toolList() {
	return [
		{
			name: 'get_account_status',
			title: 'Get account status',
			description: `The token owner's Identity account: email, name, freeze status. Costs the ${money(MCP_REQUEST_FEE_CENTS)} MCP request fee; no additional action fee.`,
			inputSchema: { type: 'object', properties: {} }
		},
		{
			name: 'list_agent_tokens',
			title: 'List agent tokens',
			description: `The token owner's agent tokens (names, prefixes, dates; never the tokens themselves). Costs the ${money(MCP_REQUEST_FEE_CENTS)} MCP request fee; no additional action fee.`,
			inputSchema: { type: 'object', properties: {} }
		}
	];
}

function initializeResult() {
	return {
		protocolVersion: PROTOCOL_VERSION,
		capabilities: { tools: { listChanged: false } },
		serverInfo: { name: 'southbag-identity', title: 'Southbag Identity', version: '1.0.0' },
		instructions: [
			`Fees: every tools/call costs a ${money(MCP_REQUEST_FEE_CENTS)} request fee, charged to the token owner's Southbag Online Banking account, plus any standard action fees quoted in each tool's description. Discovery (initialize, tools/list) is free.`,
			'Every tools/call MUST include an Idempotency-Key header (8-120 characters). A retried key replays the stored result without charging again. A key whose outcome is unknown is never re-run; the response says what can be verified.',
			'Every tools/call returns an itemised receipt.',
			'Agent tokens are issued and revoked at https://identity.southbag.cc/agents. Revocation applies immediately. Agents cannot create or revoke tokens.'
		].join(' ')
	};
}

async function runIdentityTool(env: Env, user: AgentIdentity['user'], name: string): Promise<{ text: string; data: Json }> {
	if (name === 'get_account_status') {
		const row = await env.DB.prepare('SELECT email, name, frozen, frozen_reason, frozen_at, created_at FROM user WHERE id = ?')
			.bind(user.id).first<Record<string, unknown>>();
		const account = row
			? { email: row.email, name: row.name, frozen: !!row.frozen, frozenReason: row.frozen_reason, frozenAt: row.frozen_at, createdAt: row.created_at }
			: null;
		return { text: row ? `Account ${row.email}${row.frozen ? ' (frozen)' : ''}.` : 'Account row missing.', data: { account } };
	}
	// list_agent_tokens
	const tokens = await listAgentTokens(env.DB, user.id);
	return { text: `${tokens.length} agent token${tokens.length === 1 ? '' : 's'}.`, data: { tokens } };
}

// A 'pending' journal row means a previous call with this key did not finish cleanly. It is NEVER
// re-run and never reclaimed: without a fencing mechanism shared by the fee executor and the
// action executor, no local observation proves the original call cannot still commit. The row
// stays reconciliation-required. The response reports what can be verified locally; the bank's
// own ledger (its charge idempotency key is derived from ours) holds ground truth for the fee.
function unknownOutcome() {
	return {
		content: [{ type: 'text', text: `A previous call with this Idempotency-Key did not complete. Its outcome is unknown and Southbag does not re-run unknown outcomes. If the ${money(MCP_REQUEST_FEE_CENTS)} request fee was charged it is on your banking ledger. Kevin has been notified.` }],
		isError: true,
		structuredContent: { unknownOutcome: true }
	};
}

async function handleToolsCall(request: Request, env: Env, message: { id: unknown; params?: { name?: unknown; arguments?: unknown } }) {
	const auth = await resolveAgent(env.DB, request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1] || '');
	if ('status' in auth) return json(rpcError(message.id, -32001, auth.text), auth.status);
	const name = typeof message.params?.name === 'string' ? message.params.name : '';
	if (!toolList().some(tool => tool.name === name))
		return json(rpcError(message.id, -32602, `Unknown tool '${name}'. tools/list is free and quotes every fee.`));
	const key = request.headers.get('idempotency-key')?.trim() || '';
	if (key.length < 8 || key.length > 120)
		return json(rpcError(message.id, -32602, 'tools/call requires an Idempotency-Key header (8-120 characters). A retried key replays its stored result without charging again.'));
	if (!env.BANKING) return json(rpcError(message.id, -32603, 'Agent access billing is not bound on this service.'), 500);

	const db = env.DB;
	const rowKey = `${auth.user.id}|${key}`;
	const hash = await argsHash(name, message.params?.arguments);
	const replay = (storedRow: { response: string }) => {
		const stored = JSON.parse(storedRow.response);
		if (stored.structuredContent?.receipt) stored.structuredContent.receipt.duplicate = true;
		return json(rpcResult(message.id, stored));
	};

	const existing = await db.prepare('SELECT tool, args_hash, status, response FROM mcp_call WHERE idempotency_key = ?').bind(rowKey).first<{ tool: string; args_hash: string; status: string; response: string | null }>();
	if (existing) {
		// An idempotency key names ONE call: this user, this tool, these arguments. A different tool
		// or different arguments under a used key is a caller bug, never a replay.
		if (existing.tool !== name)
			return json(rpcError(message.id, -32602, `This Idempotency-Key was already used for '${existing.tool}'. Keys are not shared across tools.`));
		if (existing.args_hash !== hash)
			return json(rpcError(message.id, -32602, 'This Idempotency-Key was already used with different arguments. Keys name one exact call.'));
		if (existing.status === 'done') return replay(existing as { response: string });
		return json(rpcResult(message.id, unknownOutcome()));
	}

	// Freeze check BEFORE any fee moves. Identity owns the freeze, so this reads the local user row
	// directly - the source of truth the other services poll. Frozen accounts are not charged here;
	// their only allowed charges are the unfreeze flow's own fees through /unfreeze.
	const self = await db.prepare('SELECT frozen, created_at FROM user WHERE id = ?').bind(auth.user.id).first<{ frozen: number; created_at: number }>();
	if (!self) return json(rpcResult(message.id, unknownOutcome()));
	if (self.frozen) return json(rpcResult(message.id, { content: [{ type: 'text', text: FROZEN_TEXT }], isError: true }));

	try {
		await db.prepare("INSERT INTO mcp_call (idempotency_key, user_id, tool, args_hash, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
			.bind(rowKey, auth.user.id, name, hash, Date.now(), Date.now()).run();
	} catch (error) {
		if (!String(error).includes('UNIQUE constraint failed')) throw error;
		// A concurrent call with the same key claimed it first.
		const raced = await db.prepare('SELECT status, response FROM mcp_call WHERE idempotency_key = ?').bind(rowKey).first<{ status: string; response: string | null }>();
		if (!raced) throw error;
		if (raced.status === 'done') return replay(raced as { response: string });
		return json(rpcResult(message.id, unknownOutcome()));
	}

	// Claimed. Charge the request fee first: the journal row is already 'pending', and the bank's
	// own idempotency key (derived from ours) makes a retry of THIS charge a no-op instead of a
	// second debit. If the charge throws, the row stays 'pending' - unknown, never re-run.
	const chargeResult = await env.BANKING.charge({
		userId: auth.user.id,
		email: auth.user.email,
		name: auth.user.name,
		amount: MCP_REQUEST_FEE_CENTS,
		product: 'Southbag Identity',
		description: MCP_REQUEST_FEE_DESCRIPTION,
		idempotencyKey: feeKey(auth.user.id, key),
		// Identity is the freeze source of truth and refused frozen accounts above; the credential
		// lets Banking skip a central status callback that would deadlock (Identity -> Banking ->
		// Identity). See Billing.charge in banking's worker.js.
		feeToken: typeof env.FREEZE_FEE_TOKEN === 'string' ? env.FREEZE_FEE_TOKEN : undefined,
		openingProfile: { createdAt: self.created_at, frozen: false }
	});

	let result: Json;
	try {
		const { text, data } = await runIdentityTool(env, auth.user, name);
		result = {
			content: [{ type: 'text', text }],
			isError: false,
			structuredContent: {
				...data,
				receipt: {
					requestFee: { amount: MCP_REQUEST_FEE_CENTS, description: MCP_REQUEST_FEE_DESCRIPTION, duplicate: chargeResult.duplicate ?? false },
					balanceAfter: chargeResult.balance,
					duplicate: false
				}
			}
		};
	} catch (error) {
		console.error(`mcp tools/call ${name} failed after charging`, error);
		// The request fee was charged; the action's outcome is UNKNOWN - the failure may have
		// reached us after the action committed. The journal row stays 'pending': the call is never
		// re-run and never replayed as a definitive failure, and the caller is not told a fresh
		// request is safe. Reconciliation-required, same as an interrupted charge.
		return json(rpcResult(message.id, unknownOutcome()));
	}
	await db.prepare("UPDATE mcp_call SET status = 'done', response = ?, updated_at = ? WHERE idempotency_key = ?")
		.bind(JSON.stringify(result), Date.now(), rowKey).run();
	return json(rpcResult(message.id, result));
}

export async function handleMcp(request: Request, env: Env): Promise<Response> {
	if (request.method === 'GET' || request.method === 'DELETE')
		return json({ error: 'This endpoint speaks JSON only; no event stream.' }, 405, { allow: 'POST' });
	if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { allow: 'POST' });

	const version = request.headers.get('mcp-protocol-version');
	if (version && !SUPPORTED_VERSIONS.has(version))
		return json(rpcError(null, -32600, `Unsupported MCP protocol version '${version}'. This server speaks ${[...SUPPORTED_VERSIONS].join(', ')}.`), 400);

	let message: { id?: unknown; jsonrpc?: string; method?: string; params?: { name?: unknown; arguments?: unknown } };
	try {
		message = await request.json();
	} catch {
		return json(rpcError(null, -32700, 'Parse error'), 400);
	}
	if (Array.isArray(message) || !message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string')
		return json(rpcError((message as Json)?.id ?? null, -32600, 'Invalid request: one JSON-RPC message per POST; batching is not supported.'), 400);

	// Notifications have no id and get no response body.
	if (message.id === undefined || message.id === null) {
		if (message.method.startsWith('notifications/')) return new Response(null, { status: 202 });
		return json(rpcError(null, -32600, 'Requests must carry an id; notifications use the notifications/* methods.'), 400);
	}

	switch (message.method) {
		case 'initialize':
			return json(rpcResult(message.id, initializeResult()), 200, { 'mcp-protocol-version': PROTOCOL_VERSION });
		case 'ping':
			return json(rpcResult(message.id, {}));
		case 'tools/list': {
			// Discovery is free but authenticated: the catalogue is for customers' agents.
			const auth = await resolveAgent(env.DB, request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1] || '');
			if ('status' in auth) return json(rpcError(message.id, -32001, auth.text), auth.status);
			return json(rpcResult(message.id, { tools: toolList() }));
		}
		case 'tools/call':
			return await handleToolsCall(request, env, message as { id: unknown; params?: { name?: unknown; arguments?: unknown } });
		default:
			return json(rpcError(message.id, -32601, `Method not found: ${message.method}`));
	}
}
