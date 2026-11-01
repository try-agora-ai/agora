# Knowledge: Collections and Connections

Agents answer from the documents of your workspace. Three things work together:

1. A **Connection** brings content into Agora: Notion, Google Drive or Files you upload.
2. A **Collection** picks part of that content: whole Connections, or pages, folders and files in them.
3. A **Room** uses Collections: its agents search only the Collections linked to that Room.

Only Owners manage Connections and Collections.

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
access to.

- **Create Collection**: give it a name and pick its content, a whole Connection ("Everything in this Connection") or
  pages, folders and files. Agora searches what you pick and everything under it, also what is added there later.
- A Collection's page has **Access** (who can use it), **Content** (what it picks) and **Used by** (the Rooms it is in;
  you see by name only the Rooms you are a member of).
- **Give access** lets people of the workspace use the Collection and link it to the Rooms they admin. Owners always
  have access. Removing someone's access can suspend them in Rooms that use the Collection (see
  [Access and suspension](access.md)).
- **Remove** deletes the Collection: nobody can use it anymore and its access list is cleared. A Collection linked to a
  Room cannot be removed until it leaves the Room.

## Collections in a Room

An admin of the Room adds Collections in Room settings → Collections (**Add Collection**). A Collection can be added
only if every active member of the Room has access to it; otherwise Agora says who lacks access, and an Owner can give
it in Library → Collections. Removing a Collection from a Room makes the Room's agents stop searching it; answers
already in the conversation keep their citations.

Because of this rule, an agent never shows anyone in the Room something they cannot read.

## Knowledge of an agent

An agent can have Collections of its own: **Add knowledge** in the agent editor (see [Agents](agents.md)). It lists only
the Collections you can read, each with the Connection its content comes from (an Owner sees the Connection; a member,
how many items it has), and adds the ones you mark at once. Each Collection then shows as a card in **Capabilities and
knowledge**, where its X takes it away. Saving creates a new version of the agent, as any other change.

To change an agent you must be able to read every Collection it has. If it has one you can't read, the editor says
**Needs access you don't have** and does not save; ask an Owner for access to it. You never see the name of a Collection
you can't read.

The knowledge of the agents is replacing the Collections of the Room. Until that change reaches the Rooms, an agent in a
Room still searches the Collections linked to that Room, not its own.
