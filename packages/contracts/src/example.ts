import { z } from "zod";

/** Entrada da rota de exemplo `GET /example/greeting`. */
export const GreetingQuery = z.strictObject({
  name: z.string().trim().min(1).max(80),
});
export type GreetingQuery = z.infer<typeof GreetingQuery>;

export const GreetingResponse = z.strictObject({
  message: z.string(),
  servedAt: z.iso.datetime(),
});
export type GreetingResponse = z.infer<typeof GreetingResponse>;
