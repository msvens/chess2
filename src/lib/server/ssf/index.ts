import { createSsfProxy } from './proxy';

/** The one proxy, and so the one cache, for the whole server. */
export const ssfProxy = createSsfProxy();
