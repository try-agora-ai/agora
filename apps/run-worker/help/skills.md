# Skills

A Skill is a reusable set of instructions an Owner writes once and agents use. Only Owners manage Skills.

## Creating a Skill

Library → Skills → **Create skill**. A Skill has:

- **Name** and **Description**.
- **When to use**: the agent follows the Skill when this applies.
- **Instructions**: added after the agent's own instructions.
- **Tools** (optional): Tools of the workspace the Skill brings to the agents that use it. Picking a Tool doesn't
  grant access: a Room uses it only when it already allows it.

**Review configuration** shows the Skill before it is created.

**From conversation** opens the personal chat with a message ready, which you edit or send. Metis asks what it needs and
shows the whole Skill on a card, **Not created**. **Create** creates it, **Edit** opens the editor filled in, and
**Decline** creates nothing. Nothing appears in the Library before that, and only you read the conversation. **From
scratch** opens the empty editor.

## Giving a Skill to an agent

In the agent editor, **Add capabilities** lists the Skills and Tools of the workspace. An agent with a Skill reads its
"When to use" and instructions in every run.

## Editing a Skill

**Edit**, then **Review changes**, shows what changed and the agents that use the Skill. Their next requests follow the
new version; messages already in the conversation stay unchanged.

A Skill's page shows **Info** and **Used by** (the agents that use it).

## Archiving

**Archive** takes the Skill out of the Skills agents can pick. The agents that already have it keep using it as it is.
**Restore skill** brings it back.

## Skills by Agora

Library → Skills also lists **Agora help** and **Build Agents and Skills**, marked **By Agora**. Agora writes and keeps it, the same in every
workspace: an Owner can read them, but not edit or archive them, and they can't be given to an agent. Metis uses them
to answer questions about how to use Agora, from this guide, and to propose a Skill in a conversation.
