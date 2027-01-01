/**
 * Better Auth in the browser. The pages are client-rendered, so sign-in and sign-out go through
 * these calls to /api/auth/* (same origin).
 */
import { createAuthClient } from 'better-auth/svelte';

export const authClient = createAuthClient();
