# Knowledge: Collections and Connections

Agents answer from the documents of your workspace. Three things work together:

1. A **Connection** brings content into Agora: Notion, Google Drive or Files you upload.
2. A **Collection** picks part of that content: whole Connections, or pages, folders and files in them.
3. An **agent** knows Collections, and brings them into each Room it is added to. In a Room, each agent searches only
   the Collections it knows, never those another agent of the Room brought.

Only Owners manage Connections and choose content. Owners and a Collection's maintainers manage its name, description and access. Maintaining one Collection never gives access to another.

## Connections

Library → Connections lists them. **Add Connection** offers:

- **Notion**: pages and databases. Notion asks which pages Agora may read.
- **Google Drive**: Docs, Sheets, Slides and files in Drive and shared drives, read-only.
- **Files**: files you upload to Agora (PDF, DOCX, PPTX, TXT, MD, CSV, up to 50 MB each). Only Owners upload.

Connect with a shared account, like an admin mailbox, not your own: Agora reads only what that account can see, and
the Connection keeps working when people leave.

After connecting, **Choose what to sync**: Agora syncs what you choose with everything under it and keeps up with
changes. In Google Drive, only folders and shared drives can be chosen. **Edit selection** changes it later; saving with
nothing selected stops the sync.

A Connection's page shows **Info** (when it last synced, what it syncs, documents skipped or cut at the text limit) and
**Used by** (the Collections that hold its content). **Reconnect** is needed when it shows **Needs reconnecting**.
**Remove** stops its sync; agents stop finding what it synced.

## Collections

Library → Collections lists the Collections you can see: an Owner sees all of them, a member only those they were given
access to, and all Collections open to everyone in their workspace.

- **Create Collection** (Owners): give it a name and description, explicitly choose **Open to everyone** or **Restricted**, and pick its content, a whole Connection ("Everything in this Connection") or
  pages, folders and files. Agora searches what you pick and everything under it, also what is added there later.
- A Collection's page has **Access** (who can use it), **Content** (what it picks) and **Used by** (the Rooms it is in,
  by name only the Rooms you are a member of, and the agents that know it now, by name only those you can see; the
  others are counted).
- **Access role** is **Reader** or **Maintainer**. Maintainers edit the name and description and manage access only to this Collection. Only Owners choose content or remove it. The audience cannot change after creation yet.
- **Open to everyone** includes people who join the workspace later, without individual grants; leaving the workspace removes access.
- **Give access** lets people of the workspace use the Collection and give it to the agents they edit. Owners always
  have access. Removing someone's access can suspend them in Rooms that use the Collection (see
  [Access and suspension](access.md)).
- **Remove** deletes the Collection: nobody can use it anymore and its access list is cleared. A Collection in a Room, or
  known by an agent, cannot be removed until it leaves the Room and the agents' knowledge ("It is linked to 1 Room and
  known by 2 agents. Take it out of them first.").

## Collections in a Room

An agent brings the Collections it knows into a Room when an admin adds it (see [Agents](agents.md)), and takes them out
when it leaves. It enters only if every active member of the Room has access to each of them; otherwise Agora says who
lacks access, naming only the Collections you can read yourself. Whoever lacks access asks the Owners on the agent's
page (**Request access**). The conversation shows each Collection an agent brought or took out ("Atlas brought Sales
playbook"). A Collection two agents brought stays while one of
them is in the Room.

Each agent searches, cites and uses Tools only through the Collections it knows: an agent never answers with what
another agent of the Room brought. It still reads the other agents' replies in the conversation.

Nobody adds or removes a Collection in the Room itself: it comes and goes with the agents and their knowledge. Room
settings → **Knowledge** is read only: the Collections each active agent brought, the agents that are suspended and
what keeps them out, and what the Room requires to join. To change what a Room knows, edit an agent's knowledge, or
add or take an agent out. When a Collection leaves a Room, its agents stop searching it; answers already in the
conversation keep their citations, and the Collection still counts for joining if an agent answered while it was there
(see [Access and suspension](access.md)).

Because of these rules, an agent never shows anyone in the Room something they cannot read.

## Knowledge of an agent

An agent can have Collections of its own: **Add knowledge** in the agent editor (see [Agents](agents.md)). It lists only
the Collections you can read, each with the Connection its content comes from (an Owner sees the Connection; a member,
how many items it has), and adds the ones you mark at once. Each Collection then shows as a card in **Capabilities and
knowledge**, where its X takes it away. Saving creates a new version of the agent, as any other change.

To change an agent you must be able to read every Collection it has. If it has one you can't read, the editor says
**Needs access you don't have** and does not save; ask an Owner for access to it. You never see the name of a Collection
you can't read.

Rooms no longer choose Collections: the knowledge is the agents' alone. Collections an admin had added to a Room before
were taken out of it, without a notice, and agents never search them.
