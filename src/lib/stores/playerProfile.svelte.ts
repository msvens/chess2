/**
 * Everything the player profile needs, for one player.
 *
 * Replaces `players/[memberId]/layout.tsx` and the 16-field `PlayerContext` it
 * provided. Not a layout here: the route has no siblings — the four tabs are
 * client state, not routes — so this is created by the page and re-created when
 * the page does. That alone removes the React version's staleness bug, where
 * `tournamentsLoading` was never re-armed and player B briefly showed player A's
 * tournaments as final.
 *
 * Holds state and actions only — no `$effect`, no timers — so it can be tested by
 * instantiating it. The route calls `load()` when the id changes.
 */
import { getContext, setContext } from 'svelte';
import { ResultsService, formatPlayerName, type GameDto, type PlayerInfoDto } from '$lib/api';
import {
	opponentIds,
	playerMapFor,
	type GroupSummary,
	type PlayerTournaments,
	type TournamentParticipation
} from '$lib/player/participations';
import { playerCache } from './playerCache.svelte';

export type { TournamentParticipation };

/** The server's answer, or null when it had none (the history then shows as failed). */
async function fetchTournaments(memberId: number): Promise<PlayerTournaments | null> {
	try {
		const response = await fetch(`/api/v1/players/${memberId}/tournaments`);
		return response.ok ? ((await response.json()) as PlayerTournaments) : null;
	} catch {
		return null;
	}
}

/** Shared so a profile with no id does not allocate a map per read. */
const EMPTY_PLAYERS = new Map<number, PlayerInfoDto>();

export class PlayerProfileState {
	memberId = $state<number | null>(null);
	/** The route param was not a number. Distinct from "no such player". */
	invalidId = $state(false);

	player = $state<PlayerInfoDto | null>(null);
	playerLoading = $state(true);

	games = $state<GameDto[]>([]);
	gamesLoading = $state(true);
	/**
	 * A flag, not a message. The React version stored one of two English strings
	 * here and every reader only ever tested it for truthiness — the strings could
	 * not reach the screen, and could not be translated if they had.
	 */
	gamesFailed = $state(false);

	/** The history rows, built on the server from the player's games and entries. */
	tournaments = $state<TournamentParticipation[]>([]);
	/** What the games need to know about each group, in place of its tournament. */
	groups = $state<Record<number, GroupSummary>>({});
	tournamentsLoading = $state(true);
	/** The history endpoint gave no answer; like `gamesFailed`, a flag for the history's error line. */
	tournamentsFailed = $state(false);

	/** The opponent whose head-to-head tab is open, if any. */
	selectedOpponentId = $state<number | null>(null);
	selectedOpponentName = $state<string | null>(null);

	#results = new ResultsService();

	/**
	 * Guards against a slower earlier load finishing after a later one — clicking
	 * from one opponent's profile to another is exactly how that happens.
	 */
	#token = 0;

	// --- Derived ---

	get individualTournaments(): TournamentParticipation[] {
		return this.tournaments.filter((row) => !row.isTeam);
	}

	get teamTournaments(): TournamentParticipation[] {
		return this.tournaments.filter((row) => row.isTeam);
	}

	/** The players named by these games, as the SDK's display helper wants them. Reactive, because `playerCache.get` is. */
	#playerMap = $derived.by(() =>
		this.memberId === null
			? EMPTY_PLAYERS
			: playerMapFor(this.games, this.memberId, (id) => playerCache.get(id))
	);

	get playerMap(): Map<number, PlayerInfoDto> {
		return this.#playerMap;
	}

	/** Includes the FIDE title, as every name in the app does. */
	get currentPlayerName(): string {
		if (!this.player) return '';
		return formatPlayerName(this.player.firstName, this.player.lastName, this.player.elo?.title);
	}

	/**
	 * Whether any opponent of these games is still unfetched.
	 *
	 * `missing` — the API confirmed there is no record — counts as resolved, so a
	 * player it cannot answer for reads "unknown" rather than "retrieving" forever.
	 */
	opponentsLoading(games: readonly GameDto[]): boolean {
		if (this.memberId === null) return false;
		return opponentIds(games, this.memberId).some((id) => playerCache.status(id) === 'unfetched');
	}

	// --- Actions ---

	setSelectedOpponent(opponentId: number | null, name?: string): void {
		this.selectedOpponentId = opponentId;
		this.selectedOpponentName = name ?? null;
	}

	/**
	 * The player, then their games and tournament history side by side, then the opponents.
	 *
	 * Staged so the header can render before the 230-game payload arrives — a busy
	 * player's games run to 80 KB, because the endpoint ships full PGN. The history
	 * comes from chess2's own endpoint, which looks every group up on the server.
	 */
	async load(memberId: number): Promise<void> {
		const mine = ++this.#token;

		this.memberId = Number.isFinite(memberId) ? memberId : null;
		this.invalidId = !Number.isFinite(memberId);
		this.player = null;
		this.games = [];
		this.tournaments = [];
		this.groups = {};
		this.selectedOpponentId = null;
		this.selectedOpponentName = null;

		if (this.invalidId) {
			// Every flag cleared, or the page waits forever on a load that will
			// never come. The React version cleared only `gamesLoading` here, so a
			// non-numeric id showed "Loading player information..." permanently.
			this.playerLoading = false;
			this.gamesLoading = false;
			this.tournamentsLoading = false;
			return;
		}

		// Re-armed on every load, not just the first.
		this.playerLoading = true;
		this.gamesLoading = true;
		this.tournamentsLoading = true;
		this.gamesFailed = false;
		this.tournamentsFailed = false;

		await playerCache.fetchByDate(memberId, Date.now());
		if (mine !== this.#token) return;
		this.player = playerCache.get(memberId) ?? null;
		this.playerLoading = false;

		const history = fetchTournaments(memberId);
		const games = await this.#results.getMemberGames(memberId);
		if (mine !== this.#token) return;

		// Soft-fail: schack.se can NPE aggregating team results. The tabs that need
		// games show an error, the rest of the page still works.
		if (games.status === 200 && games.data) {
			this.games = games.data;
		} else {
			this.gamesFailed = true;
		}
		this.gamesLoading = false;

		const tournaments = await history;
		if (mine !== this.#token) return;
		this.tournamentsFailed = tournaments === null;
		this.tournaments = tournaments?.participations ?? [];
		this.groups = tournaments?.groups ?? {};
		this.tournamentsLoading = false;

		// Opponent names last: nothing above waits on them, and there can be well
		// over a hundred.
		const now = Date.now();
		await playerCache.fetchManyByDate(
			opponentIds(this.games, memberId).map((playerId) => ({ playerId, date: now }))
		);
	}
}

export const PLAYER_PROFILE_KEY = Symbol('player-profile');

export function setPlayerProfileState(state = new PlayerProfileState()): PlayerProfileState {
	setContext(PLAYER_PROFILE_KEY, state);
	return state;
}

export function getPlayerProfileState(): PlayerProfileState {
	return getContext<PlayerProfileState>(PLAYER_PROFILE_KEY);
}
