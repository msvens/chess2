<script lang="ts">
	import { Notice } from '@msvens/mellow-ui';
	/**
	 * Everyone a player has faced: their record by colour, and every game.
	 * Ports `components/player/OpponentsTab.tsx`.
	 *
	 * All the arithmetic is the SDK's — `calculateStatsByColor`, `gamesToDisplayFormat`,
	 * and the time control of each group, which the server asks `filterGamesByTimeControl`
	 * for (`gamesByTimeControl` reads its answer). What is left here is the filter, the
	 * counts beside each option, and knowing when opponent names have arrived.
	 *
	 * The React version's six memos exist to re-read a `useRef` cache through a
	 * deliberately unstable context object. None of that survives: `playerCache`
	 * is a module singleton over a `SvelteMap`, so the names appear as they land.
	 */
	import TimeControlFilter, { type GameTimeControl } from './TimeControlFilter.svelte';
	import OpponentGamesTable from './OpponentGamesTable.svelte';
	import OpponentPieCharts from './OpponentPieCharts/OpponentPieCharts.svelte';
	import {
		calculateStatsByColor,
		gamesToDisplayFormat,
		type ColorStats,
		type TournamentDto
	} from '$lib/api';
	import { gamesByTimeControl, withTournaments } from '$lib/player/participations';
	import { getPlayerProfileState } from '$lib/stores/playerProfile.svelte';
	import { language } from '$lib/stores/language.svelte';
	import { getTranslation } from '$lib/translations';

	const profile = getPlayerProfileState();

	let t = $derived(getTranslation(language.current));
	let ot = $derived(t.pages.playerDetail.opponentsTab);

	let selected = $state<GameTimeControl>('all');

	let counts = $derived({
		all: profile.games.length,
		standard: gamesByTimeControl(profile.games, profile.groups, 'standard').length,
		rapid: gamesByTimeControl(profile.games, profile.groups, 'rapid').length,
		blitz: gamesByTimeControl(profile.games, profile.groups, 'blitz').length,
		unrated: gamesByTimeControl(profile.games, profile.groups, 'unrated').length
	});

	let filtered = $derived(gamesByTimeControl(profile.games, profile.groups, selected));

	const NO_STATS: ColorStats = { wins: 0, draws: 0, losses: 0 };
	/** The browser has summaries, not tournaments: `withTournaments` fills the names in. */
	const NO_TOURNAMENTS = new Map<number, TournamentDto>();

	/** Recomputed per filter — the charts follow the time control, as they did. */
	let stats = $derived(
		profile.memberId === null
			? { all: NO_STATS, white: NO_STATS, black: NO_STATS }
			: calculateStatsByColor(filtered, profile.memberId)
	);

	/**
	 * Games ready to render.
	 *
	 * `gamesToDisplayFormat` is told whether names are still coming so it can say
	 * "retrieving" rather than "unknown" — the difference between "we have not
	 * asked yet" and "the API has no record".
	 */
	let displayGames = $derived(
		profile.memberId === null
			? []
			: withTournaments(
					gamesToDisplayFormat(
						filtered,
						profile.memberId,
						profile.playerMap,
						NO_TOURNAMENTS,
						profile.currentPlayerName,
						profile.opponentsLoading(filtered),
						ot.table.retrieving,
						ot.table.unknown
					),
					profile.groups
				)
	);
</script>

{#if profile.gamesLoading}
	<Notice variant="line" class="py-12 text-lg">{ot.loading}</Notice>
{:else if profile.gamesFailed}
	<Notice variant="line" class="py-12">{t.pages.playerDetail.tournamentHistory.error}</Notice>
{:else if profile.games.length === 0}
	<Notice variant="line" class="py-12 text-lg">{ot.noOpponents}</Notice>
{:else}
	<div class="space-y-6">
		<div class="flex justify-start">
			<TimeControlFilter
				{selected}
				onSelect={(value) => {
					if (value !== 'mixed') selected = value;
				}}
				{counts}
			/>
		</div>

		<OpponentPieCharts all={stats.all} white={stats.white} black={stats.black} />

		<OpponentGamesTable games={displayGames} />
	</div>
{/if}
