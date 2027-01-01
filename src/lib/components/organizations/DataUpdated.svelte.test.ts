import { render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import DataUpdated from './DataUpdated.svelte';
import { ORGANIZATIONS_STATE_KEY, OrganizationsState } from '$lib/stores/organizations.svelte';
import { language } from '$lib/stores/language.svelte';

function renderWith(fetchedAt: string | null) {
	const organizations = new OrganizationsState();
	organizations.fetchedAt = fetchedAt;
	return render(DataUpdated, { context: new Map([[ORGANIZATIONS_STATE_KEY, organizations]]) });
}

describe('DataUpdated', () => {
	afterEach(() => language.set('sv'));

	it('says when the club data was downloaded, in the visitor language', () => {
		language.set('sv');
		renderWith('2026-12-31T06:00:00.000Z');
		expect(
			screen.getByText('Klubbdata från Sveriges Schackförbund, uppdaterad 31 dec. 2026')
		).toBeInTheDocument();
	});

	it('shows nothing while the date is unknown', () => {
		const { container } = renderWith(null);
		expect(container.textContent).toBe('');
	});
});
