import { magicLink } from "better-auth/plugins/magic-link";
import { organization } from "better-auth/plugins/organization";
import { dangerouslyFindMembershipOfUser, sendEmail } from "../../modules/identity/index.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Logger } from "../../platform/logger.ts";
import type { Mailer } from "../../ports/mailer.ts";

// The emailed sign-in link works once and for this long; email can take a few minutes to arrive.
const SIGN_IN_LINK_SECONDS = 10 * 60;

/** The sign-in link by email. */
export const magicLinkPlugin = (options: { mailer: Mailer; logger: Logger }) =>
  magicLink({
    expiresIn: SIGN_IN_LINK_SECONDS,
    // The verification table keeps the token's hash, not the token.
    storeToken: "hashed",
    sendMagicLink: async ({ email, url }) => {
      await sendEmail(options, {
        kind: "sign_in_link",
        to: email,
        subject: "Your sign-in link for Ágora",
        text: [
          "Open this link to sign in to Ágora:",
          url,
          "",
          "The link works once, for 10 minutes. If you did not ask for it, you can ignore this email.",
        ].join("\n"),
      });
    },
  });

/** The workspace, its members and invites, under the glossary's names. */
export const workspacePlugin = (options: { db: Db }) =>
  organization({
    allowUserToCreateOrganization: true,
    // One workspace per person (#9), counting only the one they are in: the library counts every workspace_member
    // row, the removed ones too (soft delete, the ADR of PR #135).
    organizationLimit: async (user) => (await dangerouslyFindMembershipOfUser(options.db, user.id)) !== undefined,
    creatorRole: "owner",
    // Glossary names: organization → workspace, member → workspace_member, invitation → invite. The writes
    // to members and invites are our use cases, not the plugin's routes (ADR-0024).
    schema: {
      organization: { modelName: "workspace" },
      member: { modelName: "workspaceMember", fields: { organizationId: "workspaceId" } },
      invitation: {
        modelName: "invite",
        fields: { organizationId: "workspaceId" },
        // ADR-0024: the link's token, as its SHA-256. Never an input of the library's routes.
        additionalFields: { tokenHash: { type: "string", required: true, input: false, returned: false } },
      },
      session: { fields: { activeOrganizationId: "activeWorkspaceId" } },
    },
  });
