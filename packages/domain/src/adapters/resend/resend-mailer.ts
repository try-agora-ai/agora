import type { Mailer } from "../../ports/mailer.ts";

// #134: Resend through its HTTP API with fetch, so no SDK enters the dependencies. Only this file knows Resend.

const RESEND_API = "https://api.resend.com";
// An email that takes longer than this is reported as not sent; the invite then hands its link back (#127).
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Why Resend did not take the email: `HTTP_<status>` when it answered with an error, `TIMEOUT` and `UNREACHABLE`
 * otherwise. It is the `code` the log line of the failure carries, the reason of the failure counter.
 */
class ResendError extends Error {
  override name = "ResendError";
  readonly code: string;
  constructor(code: string) {
    // Resend's own message can quote the address; only the reason goes into ours.
    super(`Resend did not take the email: ${code}`);
    this.code = code;
  }
}

export function createResendMailer(options: {
  apiKey: string;
  from: string;
  /** Only the tests change it, to a fake Resend at the network edge. */
  baseUrl?: string;
  timeoutMs?: number;
}): Mailer {
  const url = `${options.baseUrl ?? RESEND_API}/emails`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    async send(email) {
      let response: Response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            "content-type": "application/json",
            // Resend refuses a request without a User-Agent.
            "user-agent": "agora-api",
          },
          body: JSON.stringify({
            from: options.from,
            to: [email.to],
            subject: email.subject,
            text: email.text,
            tags: [{ name: "kind", value: email.kind }],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        // Read to the end so the connection goes back to the pool; the body is not used. Inside the try: the timeout
        // also covers a body that stops arriving.
        await response.arrayBuffer();
      } catch (error) {
        throw new ResendError(
          error instanceof DOMException && error.name === "TimeoutError" ? "TIMEOUT" : "UNREACHABLE",
        );
      }
      if (!response.ok) throw new ResendError(`HTTP_${response.status}`);
      return "sent";
    },
  };
}
