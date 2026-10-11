// What the web imports from the API: only the type of the routes, for Hono's typed client (`hc<AppType>`).
// Nothing from here reaches the browser bundle.
export type { AppType } from "./app.ts";
