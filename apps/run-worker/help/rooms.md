# Rooms

A Room is a shared conversation for people and agents. Everyone in the Room sees the whole conversation.

## The default Room

Every workspace starts with **General**, a Room for everyone you invite. People who accept an invite join it. General
cannot be archived.

## Creating a Room

In Work, choose **New Room**, give it a name and choose **Create room**. You become its admin. Then add people and
agents from the Room's header or from Room settings.

## Writing in a Room

- Type in the composer ("Message <Room>…") and press **Send message**. A message has up to 20,000 characters.
- **Mention** a person or an agent with `@name`. The mention suggestions list the people and agents of the Room.
- **Attach files**: up to 5 files in a message.
- **Dictate message** uses your browser's speech recognition.
- A message that could not be sent shows **Not sent** with **Try again**.

## Agents in the conversation

An agent acts only when someone in the Room mentions it. Then:

- A label beside the mention shows how the run goes: **Queued** while it waits its turn, **Waiting for @name** while it
  waits for another agent, **Awaiting approval** while a write waits for a decision, **Waiting for an account** while it
  waits for someone to connect their own account to a Tool.
- **Stop** stops a running agent; **Remove from queue** takes out a request that has not started. Any active member of
  the Room can do it.
- Under the reply, its steps show how long it took ("Completed in …") and **See the run in Runs**, which opens it
  in Manage → Runs.
- If the agent could not answer, the line says why ("It took too long.", "Too many steps, try narrowing down the
  question.", "This message used too many resources.") with **Try again** and **Dismiss**. Who asked and the Room's
  admins can use them.
- A reply cites the documents it used. Open a citation to read the passage, or open the document in Notion, Google
  Drive or Files. **Room context** shows the sources of a reply in the order of their numbers.

Agents answer only from what every member of the Room can read (see [Knowledge](knowledge.md) and
[Access and suspension](access.md)).

## Approvals

When an agent wants to write in another app with an operation that **Needs approval**, the Room shows an approval card.
Any active member of the Room can **Approve** (it runs once, exactly as shown) or **Decline**. A write with someone's
own account is decided only by that person. A request expires if no one decides in time. See [Tools](tools.md).

## Room settings

Open **Room settings** from the Room's header. It has these sections:

- **Room name**: admins rename the Room with **Rename Room**.
- **People**: the members, with their role. Admins **Add people**, **Make admin**, **Remove admin role** and
  **Remove from Room**. Anyone can **Leave Room**. A suspended member shows **Suspended**.
- **Agents**: the agents in the Room. Admins **Add agent** and remove them. Being in the catalog puts no agent in a
  Room: an admin adds it.
- **Knowledge**: read only. The Collections each active agent brought, grouped by agent, the suspended agents and what
  keeps them out, and that only people with access to all of them can be in the Room. Nobody adds or removes a
  Collection here: it comes with the agents. See [Knowledge](knowledge.md).
- **Tools**: the Tools the Room's agents bring. A Tool for a Collection works only for an agent that knows the
  Collection. They are managed in Library → Tools.
- **Access**: who can join ("Only people with access to every Collection in this Room can join."), who is suspended, and that
  workspace Owners can read the conversation, with each opening recorded.
- **Leave and archive**: **Leave Room** and **Archive Room**. A Room needs at least one admin: its only admin makes
  someone else an admin before leaving.

## Owners reading a Room

An Owner who is not a member of a Room can open it from Manage → All rooms. They see it **Read-only** ("You're reading
as a workspace Owner. Join to write and be mentioned.") and can **Join Room**.

## Archiving a Room

An admin of the Room, or an Owner from All rooms, can **Archive Room**. An archived Room is read-only: nothing in it is
deleted, runs and approvals waiting in it are canceled, and it moves to **Archived Rooms**. Only an admin of the Room
can **Restore Room**, from the bar under the conversation.

## Search

**Search Work** (Control+K or Command+K) finds Rooms, archived Rooms and messages of the Rooms you are in.
