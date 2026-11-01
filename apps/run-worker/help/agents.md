# Agents

An agent is an AI participant of the workspace. People mention it in a Room with `@name`, and it answers in the
conversation.

## The agent catalog

Library → Agents lists the agents of the workspace, in the tabs **Workspace** and **Archived**, with search. Open an
agent to see its page: **Info** (model, version, who created and last edited it, instructions, Tools, Skills and
Knowledge) and **Used by** (the Rooms it is in; you see by name only the Rooms you are a member of, and the others as a
count).

**Knowledge** names the Collections the agent knows that you can read, and counts the others ("2 Collections you can't
read"). Then **Request access** emails the Owners, who see which Collections you need; once they give you access you
can be in a Room with the agent.

## Who manages agents

An Owner creates and edits any agent. A member creates agents only if an Owner allowed it (Manage → People,
**Allow creating agents**), and then edits only the agents they created.

## Creating and editing an agent

Choose **New agent**. The editor has:

- **Details**: the name (people mention it with `@name`; renaming also updates past messages) and what it is for.
- **Behavior**: the instructions, how the agent should work and answer. It follows them in every Room it is in.
- **Model**: the model that writes the agent's answers.
- **Capabilities and knowledge**: **Add capabilities** adds Skills and Tools of the workspace. **Add knowledge** adds
  Collections you can read as the agent's own knowledge (see [Knowledge](knowledge.md)). Each choice shows as a card,
  with an X to take it away. If the agent has a Collection you can't read, the editor says **Needs access you don't
  have** and you can't save it.

Before saving an edit, **Review changes** shows what changed (the Tools, Skills and Knowledge added and removed among
them) and **Who is affected**: the Rooms with this agent. Each
save creates a new version. New requests use the new version; answers already started keep the version they began
with.

## Trying an agent

After creating an agent, **Try it in a Room** opens a Room named "Test <agent>" with the agent in it and the composer
mentioning it.

## Adding an agent to a Room

An admin of the Room adds it in Room settings → Agents (**Add agent**). Each agent shows what it brings ("Brings Sales
playbook, Product docs"). The agent brings its knowledge into the Room: it enters only if every active member can read
each Collection it knows; otherwise **Can't add** says who lacks access and what they need, and each of them asks for it
with **Request access** on the agent's page. The conversation shows the agent coming in and what it brought ("Ana added
Atlas", "Atlas brought Sales playbook"). In the
Room, the agent searches only the Collections it knows (and those an admin added to the Room), never another agent's.
A Tool for a Collection works for it only when it knows that Collection. Taking the agent out of the Room takes its
Collections out too, unless another agent keeps them there.

## Archiving and restoring

**Archive** stops the agent from answering mentions. It stays in its Rooms marked **Archived**, and **Restore** brings it
back in the same Rooms. If another agent took its name meanwhile, you choose a new name when restoring.
