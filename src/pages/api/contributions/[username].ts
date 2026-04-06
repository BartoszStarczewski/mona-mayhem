import type { APIRoute } from 'astro';

export const prerender = false;

const USERNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_SIZE = 1000;
const FETCH_TIMEOUT_MS = 5000;

interface CacheEntry {
	data: unknown;
	ts: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

function evictOldest(): void {
	// Map iteration order is insertion order. Since entries are only added once per
	// key and timestamps are monotonically increasing, the first entry is always the
	// oldest — making this O(1) without a separate data structure.
	const oldest = cache.keys().next().value;
	if (oldest !== undefined) {
		cache.delete(oldest);
	}
}

function jsonResponse(body: unknown, status: number, cacheControl: string): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': cacheControl,
		},
	});
}

async function fetchContributions(username: string): Promise<unknown> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	try {
		const res = await fetch(`https://github.com/${username}.contribs`, {
			signal: controller.signal,
			headers: { Accept: 'application/json' },
		});
		if (!res.ok) {
			return { error: `GitHub returned ${res.status}` };
		}
		return await res.json();
	} finally {
		clearTimeout(timer);
	}
}

export const GET: APIRoute = async ({ params }) => {
	const username = params.username ?? '';

	if (!USERNAME_RE.test(username)) {
		return jsonResponse({ error: 'Invalid username' }, 400, 'no-store');
	}

	const now = Date.now();
	const cached = cache.get(username);
	if (cached) {
		if (now - cached.ts < CACHE_TTL_MS) {
			return jsonResponse(cached.data, 200, 'public, max-age=300');
		}
		cache.delete(username);
	}

	let promise = inFlight.get(username);
	if (!promise) {
		promise = fetchContributions(username).finally(() => inFlight.delete(username));
		inFlight.set(username, promise);
	}

	let data: unknown;
	try {
		data = await promise;
	} catch {
		return jsonResponse({ error: 'Failed to fetch contributions' }, 502, 'no-store');
	}

	if (typeof data === 'object' && data !== null && 'error' in data) {
		return jsonResponse(data, 502, 'no-store');
	}

	if (cache.size >= CACHE_MAX_SIZE) {
		evictOldest();
	}
	cache.set(username, { data, ts: now });

	return jsonResponse(data, 200, 'public, max-age=300');
};
