// Client-rendered: pages render in the browser only, never on the server and never
// prerendered. The Node server serves the app shell and the /api routes. A route can
// opt into SSR with its own `export const ssr = true`.
export const ssr = false;
export const prerender = false;
