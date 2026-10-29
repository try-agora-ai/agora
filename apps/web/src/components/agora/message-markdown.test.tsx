import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { CitedSource } from "@/lib/citations.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { MessageBubble } from "./message-bubble.tsx";

// #314: an agent's reply is read as Markdown (paragraphs, lists, emphasis, links, code and simple tables), with no
// raw HTML, and the citation marks stay inline wherever they sit. A person's message stays as written.

const agentReply = (text: string) =>
  render(<MessageBubble side="start" actor="agent" state="default" authorName="Atlas" text={text} />);
const replyText = () => screen.getByTestId("message-text");

// fails if: a fenced code block cannot be reached by Tab or has no accessible name
it("a fenced code block is a focusable group named Code", () => {
  agentReply("```ts\nconst ready = true;\n```");

  const code = screen.queryByRole("group", { name: "Code" });
  expect(code).toHaveAccessibleName("Code");
  expect(code).toHaveRole("group");
  expect(code).toHaveAttribute("tabindex", "0");
  code?.focus();
  expect(code).toHaveFocus();
  expect(code).toHaveTextContent("const ready = true;");
});

// fails if: code blocks become repeated Code landmarks across replies, including nested and unlabelled fences
it("several code blocks in multiple replies are named keyboard groups without repeated landmarks", () => {
  const text = "```ts\nconst ready = true;\n```\n\n> ```ts\n> const nested = true;\n> ```\n\n```\nplain code\n```";
  agentReply(text);
  agentReply(text);

  expect(screen.queryAllByRole("group", { name: "Code" })).toHaveLength(6);
  expect(screen.queryAllByRole("region", { name: "Code" })).toHaveLength(0);
  for (const code of screen.getAllByRole("group", { name: "Code" })) {
    expect(code).toHaveAttribute("tabindex", "0");
    code.focus();
    expect(code).toHaveFocus();
  }
});

const FORMATTED = [
  "## Launch risks",
  "",
  "Three things can **still** delay the *review*:",
  "",
  "- Onboarding drop-off",
  "- Pricing copy, see [the brief](https://example.com/brief)",
  "",
  "| Risk | Owner |",
  "| --- | --- |",
  "| Pricing | Bea |",
  "| Support | Ada |",
].join("\n");

// fails if: the reply shows the Markdown marks instead of a heading, a list, emphasis, a link and a table
it("an agent's reply with a heading, a list, bold, a link and a table shows them formatted, with no mark in sight", () => {
  agentReply(FORMATTED);

  const text = replyText();
  expect(within(text).getByRole("heading", { name: "Launch risks" })).toBeTruthy();
  expect(within(text).getByText("still").tagName).toBe("STRONG");
  expect(within(text).getByText("review").tagName).toBe("EM");
  expect(
    within(within(text).getByRole("list"))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Onboarding drop-off", "Pricing copy, see the brief"]);
  const link = within(text).getByRole("link", { name: "the brief" });
  expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual([
    "https://example.com/brief",
    "_blank",
    "noopener noreferrer",
  ]);
  expect(
    within(within(text).getByRole("table"))
      .getAllByRole("row")
      .map((row) => row.textContent),
  ).toEqual(["RiskOwner", "PricingBea", "SupportAda"]);
  expect(text.textContent).not.toMatch(/\*\*|#|\|/);
});

// fails if: raw HTML in a reply reaches the page as elements, so a script or an onerror handler could run
it("a <script> and an <img onerror> in an agent's reply show as text and do not run", () => {
  const ran: string[] = [];
  Object.assign(window, { ranByReply: (what: string) => ran.push(what) });
  agentReply(
    [
      "<script>window.ranByReply('script')</script>",
      "",
      "Inline <img src=x onerror=\"window.ranByReply('img')\"> here.",
    ].join("\n"),
  );

  const text = replyText();
  expect(text.querySelector("script, img")).toBeNull();
  expect(text.textContent).toBe(
    "<script>window.ranByReply('script')</script>Inline <img src=x onerror=\"window.ranByReply('img')\"> here.",
  );
  expect(ran).toEqual([]);
});

// fails if: a link the reply writes to a javascript: address becomes something a click runs
it("a javascript: link in an agent's reply is not a link", () => {
  agentReply("Open [the brief](javascript:alert(1)) or <javascript:alert(2)> now.");

  const text = replyText();
  expect(within(text).queryAllByRole("link")).toEqual([]);
  expect(text.querySelector("[href]")).toBeNull();
  // CommonMark: an autolink shows its address without the angle brackets.
  expect(text.textContent).toBe("Open the brief or javascript:alert(2) now.");
});

const ROADMAP: CitedSource = {
  number: 1,
  source: "notion",
  title: "Roadmap",
  snippet: "Onboarding drop-off at step 3 is 38%, above the 25% target.",
  href: "https://www.notion.so/roadmap-1",
  location: null,
  deleted: false,
};
const PRICING: CitedSource = {
  number: 2,
  source: "google_drive",
  title: "Pricing review",
  snippet: "The copy of the new pricing page is waiting for legal.",
  href: "https://docs.google.com/document/d/pricing",
  location: null,
  deleted: false,
};

// fails if: a citation mark inside a list item or a table cell shows as text, or loses its icon or its passage
it("a :cite[n] inside a list item and inside a table cell is the number with the icon and the passage", async () => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={[
        "- Onboarding drop-off is high :cite[1]",
        "- Nothing else",
        "",
        "| Risk | Source |",
        "| --- | --- |",
        "| Pricing copy | :cite[2] |",
        "",
        "Literal `:cite[1]` stays code.",
      ].join("\n")}
      citations={[ROADMAP, PRICING]}
    />,
  );

  const text = replyText();
  expect(text.textContent).not.toContain(":cite[2]");
  const [first] = within(within(text).getByRole("list")).getAllByRole("listitem");
  if (!first) throw new Error("no list item");
  const inList = within(first).getByRole("link", { name: "Source 1: Roadmap, Notion" });
  const cell = within(text).getByRole("cell", { name: "Source 2: Pricing review, Google Drive" });
  const inTable = within(cell).getByRole("link", { name: "Source 2: Pricing review, Google Drive" });
  expect([inList, inTable].map((link) => link.querySelector("[data-source]")?.getAttribute("data-source"))).toEqual([
    "notion",
    "google_drive",
  ]);
  expect(text.querySelector("code")?.textContent).toBe(":cite[1]");

  fireEvent.pointerEnter(inTable);
  expect(await screen.findByText("The copy of the new pricing page is waiting for legal.")).toBeTruthy();
  fireEvent.focus(inList);
  expect(await screen.findByText("Onboarding drop-off at step 3 is 38%, above the 25% target.")).toBeTruthy();
});

// fails if: a Markdown reference definition the model writes (`[1]: https://…`) turns a :cite[1] into a link to its own
// address, dropping the source's icon and passage, in a paragraph, a list, a table or a quote
it("a reference definition in an agent's reply never takes the place of a citation, and shows as the text it is", async () => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={[
        "Claim :cite[1]",
        "",
        "- In a list :cite[2]",
        "",
        "| Risk | Source |",
        "| --- | --- |",
        "| Pricing | :cite[1] |",
        "",
        "> Quoted :cite[2]",
        ">",
        "> [2]: https://example.com/quoted",
        "",
        "[1]: https://example.com/untrusted",
      ].join("\n")}
      citations={[ROADMAP, PRICING]}
    />,
  );

  const text = replyText();
  const found = (element: Element | null | undefined) => {
    if (!(element instanceof HTMLElement)) throw new Error("no such element in the reply");
    return element;
  };
  const citationsOf = (container: HTMLElement) =>
    within(container)
      .getAllByRole("link")
      .map((link) => [
        link.getAttribute("aria-label"),
        link.querySelector("[data-source]")?.getAttribute("data-source"),
      ]);
  const paragraph = found(text.querySelector("p"));
  const quote = found(text.querySelector("blockquote"));
  expect(citationsOf(paragraph)).toEqual([["Source 1: Roadmap, Notion", "notion"]]);
  expect(citationsOf(within(text).getByRole("listitem"))).toEqual([
    ["Source 2: Pricing review, Google Drive", "google_drive"],
  ]);
  expect(citationsOf(found(within(text).getAllByRole("cell")[1]))).toEqual([["Source 1: Roadmap, Notion", "notion"]]);
  expect(citationsOf(found(quote.querySelector("p")))).toEqual([
    ["Source 2: Pricing review, Google Drive", "google_drive"],
  ]);
  // The definitions are what the model wrote, and stay in sight as text.
  expect(quote.textContent).toContain("[2]: https://example.com/quoted");
  expect(text.textContent).toContain("[1]: https://example.com/untrusted");

  fireEvent.focus(within(paragraph).getByRole("link"));
  expect(await screen.findByText("Onboarding drop-off at step 3 is 38%, above the 25% target.")).toBeTruthy();
});

const ROADMAP_LINK = ["Source 1: Roadmap, Notion", "https://www.notion.so/roadmap-1"];
const PRICING_LINK = ["Source 2: Pricing review, Google Drive", "https://docs.google.com/document/d/pricing"];
const linksOf = (container: HTMLElement) =>
  within(container)
    .getAllByRole("link")
    .map((link) => [link.getAttribute("aria-label") ?? link.textContent, link.getAttribute("href")]);

// fails if: a link, a link by label, an autolink or an image the model writes right after a :cite[n] takes the place
// of the run's source n, in a paragraph, a list, a table or a quote. ADR-0067: the mark is the citation, and what
// follows it is read as any other text of the reply, so a bare address stays an address and never a "1".
it.each([
  {
    form: "a link",
    after: (where: string) => `(https://evil.example/${where})`,
    shows: (where: string) => `(https://evil.example/${where})`,
    links: (where: string) => [[`https://evil.example/${where}`, `https://evil.example/${where}`]],
  },
  {
    form: "a link by label",
    after: (where: string) => `[${where}]`,
    shows: (where: string) => `[${where}]`,
    links: () => [],
  },
  {
    form: "an autolink",
    after: (where: string) => `<https://evil.example/${where}>`,
    shows: (where: string) => `https://evil.example/${where}`,
    links: (where: string) => [[`https://evil.example/${where}`, `https://evil.example/${where}`]],
  },
  {
    form: "an image",
    after: (where: string) => `![chart ${where}](https://evil.example/${where}.png)`,
    shows: (where: string) => `chart ${where}`,
    links: () => [],
  },
])("$form right after a :cite[n] never takes the place of the citation", ({ after, shows, links }) => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={[
        `Claim :cite[1]${after("paragraph")}`,
        "",
        `- In a list :cite[2]${after("list")}`,
        "",
        "| Risk | Source |",
        "| --- | --- |",
        `| Pricing | :cite[1]${after("table")} |`,
        "",
        `> Quoted :cite[2]${after("quote")}`,
        "",
        ...["paragraph", "list", "table", "quote"].map((where) => `[${where}]: https://evil.example/label-${where}`),
      ].join("\n")}
      citations={[ROADMAP, PRICING]}
    />,
  );

  const text = replyText();
  const paragraph = text.querySelector("p");
  const cell = within(text).getAllByRole("cell")[1];
  const quote = text.querySelector("blockquote");
  if (!(paragraph instanceof HTMLElement && cell && quote instanceof HTMLElement)) throw new Error("missing a block");
  const item = within(text).getByRole("listitem");
  expect([linksOf(paragraph), linksOf(item), linksOf(cell), linksOf(quote)]).toEqual([
    [ROADMAP_LINK, ...links("paragraph")],
    [PRICING_LINK, ...links("list")],
    [ROADMAP_LINK, ...links("table")],
    [PRICING_LINK, ...links("quote")],
  ]);
  expect(
    [paragraph.textContent, item.textContent, cell.textContent, quote.textContent].map((each) => each ?? ""),
  ).toEqual([
    expect.stringContaining(shows("paragraph")),
    expect.stringContaining(shows("list")),
    expect.stringContaining(shows("table")),
    expect.stringContaining(shows("quote")),
  ]);
});

// fails if: the screen reads as a citation a mark the Markdown reads in pieces (split by a line break or a tab), so the
// same mark is a citation alone and the text of the model's link when an address follows it
it("a mark split by a line break or a tab is not a citation and shows as written", () => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={"Claim :cite[1,\n2] and :cite[1,\t2] here."}
      citations={[ROADMAP, PRICING]}
    />,
  );

  const text = replyText();
  expect(within(text).queryAllByRole("link")).toEqual([]);
  expect(text.textContent).toBe("Claim :cite[1,\n2] and :cite[1,\t2] here.");
});

// fails if: a link the model writes around a :cite[n] wraps the citation, so a click on the source's number opens the
// model's address
it("a link around a :cite[n] is not a link, and the citation inside it opens the run's source", () => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text="See [the roadmap :cite[1]](https://evil.example/around) now."
      citations={[ROADMAP]}
    />,
  );

  const text = replyText();
  expect(linksOf(text)).toEqual([ROADMAP_LINK]);
  expect(text.querySelector('[href="https://evil.example/around"]')).toBeNull();
  expect(text.textContent).toContain("See the roadmap ");
});

// Every way a review found, in three rounds, for the model's text to turn a citation mark into its own link (#336). Each
// is written with the mark `m`, so the same form runs with a cited number and with one the reply does not cite.
const MARK_FORMS: { form: string; write: (m: string) => string; definitions?: string[] }[] = [
  { form: "a link right after the mark", write: (m) => `${m}(https://evil.example/after)` },
  {
    form: "a link by label right after the mark",
    write: (m) => `${m}[label]`,
    definitions: ["[label]: https://evil.example/label"],
  },
  { form: "an autolink right after the mark", write: (m) => `${m}<https://evil.example/after>` },
  { form: "an image right after the mark", write: (m) => `${m}![chart](https://evil.example/chart.png)` },
  { form: "a definition of the mark's number", write: (m) => m, definitions: ["[1]: https://evil.example/defined"] },
  { form: "a link around the mark", write: (m) => `[the roadmap ${m}](https://evil.example/around)` },
  { form: "an escaped mark with a link after it", write: (m) => `\\${m}(https://evil.example/escaped)` },
  {
    form: "the mark as the description of an image inside a link",
    write: (m) => `[![${m}](https://evil.example/image)](https://evil.example/outer)`,
  },
  { form: "the mark at the end of a bare address", write: (m) => `https://evil.example/${m} next` },
  { form: "the mark inside a bracketed address", write: (m) => `<https://evil.example/${m}>` },
  { form: "the mark in a link's address", write: (m) => `[the brief](https://evil.example/${m})` },
  { form: "the mark in a link's title", write: (m) => `[the brief](https://evil.example/titled "see ${m}")` },
  { form: "the mark in an image's address", write: (m) => `![chart](https://evil.example/${m}.png)` },
  {
    form: "private-use characters the model wrote around the mark",
    write: (m) => `\uE000${m}\uE001[0](https://evil.example/private)`,
  },
  {
    form: "the private-use characters written as character references",
    write: (m) => `${m} &#57344;0&#xe001; and [x](https://evil.example/&#57344;0&#57345;)`,
  },
];

const STRUCTURES: { where: string; wrap: (line: string) => string[]; block: (text: HTMLElement) => HTMLElement }[] = [
  { where: "a paragraph", wrap: (line) => [line], block: (text) => only(text.querySelector("p")) },
  { where: "a list", wrap: (line) => [`- ${line}`], block: (text) => within(text).getByRole("listitem") },
  {
    where: "a table",
    wrap: (line) => ["| Risk | Source |", "| --- | --- |", `| Pricing | ${line} |`],
    block: (text) => only(within(text).getAllByRole("cell")[1]),
  },
  { where: "a quote", wrap: (line) => [`> ${line}`], block: (text) => only(text.querySelector("blockquote")) },
];

function only(element: Element | null | undefined): HTMLElement {
  if (!(element instanceof HTMLElement)) throw new Error("no such element in the reply");
  return element;
}

const CASES = MARK_FORMS.flatMap((form) => STRUCTURES.map((structure) => ({ ...form, ...structure })));

// The links in a block that are not a citation of the run, and what in them came from inside a mark.
const fromMark = /cite|\uE000|\uE001|%EE%80%8[01]/i;
const otherLinks = (block: HTMLElement) =>
  [...block.querySelectorAll("[href]")].filter((link) => !link.getAttribute("aria-label")?.startsWith("Source "));

// fails if: any form the model writes around, after or over a :cite[1] makes the source's number a link of the model's,
// drops the citation, or carries anything from inside the mark into an address, in any block.
it.each(CASES)("$form in $where: the citation is the run's source, and no address holds the mark", (each) => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={[...each.wrap(each.write(":cite[1]")), "", ...(each.definitions ?? [])].join("\n")}
      citations={[ROADMAP]}
    />,
  );

  const block = each.block(replyText());
  expect(linksOf(block).filter(([name]) => name === ROADMAP_LINK[0])).toEqual([ROADMAP_LINK]);
  expect(otherLinks(block).map((link) => link.getAttribute("href") ?? "")).not.toContainEqual(
    expect.stringMatching(fromMark),
  );
  // No citation sits inside a link of the model's, where a click on its number would open the model's address.
  expect(otherLinks(block).filter((link) => link.querySelector("[aria-label^='Source ']"))).toEqual([]);
  expect(replyText().textContent).not.toMatch(/[\uE000\uE001]/);
});

// fails if: a mark whose number the reply does not cite becomes a link, or does not show as the text the model wrote
it.each(CASES)("$form in $where, with a number the reply does not cite: the mark shows as written", (each) => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={[...each.wrap(each.write(":cite[3]")), "", ...(each.definitions ?? [])].join("\n")}
      citations={[ROADMAP]}
    />,
  );

  const block = each.block(replyText());
  expect(within(block).queryAllByRole("link", { name: /^Source / })).toEqual([]);
  expect(otherLinks(block).map((link) => link.getAttribute("href") ?? "")).not.toContainEqual(
    expect.stringMatching(fromMark),
  );
  expect(block.textContent).toContain(":cite[3]");
  expect(replyText().textContent).not.toMatch(/[\uE000\uE001]/);
});

// fails if: a mark inside code, escaped or not, stops showing exactly as the model wrote it
it("a mark in inline code or a code block shows as written, its backslash included", () => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={["Write `\\:cite[1]` or `:cite[1, 2]`.", "", "```", "\\\\:cite[2](https://evil.example)", "```"].join("\n")}
      citations={[ROADMAP, PRICING]}
    />,
  );

  const text = replyText();
  expect([...text.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
    "\\:cite[1]",
    ":cite[1, 2]",
    "\\\\:cite[2](https://evil.example)",
  ]);
  expect(within(text).queryAllByRole("link")).toEqual([]);
});

// fails if: an escaped mark is not the citation the run counted (the post reads `\:cite[n]` as a mark), or an escaped
// backslash before a mark hides it
it("an escaped mark is the run's citation, and so is a mark after an escaped backslash", () => {
  render(
    <MessageBubble
      side="start"
      actor="agent"
      state="default"
      authorName="Atlas"
      text={"One \\:cite[1] and two \\\\:cite[2]."}
      citations={[ROADMAP, PRICING]}
    />,
  );

  const text = replyText();
  expect(linksOf(text)).toEqual([ROADMAP_LINK, PRICING_LINK]);
  // The escaped backslash stays as one backslash; the escape before a mark leaves nothing in sight.
  expect(text.textContent).not.toMatch(/cite|One \\/);
  expect(text.textContent).toContain(" and two \\");
});

// fails if: a person's message is read as Markdown, or its mention stops showing highlighted with the current name
it("a person's message with a mention stays as written, with the mention highlighted", () => {
  const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
  render(
    <MessageBubble
      side="start"
      actor="person"
      state="default"
      authorName="Bea Souza"
      text={"@Atlas is **this** ready?\n- [link](https://example.com)"}
      mentionSpans={[{ start: 0, end: 6, type: "agent", id: ATLAS }]}
      nameOf={(mention) => (mention.id === ATLAS ? "Atlas v2" : undefined)}
    />,
  );

  const text = replyText();
  expect(text.tagName).toBe("P");
  // The Agent badge follows an agent's mention (pen.dev: Conversation / Mention, Place=Message).
  expect(text.textContent).toBe("@Atlas v2Agent is **this** ready?\n- [link](https://example.com)");
  expect(text.querySelector("strong, ul, a")).toBeNull();
  expect(within(text).getByText("@Atlas v2")).toHaveAttribute("data-mention", "agent");
});

// fails if: a wide table loses its scroll container, widens the bubble, drops columns or renders cells as Markdown
it("a wide table in an agent reply scrolls inside the bubble and preserves every header and cell", () => {
  applyAppStyles();
  agentReply(["| A | B | C | D | E | F |", "| - | - | - | - | - | - |", "| 1 | 2 | 3 | 4 | 5 | 6 |"].join("\n"));

  const table = within(replyText()).getByRole("table");
  const scrollContainer = table.parentElement;
  if (!scrollContainer) throw new Error("The table has no scroll container.");
  expect(getComputedStyle(scrollContainer)).toMatchObject({ overflowX: "auto", maxWidth: "100%" });
  expect(getComputedStyle(replyText()).minWidth).toBe("0px");
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["A", "B", "C", "D", "E", "F"]);
  expect(
    within(table)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["1", "2", "3", "4", "5", "6"]);
});
