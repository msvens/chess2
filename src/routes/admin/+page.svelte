<script lang="ts">
	/**
	 * The admin's page: the SSF cache (and clearing it after a correction), when the club data was
	 * last refreshed, and the site theme. hooks.server.ts and every load/action check the admin.
	 */
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { Button, Card, Notice, RadioGroup, TextField } from '@msvens/mellow-ui';
	import { authClient } from '$lib/auth/client';
	import PageHead from '$lib/components/layout/PageHead.svelte';
	import PageLayout from '$lib/components/layout/PageLayout.svelte';
	import PageTitle from '$lib/components/layout/PageTitle.svelte';
	import { localeOf } from '$lib/i18n';
	import { SITE_THEMES } from '$lib/siteThemes';
	import { language } from '$lib/stores/language.svelte';
	import { getTranslation } from '$lib/translations';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let t = $derived(getTranslation(language.current).admin);
	let dateTime = $derived(
		new Intl.DateTimeFormat(localeOf(language.current), { dateStyle: 'medium', timeStyle: 'short' })
	);
	let theme = $derived(data.theme);

	function fill(template: string, values: Record<string, string | number>): string {
		return template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''));
	}

	function megabytes(bytes: number): string {
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}

	async function signOut() {
		await authClient.signOut();
		await goto('/');
	}
</script>

<PageHead title={t.title} noindex />

<PageLayout maxWidth="3xl">
	<PageTitle title={t.title} subtitle={fill(t.signedInAs, { email: data.email })} />
	<Button variant="outlined" compact onclick={signOut} class="mb-6">{t.signOut}</Button>

	<div class="space-y-6">
		<Card>
			<h2 class="text-lg font-semibold text-fg">{t.cache.title}</h2>
			<p class="mt-2 text-sm text-fg-muted">
				{fill(t.cache.summary, {
					entries: data.cache.entries,
					size: megabytes(data.cache.bytes),
					since: dateTime.format(new Date(data.cache.since))
				})}
			</p>
			<p class="text-sm text-fg-muted">
				{fill(t.cache.traffic, {
					hits: data.cache.hits,
					misses: data.cache.misses,
					stale: data.cache.stale,
					archived: data.cache.archived,
					calls: data.cache.upstreamCalls,
					errors: data.cache.upstreamErrorsLastHour
				})}
			</p>
			<p class="text-sm text-fg-muted">
				{fill(t.cache.queue, {
					limit: data.cache.concurrency,
					queued: data.cache.queuedLastHour,
					wait: data.cache.longestWaitLastHour
				})}
			</p>

			<div class="mt-4 flex flex-wrap items-end gap-3">
				<form method="POST" action="?/clearTournament" use:enhance class="flex items-end gap-2">
					<TextField label={t.cache.tournamentId} name="id" inputmode="numeric" class="w-36" />
					<Button type="submit" variant="outlined" compact>{t.cache.clearTournament}</Button>
				</form>
				<form method="POST" action="?/clearPlayer" use:enhance class="flex items-end gap-2">
					<TextField label={t.cache.playerId} name="id" inputmode="numeric" class="w-36" />
					<Button type="submit" variant="outlined" compact>{t.cache.clearPlayer}</Button>
				</form>
				<form method="POST" action="?/clearAll" use:enhance>
					<Button type="submit" color="error" variant="outlined" compact>{t.cache.clearAll}</Button>
				</form>
			</div>
			{#if form?.cleared !== undefined}
				<p role="status" class="mt-3 text-sm">{fill(t.cache.cleared, { count: form.cleared })}</p>
			{:else if form?.badId}
				<Notice tone="error" variant="line" align="start" live class="mt-3">{t.cache.badId}</Notice>
			{/if}
		</Card>

		<Card>
			<h2 class="text-lg font-semibold text-fg">{t.data.title}</h2>
			<p class="mt-2 text-sm font-medium text-fg">{t.data.organizations}</p>
			{#if data.organizations.lastOk}
				<p class="text-sm text-fg-muted">
					{fill(t.data.lastOk, { date: dateTime.format(data.organizations.lastOk.refreshedAt) })}
				</p>
			{:else}
				<p class="text-sm text-fg-muted">{t.data.never}</p>
			{/if}
			{#if data.organizations.last && !data.organizations.last.ok}
				<Notice tone="warning" variant="line" align="start" class="mt-1">
					{fill(t.data.lastFailed, {
						date: dateTime.format(data.organizations.last.refreshedAt),
						error: String(data.organizations.last.details?.error ?? '')
					})}
				</Notice>
			{/if}
		</Card>

		<Card>
			<h2 class="text-lg font-semibold text-fg">{t.theme.title}</h2>
			<p class="mt-2 text-sm text-fg-muted">{t.theme.intro}</p>
			<form method="POST" action="?/theme" use:enhance class="mt-3 space-y-3">
				<RadioGroup
					name="theme"
					label={t.theme.title}
					options={SITE_THEMES.map((value) => ({ value, label: t.theme.names[value] }))}
					value={theme}
				/>
				<Button type="submit" color="primary" compact>{t.theme.save}</Button>
			</form>
			{#if form?.themeSaved}
				<p role="status" class="mt-3 text-sm">{t.theme.saved}</p>
			{/if}
		</Card>
	</div>
</PageLayout>
