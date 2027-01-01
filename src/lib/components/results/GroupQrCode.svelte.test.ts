import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { encode } from 'uqr';
import GroupQrCode from './GroupQrCode.svelte';

describe('GroupQrCode', () => {
	it('encodes the address of the page on the host serving it', () => {
		const { container } = render(GroupQrCode, { path: '/results/7457/12345' });
		const qr = encode(`${location.origin}/results/7457/12345`, { border: 2 });

		expect(screen.getByRole('img')).toBeInTheDocument();
		expect(container.querySelector('path')!.getAttribute('d')!.match(/M/g)).toHaveLength(
			qr.data.flat().filter(Boolean).length
		);
	});
});
