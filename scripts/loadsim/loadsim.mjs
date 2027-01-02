// Simulates visitors against a running chess2 server, sending the calls the pages send.
// Usage: node scripts/loadsim/loadsim.mjs <baseUrl> scripts/loadsim/targets.json <label>
// Every SSF call goes through the server's proxy; a cold run costs SSF about a thousand calls.
import { readFileSync, writeFileSync } from 'node:fs';

const [base, targetsFile, label] = process.argv.slice(2);
const API = `${base}/api/chess/v1`;
const OWN = `${base}/api/v1`;
const { players } = JSON.parse(readFileSync(targetsFile, 'utf8'));
const GROUPS = [
	{ tournament: 7271, group: 19416 },
	{ tournament: 7132, group: 19203 },
	{ tournament: 7057, group: 19044 }
];
const USERS = 20;
const PROFILES_PER_USER = 5;
const MONTH = '2027-01-01';

const requests = []; // { ms, cache, status, what }
const pages = []; // { kind, ms }

async function call(path, body, root = API) {
	const start = performance.now();
	const res = await fetch(`${root}${path}`, {
		method: body ? 'POST' : 'GET',
		headers: { 'content-type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined
	});
	const text = await res.text();
	requests.push({
		ms: performance.now() - start,
		cache: res.headers.get('x-cache') ?? '-',
		status: res.status,
		what: body
			? 'POST /player/list/'
			: `${root === OWN ? '/api/v1' : ''}${path.replace(/\d+/g, '{n}')}`
	});
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function months(count) {
	const out = [];
	for (let i = 0; i < count; i++) {
		const d = new Date(Date.UTC(2027, 0 - i, 1));
		out.push(d.toISOString().slice(0, 10));
	}
	return out;
}

class Session {
	players = new Set(); // `${id}@${date}`
	groups = new Set();

	async playerBatch(pairs) {
		const todo = pairs.filter((p) => p.id > 0 && !this.players.has(`${p.id}@${p.date}`));
		const unique = [...new Map(todo.map((p) => [`${p.id}@${p.date}`, p])).values()];
		unique.forEach((p) => this.players.add(`${p.id}@${p.date}`));
		if (unique.length === 0) return;
		if (unique.length === 1) return call(`/player/${unique[0].id}/date/${unique[0].date}`);
		for (let i = 0; i < unique.length; i += 1000)
			await call('/player/list/', unique.slice(i, i + 1000));
	}

	async profile(id) {
		const history = call(
			'/player/list/',
			months(12).map((date) => ({ id, date }))
		);
		await this.playerBatch([{ id, date: MONTH }]);
		// The tournament history is one call to chess2's own endpoint, which reads the games,
		// the entries and every group's tournament on the server.
		const tournaments = call(`/players/${id}/tournaments`, undefined, OWN);
		const games = await call(`/tournamentresults/game/memberid/${id}`);
		await tournaments;
		const opponents = (games ?? []).map((g) => (g.whiteId === id ? g.blackId : g.whiteId));
		await this.playerBatch(opponents.filter((o) => o !== id).map((o) => ({ id: o, date: MONTH })));
		await history;
	}

	async groupPage({ tournament, group }) {
		await call(`/tournament/tournament/id/${tournament}`);
		this.groups.add(group);
		const [, rounds] = await Promise.all([
			call(`/tournamentresults/table/id/${group}`),
			call(`/tournamentresults/roundresults/id/${group}`)
		]);
		const last = Math.max(...(rounds ?? []).map((r) => r.roundNr));
		const round = (rounds ?? []).filter((r) => r.roundNr === last);
		const date = `${(round[0]?.date ?? MONTH).slice(0, 7)}-01`;
		await this.playerBatch(round.flatMap((r) => [r.homeId, r.awayId]).map((id) => ({ id, date })));
	}
}

const pause = () => new Promise((r) => setTimeout(r, 500 + Math.random() * 1500));
function shuffle(a) {
	return [...a].sort(() => Math.random() - 0.5);
}

async function visitor() {
	const session = new Session();
	const visits = shuffle([
		...GROUPS.map((g) => ['group', () => session.groupPage(g)]),
		...shuffle(players)
			.slice(0, PROFILES_PER_USER)
			.map((id) => ['profile', () => session.profile(id)])
	]);
	for (const [kind, run] of visits) {
		const start = performance.now();
		await run();
		pages.push({ kind, ms: performance.now() - start });
		await pause();
	}
}

const started = performance.now();
await Promise.all(Array.from({ length: USERS }, visitor));
const total = performance.now() - started;

const pct = (xs, p) => {
	const s = [...xs].sort((a, b) => a - b);
	return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0;
};
const fmt = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
const summary = (xs) =>
	`median ${fmt(pct(xs, 50))}, p95 ${fmt(pct(xs, 95))}, worst ${fmt(Math.max(...xs))}`;

console.log(`## ${label}: ${USERS} visitors, ${pages.length} page views in ${fmt(total)}`);
for (const kind of ['group', 'profile']) {
	console.log(`${kind} pages: ${summary(pages.filter((p) => p.kind === kind).map((p) => p.ms))}`);
}
const by = (c) => requests.filter((r) => r.cache === c);
console.log(
	`requests to our server: ${requests.length} (HIT ${by('HIT').length}, MISS ${by('MISS').length}, STALE ${by('STALE').length}, ARCHIVE ${by('ARCHIVE').length}, non-200 ${requests.filter((r) => r.status !== 200).length})`
);
for (const c of ['HIT', 'MISS'])
	if (by(c).length) console.log(`  ${c}: ${summary(by(c).map((r) => r.ms))}`);
writeFileSync(`${label}.requests.json`, JSON.stringify(requests));
