# Tools

A Tool lets agents read and act in another app, through the app's remote MCP server. Only Owners add and manage
Tools, in Library → Tools.

## Adding a Tool

**Add tool** lists the apps Agora can connect, and **Add MCP server** connects another one by its address. To set it
up, choose:

- **Agents act as**:
  - **Shared account**: everyone's agents use the account you sign in with here, a dedicated one like
    agora-bot@acme.com. You sign in, or paste a token of that account.
  - **Personal accounts**: each person connects their own account in **My accounts**, and agents act as whoever asked
    them.
- **Audience**: **Workspace**, or a Collection. A Tool works for an agent only when its audience is the workspace or a
  Collection the agent knows.

Agora keeps the token in its vault and never shows it again.

## Operations

A Tool's page lists its **Operations**. An operation marked **Read** runs on its own. Every other one **Needs
approval**: it waits for someone in the Room to approve the call. **Update list** asks the app for its operations again;
what it starts to offer reaches agents only after that.

## Giving a Tool to an agent

In the agent editor, **Add capabilities** adds Tools. A Skill can also bring Tools. In a Room, Room settings → Tools
shows the Tools of the Room's agents and whether the Room allows each.

## Approvals in a Room

When an agent calls an operation that needs approval, the Room shows a card with what it will do. Any active member of
the Room can **Approve** or **Decline**; with a personal account, only the person whose account it is decides. A request
expires if no one decides in time.

## My accounts

Open your profile → **My accounts** to connect your own account on a Tool with personal accounts, see where it works
("Every Room of the workspace" or the Rooms with its audience) and **Disconnect** it. When an agent needs your account,
the Room shows **Connect your account**.

## Keeping a Tool working

- **Needs reconnecting**: the app refused the token or the sign-in. **Reconnect** signs in again; **Replace token**
  pastes a new token of the dedicated account. Reconnecting a Tool with personal accounts disconnects everyone's own
  account, and each person connects theirs again.
- **Remove tool**: agents stop using it in every Room right away, and approvals waiting for it won't run. What agents
  already did in the app stays there.

A Tool's page also shows **Used by**: the agents that have it.
