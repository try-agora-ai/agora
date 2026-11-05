const scenes = {
  C1: {
    title: "An unsent request",
    kind: "Decided",
    source: "848",
    role: "Ana · Owner · personal conversation",
    consequence: "The request is editable and has not been sent. The Library is unchanged.",
    question: "Is the entry from Library clear enough?",
    next: "C2",
  },
  C2: {
    title: "Clarify the request",
    kind: "Decided",
    source: "848",
    role: "Ana · Owner · personal conversation",
    consequence: "Metis is preparing a proposal. Stop ends this run before creation.",
    question: "How much clarification feels useful before a proposal?",
    next: "C3",
  },
  C3: {
    title: "Review the proposal",
    kind: "Decided",
    source: "848",
    role: "Ana · Owner · personal conversation",
    consequence: "A complete configuration is ready. Editing or viewing it creates nothing.",
    question: "Does “Validate and create” make the point of creation clear?",
    next: "C4",
  },
  C4: {
    title: "Created once",
    kind: "Decided",
    source: "848",
    role: "Ana · Owner · personal conversation",
    consequence: "One item exists in this demo. Repeating validation keeps one item. Stopping cannot undo creation.",
    question: "Is the destination of the created item obvious?",
    next: "C5",
  },
  C5: {
    title: "Creation refused",
    kind: "Decided",
    source: "848",
    role: "Ana · permission changed",
    consequence: "The refusal is confirmed. Nothing was created and unavailable resource names are omitted.",
    question: "What recovery is useful when permission changes? This is a refusal fixture, not a timeout.",
    next: "C6",
  },
  C6: {
    title: "Stopped or discarded",
    kind: "Decided",
    source: "799",
    role: "Ana · personal conversation",
    consequence: "The conversation remains. No new item is created by stopping or discarding.",
    question: "Where should someone return after discarding the proposal?",
    next: "P1",
  },
  P1: {
    title: "People are talking",
    kind: "Draft",
    source: "527",
    role: "Ana · active Room member",
    consequence: "No intervention is shown. This fixture observes posted messages only; the composer is never read.",
    question: "Which controls should explain that suggestions are paused or off?",
    next: "P2",
  },
  P2: {
    title: "A private suggestion",
    kind: "Draft",
    source: "527",
    role: "Ana · author of the posted request",
    consequence: "Only Ana sees the suggestion. No answer is generated until she asks Atlas.",
    question: "Where should a private suggestion appear, and who becomes the requester?",
    next: "P3",
  },
  P3: {
    title: "An offer in the Room",
    kind: "Draft",
    source: "527",
    role: "Ana · active member, or Bruno · reader",
    consequence: "This is a separate public-offer exploration. A reader sees the offer without action buttons.",
    question: "Who should be able to accept a public offer? This fixture does not settle the policy.",
    next: "P4",
  },
  P4: {
    title: "Help is running",
    kind: "Draft",
    source: "528",
    role: "Ana · active Room member",
    consequence:
      "Accepting help starts a normal run. The separate direct-response preview starts without prior acceptance, only when explicitly selected.",
    question: "Compare private, public and opt-in direct modes. Direct mode is never selected by default.",
    next: "P5",
  },
  P5: {
    title: "Approve an exact action",
    kind: "Decided",
    source: "386",
    role: "Ana · active member · owner of this personal Tool account",
    consequence:
      "Accepting help did not authorize this write. Only Ana can approve the action using her personal account.",
    question:
      "Does the separate approval make the action, account and arguments clear? The displayed deadline is a fixture.",
    next: "P6",
  },
  P6: {
    title: "No further help",
    kind: "Draft",
    source: "527",
    role: "Ana · active member; no-access fixture available",
    consequence:
      "Dismissal, offer expiry, future suggestions paused, and Stop are different outcomes. A started external action may still complete after Stop.",
    question: "Are the differences between Not now, pause and Stop understandable? No cooldown is chosen here.",
    next: "K1",
  },
  K1: {
    title: "Knowledge with sources",
    kind: "Decided",
    source: "758",
    role: "Ana · active Room member · can read the displayed sources",
    consequence:
      "Knowledge comes from each active agent’s own Collections. The Room does not select an independent base; a Skill grants no knowledge.",
    question: "Can people understand which agent brought each source?",
    next: "K2",
  },
  K2: {
    title: "Knowledge unavailable",
    kind: "Decided",
    source: "757",
    role: "Ana · cannot read the required knowledge",
    consequence:
      "The agent cannot remain active here. Unavailable Collection names and content are omitted. Requesting access grants nothing.",
    question: "Is the path to request access clear without revealing restricted knowledge?",
    next: "K3",
  },
  K3: {
    title: "A possible learning",
    kind: "Hypothesis",
    source: "857",
    role: "Ana · can read the source conversation",
    consequence:
      "A synthetic learning is presented as a concept proposal. No automatic extraction or shared memory exists.",
    question: "Should learnings be proposed manually, automatically, or at all?",
    next: "K4",
  },
  K4: {
    title: "Audience and review",
    kind: "Hypothesis",
    source: "857",
    role: "Ana · exploring two possible audiences",
    consequence:
      "Neither audience is preselected. Room-scoped learning and content in an existing Collection imply different readers. Review authority is undecided.",
    question: "Where would this live, who reviews it, and how is audience expansion authorized?",
    next: "K5",
  },
  K5: {
    title: "Preview a decision",
    kind: "Hypothesis",
    source: "857",
    role: "Ana · demonstration only; review authority undecided",
    consequence:
      "Acceptance previews a version with origin and audience. Refusal incorporates nothing. Neither changes agent knowledge.",
    question: "What does accepting mean, where is it stored, and when would agents use it?",
    next: "K6",
  },
  K6: {
    title: "Stop or lose access",
    kind: "Hypothesis",
    source: "857",
    role: "Ana · stopped generation, or can no longer read the origin",
    consequence:
      "Stopping generation produces no proposal. Losing source access hides the proposed content for this viewer. Retention and correction remain undecided.",
    question: "What happens to derived knowledge if its source is restricted, corrected or removed?",
    next: "C1",
  },
};

const defaultRequest =
  "Create a Skill that summarizes weekly feedback, cites its sources, and separates facts from open questions.";
const defaultInstructions =
  "Summarize the supplied feedback. Cite every source. Separate observed facts, interpretations and open questions. Say when evidence is missing.";

// The machine is a pure fixture model: it never reads the DOM or calls a service.
const machine = {
  initial(scene = "C1", options = {}) {
    const id = scenes[scene] ? scene : "C1";
    return {
      scene: id,
      itemCount: id === "C4" ? 1 : 0,
      request: defaultRequest,
      name: "Weekly feedback synthesis",
      instructions: defaultInstructions,
      object: "skill",
      mode: "unselected",
      viewer: "member",
      audience: "",
      outcome: "",
      editor: false,
      clarification: "",
      paused: false,
      note: "",
      ...options,
    };
  },
  reduce(s, action) {
    const note = (text) => ({ ...s, note: text });
    switch (action.type) {
      case "send":
        return s.scene === "C1" && s.request.trim()
          ? { ...s, scene: "C2", note: "Request sent. Nothing has been created." }
          : note("Write a request before sending.");
      case "clarify":
        return s.scene === "C2" && s.clarification.trim()
          ? { ...s, scene: "C3", note: "The clarification is included in the proposal." }
          : note("Add a clarification, or preview the prepared proposal.");
      case "proposal":
        return s.scene === "C2"
          ? { ...s, scene: "C3", note: "Proposal ready for review." }
          : note("A request must be clarified before a proposal is ready.");
      case "validate":
        if (s.itemCount) return note("Already created. The Library still contains one item.");
        if (s.scene !== "C3") return note("Creation requires a complete proposal and your validation.");
        if (!s.name.trim() || !s.instructions.trim()) return note("Add a name and instructions before validating.");
        return {
          ...s,
          scene: "C4",
          editor: false,
          itemCount: 1,
          note: "Created once. This validation cannot create a second copy.",
        };
      case "edit":
        return s.scene === "C3"
          ? { ...s, editor: true, note: "Editor opened. Nothing has been saved." }
          : note("Open a complete proposal to edit it.");
      case "return-proposal":
        return { ...s, editor: false, note: "Draft changes are visible in the proposal; no item has been created." };
      case "refuse":
        return {
          ...s,
          scene: "C5",
          itemCount: 0,
          editor: false,
          note: "Creation refused after the permission check. Nothing was created.",
        };
      case "discard":
        return s.scene === "C3"
          ? {
              ...s,
              scene: "C6",
              outcome: "discarded",
              editor: false,
              note: "Proposal discarded. The conversation remains.",
            }
          : note("There is no pending proposal to discard.");
      case "stop":
        if (s.itemCount) return note("The item has already been created. Stop does not undo it.");
        if (s.scene.startsWith("C"))
          return s.scene === "C2"
            ? { ...s, scene: "C6", outcome: "stopped", note: "Run stopped. No item was created." }
            : note("There is no active run to stop.");
        if (s.scene.startsWith("P"))
          return ["P4", "P5"].includes(s.scene)
            ? {
                ...s,
                scene: "P6",
                outcome: s.outcome === "running" ? "action-started" : "stopped",
                note: "Ana stopped Atlas. Future suggestions are unchanged.",
              }
            : note("There is no active run to stop.");
        return { ...s, scene: "K6", outcome: "stopped", note: "Generation stopped. No learning was proposed." };
      case "accept-help":
        return ["P2", "P3"].includes(s.scene) && s.viewer === "member"
          ? {
              ...s,
              scene: "P4",
              mode: s.scene === "P2" ? "private" : "public",
              note: "Help accepted. No external action is approved.",
            }
          : note("This viewer cannot accept the offer.");
      case "direct":
        return {
          ...s,
          scene: "P4",
          mode: "direct",
          note: "Explicit opt-in direct-response preview. No previous help acceptance.",
        };
      case "action":
        return s.scene === "P4"
          ? { ...s, scene: "P5", outcome: "", note: "Approval is needed for this exact write." }
          : note("A running agent must request the action first.");
      case "approve":
        return s.scene === "P5" && !s.outcome && s.viewer === "member"
          ? { ...s, outcome: "running", note: "Only this exact action was approved by Ana." }
          : note("No approvable action is pending for this viewer.");
      case "finish":
        return s.scene === "P5" && s.outcome === "running"
          ? { ...s, outcome: "done", note: "The approved action finished in this simulation." }
          : note("Only an approved action can finish.");
      case "decline-action":
        return s.scene === "P5" && !s.outcome && s.viewer === "member"
          ? { ...s, outcome: "declined", note: "Action declined. Nothing was done in Linear." }
          : note("There is no action this viewer can decline.");
      case "expire-action":
        return s.scene === "P5" && !s.outcome
          ? { ...s, outcome: "expired", note: "Approval expired. Nothing was done in Linear." }
          : note("Only a pending request can expire.");
      case "not-now":
        return {
          ...s,
          scene: "P6",
          outcome: "dismissed",
          note: "This offer was dismissed. Future suggestions remain available.",
        };
      case "pause":
        return {
          ...s,
          scene: "P6",
          outcome: "paused",
          paused: true,
          note: "Future suggestions are paused. This is separate from stopping a run.",
        };
      case "resume":
        return {
          ...s,
          scene: "P1",
          paused: false,
          outcome: "",
          note: "Suggestions resumed. No suggestion is shown in this fixture.",
        };
      case "request-access":
        return note("Access request sent in this demo. Access has not been granted.");
      case "audience":
        return {
          ...s,
          audience: action.value,
          note: "Audience preview changed. No access was granted and nothing was stored.",
        };
      case "preview-review":
        return s.audience
          ? {
              ...s,
              scene: "K5",
              outcome: "",
              note: "Ready to compare acceptance and refusal. Review authority remains undecided.",
            }
          : note("Choose an audience to preview; neither is a default.");
      case "accept-learning":
        return s.audience
          ? { ...s, outcome: "accepted", note: "Accepted-version preview only. Agent knowledge is unchanged." }
          : note("Choose an audience before previewing acceptance.");
      case "decline-learning":
        return {
          ...s,
          outcome: "declined",
          note: "Proposal declined in this comparison. No learning is incorporated.",
        };
      default:
        return s;
    }
  },
};

const icons = {
  hash: '<path d="M5 9h15M4 15h15M11 3 7 21M17 3l-4 18"/>',
  chat: '<path d="M21 11a8 8 0 0 1-8 8H5l-4 3 1-7a8 8 0 1 1 19-4Z"/>',
  library: '<path d="M4 4v16M9 4v16m4-15 5-1 4 15-5 1Z"/>',
  work: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
  chevron: '<path d="m8 10 4 4 4-4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/>',
  spark: '<path d="m12 2 2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7Z"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  tool: '<path d="M14 6a5 5 0 0 0-6 6L2 18l4 4 6-6a5 5 0 0 0 6-6l-4 3-3-3Z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.spark}</svg>`;
const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const btn = (label, action, style = "", extra = "") =>
  `<button type="button" class="${style}" data-action="${action}" ${extra}>${label}</button>`;
const link = (label, scene, style = "button") =>
  `<a class="${style}" href="${urlFor(scene)}" data-scene="${scene}">${label}</a>`;
const notice = (title, copy, type = "") =>
  `<div class="notice ${type}">${icon(type === "success" ? "check" : type === "error" ? "alert" : "stop")}<div><strong>${title}</strong><p>${copy}</p></div></div>`;
const message = (who, copy, own = false) =>
  `<div class="message ${own ? "own" : "agent-message"}"><span class="avatar ${own ? "" : "agent"}">${own ? "AL" : icon("spark")}</span><div class="message-content"><div class="message-meta"><strong>${who}</strong>${own ? "" : '<span class="badge agent-badge">Agent</span>'}<time>9:41 AM</time></div><div class="bubble">${copy}</div></div></div>`;
const fields = (rows) =>
  `<dl class="fields">${rows.map(([key, value]) => `<dt>${key}</dt><dd>${value}</dd>`).join("")}</dl>`;

function readRoute() {
  const p = new URLSearchParams(location.search);
  const scene = p.get("state");
  const options = {};
  for (const key of ["outcome", "mode", "viewer", "audience", "object"]) if (p.has(key)) options[key] = p.get(key);
  if (!["private", "public", "direct", "unselected"].includes(options.mode)) delete options.mode;
  if (!["member", "reader"].includes(options.viewer)) delete options.viewer;
  if (!["room", "collection"].includes(options.audience)) delete options.audience;
  if (!["skill", "agent"].includes(options.object)) delete options.object;
  options.paused = p.get("outcome") === "paused";
  options.editor = p.get("edit") === "1";
  const initial = machine.initial(scene || "C1", options);
  if (initial.scene === "P4" && initial.mode === "unselected") initial.mode = "private";
  return initial;
}
let state = readRoute();
let theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
const reviewDetails = { open: innerWidth > 1100 };
function urlFor(scene, current = null) {
  const p = new URLSearchParams({ state: scene, theme });
  if (current) {
    for (const key of ["outcome", "mode", "viewer", "audience", "object"])
      if (current[key] && !["unselected", "member", "skill"].includes(current[key])) p.set(key, current[key]);
    if (current.editor) p.set("edit", "1");
  }
  return `?${p}`;
}
function updateAddress() {
  history.pushState({ fixture: true }, "", urlFor(state.scene, state));
}
function go(scene) {
  state = machine.initial(scene);
  if (scene === "P4") state.mode = "private";
  updateAddress();
  render(true);
}
function dispatch(type, value) {
  state = machine.reduce(state, { type, value });
  updateAddress();
  render(true);
}

function sidebarContent(mobile = false) {
  const library =
    (state.scene === "C1" && state.outcome !== "compose") || (state.scene === "C4" && state.outcome === "library");
  const inaccessible = state.outcome === "no-access" || state.outcome === "lost-access";
  return `<div class="brand"><span class="wordmark">Agora</span>${mobile ? btn(icon("close"), "close-navigation", "icon-button", 'aria-label="Close navigation"') : icon("work")}</div>
  <div class="workspace-name"><span class="workspace-avatar">AC</span> Acme</div>
  <details class="area-switch"><summary>${icon(library ? "library" : "work")} ${library ? "Library" : "Work"}${icon("chevron")}</summary><div class="area-popover"><p>Workspace areas</p>${link(`${icon("work")} Work`, "P1", "nav-row")}${link(`${icon("library")} Library`, "C1", "nav-row")}<div class="nav-row muted">${icon("lock")} Manage <small>Outside this demo</small></div></div></details>
  ${library ? `<div class="nav-label">Library</div>${link(`${icon("spark")} Agents`, "C1", "nav-row")}${link(`${icon("library")} Skills`, "C1", "nav-row")}<p class="nav-note">${state.itemCount} created in this demo</p>` : `<div class="nav-label">Rooms</div>${inaccessible ? `<p class="nav-note">Choose another conversation</p>` : `${link(`${icon("hash")} Weekly sync`, "P1", "nav-row")}${link(`${icon("hash")} Launch plan`, "K1", "nav-row")}`}<div class="nav-label"><span>Conversations</span><span>Metis</span></div>${link(`${icon("chat")} Weekly feedback Skill`, "C2", "nav-row")}`}
  <div class="account"><span class="avatar">AL</span> Ana Lima <small>Owner</small></div>`;
}
function productHeader(title, context) {
  return `<header class="product-header">${btn(icon("menu"), "open-navigation", "mobile-only icon-button", 'aria-label="Open navigation"')} ${icon(state.scene.startsWith("C") ? "chat" : "hash")}<h2 id="stage-title" tabindex="-1">${title}</h2><span class="context">${context}</span></header>`;
}
function composer(value = "", active = false, field = "request") {
  return `<div class="composer-wrap"><div class="composer"><label class="sr-only" for="composer-text">${field === "clarification" ? "Clarify your request" : "Your request"}</label><textarea id="composer-text" data-field="${field}" placeholder="${active ? "Add your request…" : "Message…"}" ${active ? "" : "disabled"}>${escapeHtml(value)}</textarea><div class="actions"><span class="muted small">${icon("lock")} ${state.scene.startsWith("C") ? "Only you and Metis" : "Visible to this Room"}</span>${active ? btn("Send", field === "clarification" ? "clarify" : "send", "primary") : '<span class="muted small">Mention an agent with @</span>'}</div></div><p>${state.scene.startsWith("C") ? "Personal conversations are not shared with your team." : "Mention an agent with @ to bring it into the conversation."}</p></div>`;
}
function creation() {
  const s = state;
  const objectLabel = s.object === "agent" ? "agent" : "Skill";
  const request = message("Ana Lima", escapeHtml(s.request), true);
  let content = "";
  if (s.scene === "C1") {
    content = `<div class="intro"><span class="badge">Skills</span><h2 class="space-top">Start with what you need</h2><p>Describe a reusable way of working. Review the configuration with Metis before you create it.</p></div><div class="card"><div class="card-content"><h3>Create a Skill</h3><p class="muted">Start from a conversation, then validate a proposal.</p>${btn(`${icon("chat")} From conversation`, "from-conversation", "primary")}</div></div>${s.outcome === "compose" ? notice("Your request is ready to edit", "Nothing has been sent. Send it when it says what you need.") : ""}`;
    return (
      productHeader(
        s.outcome === "compose" ? "New conversation" : "Skills",
        s.outcome === "compose" ? "Metis · Personal" : "Library",
      ) +
      `<div class="product-body">${s.outcome === "compose" ? `<div class="intro"><h2>What would you like to create?</h2><p>Your request is ready below. Edit it, then send it to Metis.</p></div>` : content}</div>${s.outcome === "compose" ? composer(s.request, true) : ""}`
    );
  }
  if (s.scene === "C2")
    content =
      request +
      message("Metis", "Should this summarize only the feedback you provide, and include a source for every finding?") +
      `<div class="working">${icon("spark")}<span>Metis is preparing your ${objectLabel}…<br><small class="muted">Nothing has been created.</small></span>${btn("Stop", "stop")}</div>${btn("Preview prepared proposal", "proposal", "primary")}`;
  if (s.scene === "C3") {
    const config = s.editor
      ? `<label class="field">Name<input data-field="name" value="${escapeHtml(s.name)}"></label><label class="field">Instructions<textarea data-field="instructions">${escapeHtml(s.instructions)}</textarea></label>`
      : fields([
          ["Name", escapeHtml(s.name)],
          ["Description", "A sourced summary of weekly feedback."],
          ["When to use", "When asked to summarize supplied feedback."],
          ["Instructions", escapeHtml(s.instructions)],
          ["Tools", "None"],
          ...(s.object === "agent"
            ? [
                ["Knowledge", "None selected"],
                ["Skills", "Weekly feedback synthesis"],
                ["Behavior", "Answer when asked; no external actions."],
              ]
            : []),
        ]);
    content =
      request +
      message(
        "Metis",
        `Here is a ${objectLabel} proposal.${s.clarification ? ` Your clarification: ${escapeHtml(s.clarification)}` : ""} Review it before creating it.`,
      ) +
      `<section class="card"><div class="card-title"><h3>${s.editor ? "Edit draft configuration" : `${objectLabel === "Skill" ? "Skill" : "Agent"} proposal`}</h3><span class="badge">Not created</span></div><div class="card-content">${config}<p class="small muted">${s.object === "skill" ? "A Skill describes how to work. It does not grant access to knowledge." : "Only permitted choices are shown. Creating an agent still requires permission."}</p></div><div class="card-footer">${btn("Validate and create", "validate", "primary")}${s.editor ? btn("Return to proposal", "return-proposal") : btn("Edit first", "edit")}${btn("Discard", "discard")}</div></section>`;
  }
  if (s.scene === "C4")
    content =
      notice(
        `${objectLabel === "Skill" ? "Skill" : "Agent"} created`,
        `${escapeHtml(s.name)} is in Library.`,
        "success",
      ) +
      `<section class="card"><div class="card-title"><h3>${escapeHtml(s.name)}</h3><span class="badge">${objectLabel}</span></div><div class="card-content">${fields(
        [
          ["Destination", `Library / ${s.object === "agent" ? "Agents" : "Skills"}`],
          ["Created items", String(s.itemCount)],
          ["Instructions", escapeHtml(s.instructions)],
        ],
      )}</div><div class="card-footer">${btn("Open in Library", "open-library", "primary")}</div></section>` +
      (s.outcome === "library"
        ? notice("Library item opened", "This is the same item you just created. The count is still one.", "success")
        : "");
  if (s.scene === "C5")
    content = `${notice(
      "Couldn’t create this item",
      "Your permission or an available option changed. Nothing was created. Review the options you can currently use.",
      "error",
    )}<div class="actions">${link("Return to request", "C1")}${link("Review a new proposal", "C3")}</div>`;
  if (s.scene === "C6")
    content =
      request +
      notice(
        s.outcome === "discarded" ? "Proposal discarded" : "Ana stopped Metis",
        `No ${objectLabel} was created. Your personal conversation remains.`,
      ) +
      `<div class="actions">${link("Return to request", "C1")}${link("Start a new request", "C1")}</div>`;
  return (
    productHeader(
      s.outcome === "library"
        ? `${objectLabel === "Skill" ? "Skills" : "Agents"} / ${escapeHtml(s.name)}`
        : "Weekly feedback Skill",
      s.outcome === "library" ? "Library" : "Metis · Personal",
    ) +
    `<div class="product-body">${content}</div>${s.scene === "C2" ? composer(s.clarification, true, "clarification") : ""}`
  );
}

function approval() {
  const outcome = state.outcome;
  const status =
    { "": "Awaiting approval", running: "Approved · running", done: "Done", declined: "Declined", expired: "Expired" }[
      outcome
    ] || "Awaiting approval";
  return `<section class="card"><div class="card-title"><h3>${icon("tool")} Create an issue</h3><span class="badge">${status}</span></div><div class="card-content">${fields(
    [
      ["Tool", "Linear"],
      ["Operation", "Create issue"],
      ["Account", "Ana’s personal account"],
      ["Team", "Product"],
      ["Title", "Review onboarding feedback"],
      ["Description", "Review the recurring first-week questions in this Room."],
      ["Decides", "Ana Lima · account owner"],
      ["Deadline", "Today, 10:00 AM"],
    ],
  )}<p class="small muted">Your help request did not authorize this action.</p>${outcome === "running" ? notice("Approved by Ana", "The exact action is running. Stopping the run now may not prevent this action.") : outcome === "done" ? notice("Issue created in this simulation", "Product / Review onboarding feedback · no real Linear call was made.", "success") : outcome === "declined" || outcome === "expired" ? notice(status, "Nothing was done in Linear.") : state.viewer === "reader" ? notice("Waiting for Ana", "Only the owner of this personal account can decide.") : ""}</div>${!outcome && state.viewer === "member" ? `<div class="card-footer">${btn("Approve this action", "approve", "primary")}${btn("Decline", "decline-action")}</div>` : outcome === "running" ? `<div class="card-footer">${btn("Preview completion", "finish", "primary")}${btn("Stop Atlas", "stop")}</div>` : ""}</section>`;
}
function proactive() {
  const s = state;
  let content = message("Ana Lima", "We have feedback from the first week. What are the recurring questions?", true);
  if (s.scene === "P1")
    content += `<p class="muted small">Bruno Lima · 9:42 AM</p><div class="bubble">Let’s bring the feedback together before planning the next improvements.</div>${s.paused ? notice("Suggestions paused", "You can resume suggestions when you want.") : ""}`;
  if (s.scene === "P2" && s.viewer === "member")
    content += `<div class="offer"><span class="badge">${icon("lock")} Only you</span><h3 class="space-top-small">Atlas may be able to help</h3><p>Ask Atlas to summarize the feedback in this Room.</p><div class="actions">${btn("Ask Atlas", "accept-help", "primary")}${btn("Not now", "not-now")}</div></div>`;
  if (s.scene === "P2" && s.viewer === "reader")
    content += `<p class="muted small">Bruno Lima · 9:42 AM · Let’s bring the feedback together before planning the next improvements.</p>`;
  if (s.scene === "P3")
    content += message(
      "Atlas",
      `<div class="offer"><span class="badge">Visible to the Room</span><p>I can pull together the recurring questions from this week’s feedback.</p>${s.viewer === "member" ? `<div class="actions">${btn("Answer", "accept-help", "primary")}${btn("Not now", "not-now")}</div>` : "<p>Waiting for an eligible member to respond.</p>"}</div>`,
    );
  if (["P4", "P5"].includes(s.scene) && s.mode !== "direct")
    content += message("Ana Lima", "@Atlas summarize the recurring questions from this week’s feedback.", true);
  if (s.scene === "P4")
    content += `<div class="working">${icon("spark")}<span>Atlas is working…<br><small class="muted">${s.mode === "direct" ? "Direct response · enabled for this preview" : "Help requested by Ana"}</small></span>${s.viewer === "member" ? btn("Stop", "stop") : ""}</div>${btn("Preview action request", "action", "primary")}`;
  if (s.scene === "P5")
    content +=
      message(
        "Atlas",
        "I found a recurring onboarding question. I can create a follow-up issue if you approve the exact action below.",
      ) + approval();
  if (s.scene === "P6") {
    const outcomes = {
      dismissed: ["Offer dismissed", "No run started. This does not pause future suggestions."],
      expired: ["Offer expired", "No response was requested. You can ask Atlas again when needed."],
      paused: ["Suggestions paused", "Future suggestions are paused. This is a separate control from Stop."],
      stopped: [
        "Ana stopped Atlas",
        "No response was posted. No external action had started. Future suggestions are unchanged.",
      ],
      "action-started": [
        "Ana stopped Atlas",
        "The Linear action had already started and may have completed. Check its result before trying again. No further response will be posted.",
      ],
      "no-access": ["Room unavailable", "You cannot view this conversation."],
      off: ["Suggestions off", "No suggestion or offer will appear in this preview."],
    };
    const [title, copy] = outcomes[s.outcome] || outcomes.dismissed;
    content =
      s.outcome === "no-access"
        ? notice(title, copy)
        : content +
          notice(title, copy) +
          `<div class="actions">${s.paused ? btn("Resume suggestions", "resume", "primary") : link("Return to conversation", "P1")}</div>`;
  }
  return (
    productHeader(
      s.outcome === "no-access" ? "Conversation" : "Weekly sync",
      s.viewer === "reader" ? "Bruno · Reader" : "Ana · Member",
    ) +
    `<div class="product-body">${content}</div>` +
    (s.outcome === "no-access" ? "" : composer())
  );
}
const learning = "Keep the first launch focused on one clear first-week journey before expanding the invitation.";
function origin() {
  return `<details><summary>View source conversation</summary><blockquote><strong>Ana Lima · Launch plan · 9:35 AM</strong><p>Let’s invite the pilot team after the first-week guide is reviewed.</p><strong>Bruno Lima · 9:37 AM</strong><p>Agreed. One clear first step before a broader launch.</p></blockquote></details>`;
}
function conceptCard(accepted = false) {
  const audience =
    state.audience === "room"
      ? "Launch plan · Ana and Bruno"
      : state.audience === "collection"
        ? "Product playbook · Ana, Bruno and Clara"
        : "Not selected";
  return `<section class="card"><div class="card-title"><h3>${accepted ? "Accepted-version preview" : "Possible learning"}</h3><span class="badge">Concept proposal</span></div><div class="card-content"><p>${learning}</p>${fields(
    [
      ["Origin", "Launch plan · Ana and Bruno · Today, 9:35–9:37 AM"],
      ["Audience", audience],
      ["Review", "Authority and process to be decided"],
      ["Version", accepted ? "1 · simulated review" : "Draft · not incorporated"],
    ],
  )}${origin()}<p class="small muted">A concept for review. No shared memory has been saved.</p></div></section>`;
}
function knowledge() {
  const s = state;
  let content = "";
  if (s.scene === "K1")
    content =
      message("Ana Lima", "What should we finish before inviting the pilot team?", true) +
      message(
        "Atlas",
        `<p>The first-week guide needs a final review before the pilot invitation. That is the remaining launch prerequisite in the notes.</p>${btn(`${icon("library")} Launch readiness notes · Source 1`, "show-source", "source-link")}`,
      ) +
      `<section class="card"><div class="card-title"><h3>Knowledge</h3><span class="badge">Read-only</span></div><div class="card-content">${fields(
        [
          ["Atlas", "Product playbook · Collection"],
          ["Access", "All active Room members can read it"],
          ["Search scope", "Atlas’s own Collections"],
        ],
      )}<p class="small muted">Knowledge is brought by active agents. A Skill does not grant access to Collections.</p>${s.outcome === "source" ? `<blockquote><strong>Launch readiness notes</strong><p>Review the first-week guide, then invite the pilot team.</p><p class="small">Product playbook · Available to Ana and Bruno</p></blockquote>` : ""}</div></section>`;
  if (s.scene === "K2")
    content = `<section class="card"><div class="card-title"><h3>Knowledge</h3><span class="badge">Needs access</span></div><div class="card-content">${notice("Atlas is suspended in this Room", "Some required knowledge is not available to every active member. Request access to continue.")}<p class="small muted">Request access to resolve the missing permission. Atlas cannot answer using this knowledge while suspended.</p>${btn("Request access", "request-access", "primary")}</div></section>`;
  if (s.scene === "K3")
    content = message("Ana Lima", "We should remember why we chose a smaller pilot.", true) + conceptCard();
  if (s.scene === "K4")
    content = `<section class="card"><div class="card-title"><h3>Who could use this learning?</h3><span class="badge">Concept proposal</span></div><div class="card-content"><p>Compare two possible destinations. Neither has been chosen for the product.</p><button type="button" class="choice" data-action="audience-room" aria-pressed="${s.audience === "room"}"><strong>A · Keep it within the Room’s audience</strong><span>Launch plan · Ana and Bruno. A possible Room-scoped learning, separate from agent knowledge.</span></button><button type="button" class="choice" data-action="audience-collection" aria-pressed="${s.audience === "collection"}"><strong>B · Content in an existing Collection</strong><span>Product playbook · Ana, Bruno and Clara. Broader than the source conversation; explicit review of the audience is still needed.</span></button>${fields(
      [
        ["Origin", "Launch plan · Ana and Bruno"],
        ["Reviewer", "Who may review is undecided"],
        [
          "Selected",
          s.audience === "room"
            ? "A · Room audience preview"
            : s.audience === "collection"
              ? "B · Collection audience preview"
              : "No audience selected",
        ],
      ],
    )}<p class="small muted">These are modeling alternatives, not permission settings.</p></div><div class="card-footer">${btn("Continue to review preview", "preview-review", "primary")}</div></section>`;
  if (s.scene === "K5")
    content =
      s.outcome === "declined"
        ? notice("Proposal declined in this preview", "No learning is incorporated. Agent knowledge remains unchanged.")
        : conceptCard(s.outcome === "accepted");
  if (s.scene === "K5" && !s.outcome)
    content += s.audience
      ? `<div class="actions">${btn("Preview acceptance", "accept-learning", "primary")}${btn("Preview refusal", "decline-learning")}</div>`
      : notice("Choose an audience first", "No audience or review authority has been chosen for this concept.") +
        link("Compare audiences", "K4");
  if (s.scene === "K5" && s.outcome === "accepted")
    content += notice(
      "Version previewed",
      "This does not update a Collection or change any agent’s knowledge.",
      "success",
    );
  if (s.scene === "K6")
    content =
      s.outcome === "lost-access"
        ? notice(
            "Source unavailable",
            "You can no longer view this source or the proposed learning. Its content is hidden for you.",
          )
        : notice("Ana stopped Atlas", "Generation stopped before a learning was proposed. Nothing was incorporated.");
  return `${productHeader(s.outcome === "lost-access" ? "Conversation" : "Launch plan", s.outcome === "lost-access" ? "Unavailable" : "Knowledge")}<div class="product-body">${content}</div>`;
}

function reviewPanel() {
  const s = state;
  const meta = scenes[s.scene];
  const ids = Object.keys(scenes).filter((id) => id[0] === s.scene[0]);
  const index = ids.indexOf(s.scene);
  let freeplay = "";
  if (s.scene.startsWith("C"))
    freeplay = `<div class="actions">${btn("Try validation", "validate")}${btn("Try Stop", "stop")}${btn("Preview permission refusal", "refuse")}</div><label class="field space-top">Delivery being explored<select id="object-select"><option value="skill" ${s.object === "skill" ? "selected" : ""}>Skill · first delivery</option><option value="agent" ${s.object === "agent" ? "selected" : ""}>Agent · later delivery preview</option></select></label>`;
  if (s.scene.startsWith("P"))
    freeplay = `<label class="field">Exploratory mode<select id="mode-select"><option value="unselected" ${s.mode === "unselected" ? "selected" : ""}>Choose a mode to compare</option><option value="private" ${s.mode === "private" ? "selected" : ""}>#527 · Private suggestion</option><option value="public" ${s.mode === "public" ? "selected" : ""}>#527 · Public offer</option><option value="direct" ${s.mode === "direct" ? "selected" : ""}>#528 · Opt-in direct response</option></select></label><label class="field">Viewer<select id="viewer-select"><option value="member" ${s.viewer === "member" ? "selected" : ""}>Ana · active member / account owner</option><option value="reader" ${s.viewer === "reader" ? "selected" : ""}>Bruno · reader / not account owner</option></select></label><div class="actions space-top">${btn("Pause future suggestions", "pause")}${btn("Expire offer", "expire-offer")}${btn("No access", "no-access")}${s.scene === "P5" && !s.outcome ? btn("Expire approval", "expire-action") : ""}${s.scene === "P4" || (s.scene === "P5" && !s.outcome) ? btn("Try Stop", "stop") : ""}${s.scene === "P6" ? btn("Stop after action started", "started-stop") : ""}</div>`;
  if (s.scene.startsWith("K"))
    freeplay = `<div class="actions">${link("Compare audiences", "K4")}${btn("Stop before proposal", "stop-learning")}${btn("Lose source access", "lose-access")}${s.scene === "K5" ? btn("Preview refusal", "decline-learning") : ""}</div>`;
  const stateRows = s.scene.startsWith("C")
    ? [
        ["Library items", s.itemCount],
        ["Run", s.scene === "C2" ? "Preparing" : "Not running"],
        ["Configuration", s.editor ? "Editing draft" : s.itemCount ? "Created" : "Not created"],
      ]
    : s.scene.startsWith("P")
      ? [
          [
            "Help",
            s.scene === "P4" || s.scene === "P5"
              ? s.mode === "direct"
                ? "Direct preview"
                : "Accepted"
              : "Not running",
          ],
          [
            "Action",
            s.scene === "P5"
              ? s.outcome || "Needs approval"
              : s.outcome === "action-started"
                ? "May have completed"
                : "None",
          ],
          ["Suggestions", s.paused ? "Paused" : "Unchanged"],
        ]
      : [
          [
            "Audience",
            s.audience === "room" ? "Room preview" : s.audience === "collection" ? "Collection preview" : "Not chosen",
          ],
          [
            "Review",
            s.outcome === "accepted"
              ? "Acceptance preview"
              : s.outcome === "declined"
                ? "Refusal preview"
                : "Undecided",
          ],
          ["Shared memory", "Not implemented"],
        ];
  return `<details id="review-details" ${reviewDetails.open ? "open" : ""}><summary>Review guide · ${s.scene} ${icon("chevron")}</summary><div class="review-inner"><nav class="state-links" aria-label="Journey states">${ids.map((id) => `<a href="${urlFor(id)}" data-scene="${id}" ${id === s.scene ? 'aria-current="step"' : ""}><span>${id}</span><span>${scenes[id].title}</span></a>`).join("")}</nav><section class="review-block"><div class="review-status"><span class="badge">${meta.kind}</span><a href="https://github.com/try-agora-ai/agora/issues/${meta.source}" target="_blank" rel="noreferrer">#${meta.source}</a></div><p>${meta.role}</p><h3 class="space-top">What changes here</h3><p>${meta.consequence}</p></section><section class="review-block"><h3>Current state</h3><dl class="review-state">${stateRows.map(([key, value]) => `<div><dt>${key}</dt><dd>${value}</dd></div>`).join("")}</dl></section><section class="review-block"><h3>Try another consequence</h3>${freeplay}</section><section class="review-block"><h3>Question for the founder</h3><p>${meta.question}</p></section><div class="guide-controls">${link(`Next: ${meta.next} · ${scenes[meta.next].title}`, meta.next)}${index ? link(`Previous: ${ids[index - 1]}`, ids[index - 1]) : ""}</div><p class="small muted">Guided links reopen known fixtures; product buttons change the current simulation. Data resets on reload. Nothing reaches a real service.</p></div></details>`;
}

function render(moveFocus = false) {
  const focused = document.activeElement?.id;
  document.documentElement.dataset.theme = theme;
  document.title = `Agora · ${state.scene} · ${scenes[state.scene].title}`;
  document.querySelector("#theme-button").textContent = theme === "light" ? "Dark theme" : "Light theme";
  const questions = {
    C: "When does a conversation become a configuration you understand and choose to create?",
    P: "Can you accept timely help without accidentally approving an external action?",
    K: "Is accessible knowledge enough, or should a reviewed learning become reusable content?",
  };
  document.querySelector("#question").textContent = questions[state.scene[0]];
  for (const a of document.querySelectorAll(".journeys a")) {
    if (a.dataset.scene[0] === state.scene[0]) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
    a.href = urlFor(a.dataset.scene);
  }
  document.querySelector("#sidebar").innerHTML = sidebarContent();
  document.querySelector("#mobile-sidebar").innerHTML = sidebarContent(true);
  const destination = state.scene.startsWith("C")
    ? state.scene === "C1" && state.outcome !== "compose"
      ? "C1"
      : "C2"
    : state.scene.startsWith("P")
      ? "P1"
      : "K1";
  for (const nav of document.querySelectorAll(".sidebar")) {
    const selected = [...nav.querySelectorAll(".nav-row[data-scene]")]
      .reverse()
      .find((node) => node.dataset.scene === destination);
    selected?.setAttribute("aria-current", "page");
  }
  document.querySelector("#product").innerHTML = state.scene.startsWith("C")
    ? creation()
    : state.scene.startsWith("P")
      ? proactive()
      : knowledge();
  if (state.note)
    document
      .querySelector(".product-body")
      .insertAdjacentHTML("afterbegin", `<div class="notice" role="status"><div>${escapeHtml(state.note)}</div></div>`);
  document.querySelector("#review").innerHTML = reviewPanel();
  document.querySelector("#review-details").addEventListener("toggle", (event) => {
    reviewDetails.open = event.currentTarget.open;
  });
  document.querySelector("#announcement").textContent = `${state.scene}. ${scenes[state.scene].title}. ${state.note}`;
  if (moveFocus) document.querySelector("#stage-title").focus({ preventScroll: true });
  else if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

document.addEventListener("input", (event) => {
  if (event.target.dataset.field) state = { ...state, [event.target.dataset.field]: event.target.value };
});
document.addEventListener("change", (event) => {
  if (event.target.id === "mode-select") {
    const mode = event.target.value;
    state = machine.initial(mode === "direct" ? "P4" : mode === "public" ? "P3" : mode === "private" ? "P2" : "P1", {
      mode,
      viewer: state.viewer,
    });
    updateAddress();
    render(true);
  }
  if (event.target.id === "viewer-select") {
    state = { ...state, viewer: event.target.value };
    updateAddress();
    render(true);
  }
  if (event.target.id === "object-select") {
    state = machine.initial("C3", { object: event.target.value });
    updateAddress();
    render(true);
  }
});
document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-scene], [data-action], #theme-button, #reset-button");
  if (!target) return;
  if (target.matches("a") && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
  if (target.dataset.scene) {
    event.preventDefault();
    document.querySelector("#sidebar-dialog").close();
    go(target.dataset.scene);
    return;
  }
  if (target.id === "theme-button") {
    theme = theme === "light" ? "dark" : "light";
    updateAddress();
    render();
    return;
  }
  if (target.id === "reset-button") {
    state = machine.initial(`${state.scene[0]}1`);
    updateAddress();
    render(true);
    return;
  }
  const action = target.dataset.action;
  if (action === "open-navigation") {
    target.focus();
    document.querySelector("#sidebar-dialog").showModal();
    return;
  }
  if (action === "close-navigation") {
    document.querySelector("#sidebar-dialog").close();
    return;
  }
  const fixtureActions = {
    "from-conversation": { scene: "C1", outcome: "compose" },
    "open-library": { outcome: "library" },
    "show-source": { outcome: "source" },
    "expire-offer": { scene: "P6", outcome: "expired" },
    "no-access": { scene: "P6", outcome: "no-access" },
    "started-stop": { scene: "P6", outcome: "action-started" },
    "lose-access": { scene: "K6", outcome: "lost-access", audience: "" },
    "stop-learning": { scene: "K6", outcome: "stopped", audience: "" },
  };
  if (fixtureActions[action]) {
    state = { ...state, ...fixtureActions[action], note: "" };
    updateAddress();
    render(true);
    return;
  }
  if (action?.startsWith("audience-")) {
    dispatch("audience", action.slice(9));
    return;
  }
  dispatch(action);
});
document.querySelector("#sidebar-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  event.currentTarget.close();
  document.querySelector("#product [data-action=open-navigation]").focus();
});
window.addEventListener("popstate", () => {
  state = readRoute();
  theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
  render(true);
});
render();
