<script lang="ts">
	/**
	 * A QR code pointing phones at this page, for standings on a big screen in
	 * the playing hall. Just the code, as large as the header can take: no
	 * frame, no address, no close button (the page's toggle hides it).
	 *
	 * The code holds the address of the host serving the page, so the beta's
	 * codes lead to the beta. In dev that is a localhost address, which a phone
	 * can't open.
	 */
	import QrCode from '$lib/components/ui/QrCode.svelte';
	import { language } from '$lib/stores/language.svelte';
	import { getTranslation } from '$lib/translations';

	interface GroupQrCodeProps {
		/** The page's path, e.g. `/results/7457/12345`. */
		path: string;
		/** Its size; the results page's by default. */
		class?: string;
	}

	let { path, class: cls = 'h-56 w-56' }: GroupQrCodeProps = $props();

	let label = $derived(getTranslation(language.current).pages.tournamentResults.qrCode.label);
</script>

<QrCode value="{location.origin}{path}" {label} class="shrink-0 {cls}" />
