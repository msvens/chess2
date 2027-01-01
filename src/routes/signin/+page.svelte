<script lang="ts">
	/** Sign in with Google. Only the admin can do anything signed in, so it goes to /admin after. */
	import { page } from '$app/state';
	import { Button, Notice } from '@msvens/mellow-ui';
	import { authClient } from '$lib/auth/client';
	import PageHead from '$lib/components/layout/PageHead.svelte';
	import PageLayout from '$lib/components/layout/PageLayout.svelte';
	import PageTitle from '$lib/components/layout/PageTitle.svelte';
	import { language } from '$lib/stores/language.svelte';
	import { getTranslation } from '$lib/translations';

	let t = $derived(getTranslation(language.current).signin);
	// Google (via Better Auth) sends a refused sign-in back here with `?error=…`.
	let failed = $derived(page.url.searchParams.has('error'));

	function google() {
		authClient.signIn.social({
			provider: 'google',
			callbackURL: '/admin',
			errorCallbackURL: '/signin'
		});
	}
</script>

<PageHead title={t.title} noindex />

<PageLayout maxWidth="3xl">
	<PageTitle title={t.title} subtitle={t.intro} />
	{#if failed}
		<Notice tone="error" variant="line" align="start" class="mb-4">{t.failed}</Notice>
	{/if}
	<Button color="primary" onclick={google}>{t.google}</Button>
</PageLayout>
