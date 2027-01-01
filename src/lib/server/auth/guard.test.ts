// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { checkRequest, SIGN_IN_PATH, type RequestFacts } from './guard';

const OWN = 'https://chess.msvens.com';

function facts(overrides: Partial<RequestFacts>): RequestFacts {
	return {
		method: 'GET',
		path: '/',
		origin: null,
		ownOrigin: OWN,
		signedIn: false,
		isAdmin: false,
		...overrides
	};
}

describe('checkRequest', () => {
	it('sends a signed-out visitor from /admin to sign in', () => {
		expect(checkRequest(facts({ path: '/admin' }))).toEqual({
			allow: false,
			redirect: SIGN_IN_PATH
		});
	});

	it('refuses /admin to a signed-in visitor who is not the admin', () => {
		expect(checkRequest(facts({ path: '/admin', signedIn: true }))).toMatchObject({ status: 403 });
	});

	it('lets the admin in, never to be kept by a shared cache', () => {
		expect(checkRequest(facts({ path: '/admin', signedIn: true, isAdmin: true }))).toEqual({
			allow: true,
			noStore: true
		});
	});

	it('refuses an admin action posted from another site, even with the admin cookie', () => {
		const post = { method: 'POST', path: '/admin', signedIn: true, isAdmin: true };
		expect(checkRequest(facts({ ...post, origin: 'https://evil.example' }))).toMatchObject({
			status: 403
		});
		expect(checkRequest(facts({ ...post, origin: null }))).toMatchObject({ status: 403 });
		expect(checkRequest(facts({ ...post, origin: OWN }))).toEqual({ allow: true, noStore: true });
	});

	it('keeps the pages and the SSF proxy public, including its POST', () => {
		expect(checkRequest(facts({ path: '/results/1/2' }))).toEqual({ allow: true, noStore: false });
		expect(
			checkRequest(
				facts({ method: 'POST', path: '/api/chess/v1/player/list/', origin: 'https://x' })
			)
		).toEqual({ allow: true, noStore: false });
	});

	it('does not mistake a path that merely starts with "admin" for the admin pages', () => {
		expect(checkRequest(facts({ path: '/administrators' }))).toEqual({
			allow: true,
			noStore: false
		});
	});
});
