import { type Deps, issueSignupInvite, listSignupInvites, listWaitlist, revokeSignupInvite } from "@agora/domain";

// #1074 (ADR-0127): the operator issues and revokes sign-up invites and reads the waitlist, without a deploy:
// `bun run --filter @agora/api signup-invites <command>` here, `node dist/signup-invites.mjs <command>` in the API's
// container. The addresses go to the operator's terminal only, never to a log.

export const USAGE = [
  "Usage: signup-invites <command>",
  "  invite <email> [--days N]   let <email> create a workspace for N days (14 by default); again, it renews",
  "  revoke <email>              withdraw the pending invite of <email>",
  "  list                        every sign-up invite and its status",
  "  waitlist                    who asked for an invite, oldest first",
].join("\n");

const DEFAULT_DAYS = 14;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

type CommandDeps = Pick<Deps, "db" | "clock" | "logger" | "mailer" | "webOrigin">;

/** Runs one command and says what to print and whether it worked; nothing is printed here. */
export async function runSignupInvitesCommand(
  deps: CommandDeps,
  args: string[],
): Promise<{ ok: boolean; output: string }> {
  const [command, email, ...rest] = args;
  const day = (date: Date) => date.toISOString().slice(0, 10);
  switch (command) {
    case "invite": {
      if (!email || !EMAIL.test(email.trim())) return { ok: false, output: USAGE };
      const days = daysOf(rest);
      if (days === undefined) return { ok: false, output: USAGE };
      const issued = await issueSignupInvite(deps, { email, days });
      const verb = issued.renewed ? "renewed" : "issued";
      const mail = issued.emailSent ? "emailed" : "not emailed: tell the person yourself";
      return { ok: true, output: `${verb} ${issued.invite.email} until ${day(issued.invite.expiresAt)} (${mail})` };
    }
    case "revoke": {
      if (!email || rest.length > 0) return { ok: false, output: USAGE };
      const revoked = await revokeSignupInvite(deps, { email });
      return revoked.ok
        ? { ok: true, output: `revoked ${email.trim().toLowerCase()}` }
        : { ok: false, output: `no pending invite for ${email.trim().toLowerCase()}` };
    }
    case "list": {
      if (email !== undefined) return { ok: false, output: USAGE };
      const invites = await listSignupInvites(deps);
      return {
        ok: true,
        output: invites.map((invite) => `${invite.email}\t${invite.status}\t${day(invite.expiresAt)}`).join("\n"),
      };
    }
    case "waitlist": {
      if (email !== undefined) return { ok: false, output: USAGE };
      const entries = await listWaitlist(deps);
      return {
        ok: true,
        output: entries.map((entry) => `${entry.email}\t${entry.name}\t${day(entry.createdAt)}`).join("\n"),
      };
    }
    default:
      return { ok: false, output: USAGE };
  }
}

/** `[]` → the default; `["--days", "N"]` with N a whole number from 1 to 365; anything else, `undefined`. */
function daysOf(rest: string[]): number | undefined {
  if (rest.length === 0) return DEFAULT_DAYS;
  if (rest.length !== 2 || rest[0] !== "--days" || !/^\d+$/.test(rest[1] ?? "")) return undefined;
  const days = Number(rest[1]);
  return days >= 1 && days <= 365 ? days : undefined;
}
