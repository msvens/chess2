import { playerTournaments } from '$lib/server/players/tournaments';
import { readSsf } from '$lib/server/ssf/read';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const memberId = Number(params.id);
	if (!Number.isInteger(memberId) || memberId <= 0) {
		return Response.json({ message: 'Expected a member id' }, { status: 400 });
	}
	const result = await playerTournaments(memberId, readSsf);
	if (!result)
		return Response.json({ message: "The player's games could not be read" }, { status: 502 });
	// Freshness is the SSF cache's business, as on /api/chess/v1.
	return Response.json(result, { headers: { 'cache-control': 'no-store' } });
};
