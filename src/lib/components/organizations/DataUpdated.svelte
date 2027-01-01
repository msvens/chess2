<script lang="ts">
	/** When the club and district data was last downloaded from SSF. Nothing while that is unknown. */
	import { localeOf } from '$lib/i18n';
	import { language } from '$lib/stores/language.svelte';
	import { getOrganizationsState } from '$lib/stores/organizations.svelte';
	import { getTranslation } from '$lib/translations';

	let { class: className = '' }: { class?: string } = $props();

	const organizations = getOrganizationsState();

	let text = $derived.by(() => {
		const fetchedAt = organizations.fetchedAt ? new Date(organizations.fetchedAt) : null;
		if (!fetchedAt || Number.isNaN(fetchedAt.getTime())) return null;
		const date = fetchedAt.toLocaleDateString(localeOf(language.current), {
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		});
		return getTranslation(language.current).pages.organizations.dataUpdated.replace('{date}', date);
	});
</script>

{#if text}
	<p class="text-xs text-fg-muted {className}">{text}</p>
{/if}
