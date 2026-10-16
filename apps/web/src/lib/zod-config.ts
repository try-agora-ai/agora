import { z } from "zod";

// The web CSP has no 'unsafe-eval' (#32). Without jitless, Zod probes `Function("")` on the first object parse,
// and the browser reports that probe as a CSP violation even though Zod falls back.
z.config({ jitless: true });
