import { expect, it } from "vitest";
import type { NotionBlock, NotionPage, NotionProperty } from "../ports/notion-api.ts";
import { type BlockTree, pageSections, pageTitle, propertyValue } from "./render.ts";

// #251: a page of Notion becomes the Core's sections (ADR-0042): its blocks, the headings opening sections, and, for a
// row of a database, its properties first as "Property: value".

const text = (plain: string) => [{ plain_text: plain }];

let next = 0;
function block(type: string, content: Record<string, unknown>, children: BlockTree[] = []): BlockTree {
  next += 1;
  const value: NotionBlock = {
    object: "block",
    id: `block-${next}`,
    type,
    has_children: children.length > 0,
    parent: { type: "page_id", page_id: "page-1" },
    [type]: content,
  };
  return { block: value, children };
}

const paragraph = (plain: string, children: BlockTree[] = []) =>
  block("paragraph", { rich_text: text(plain) }, children);
const heading = (level: 1 | 2 | 3, plain: string) => block(`heading_${level}`, { rich_text: text(plain) });

function pageWith(properties: Record<string, NotionProperty>): NotionPage {
  return {
    object: "page",
    id: "page-1",
    parent: { type: "data_source_id", data_source_id: "ds-1", database_id: "db-1" },
    properties,
    url: null,
    created_time: "2026-09-01T00:00:00.000Z",
    last_edited_time: "2026-10-01T00:00:00.000Z",
    in_trash: false,
  };
}

const title = (plain: string): NotionProperty => ({ type: "title", title: [{ plain_text: plain }] });

// fails if: a heading does not open a section at its level, the text before it is lost, or nested blocks lose their
// place under their parent
it("the blocks of a page become sections: the text before the first heading, then one section per heading", () => {
  const blocks = [
    paragraph("Welcome to the team."),
    heading(1, "Onboarding"),
    block("bulleted_list_item", { rich_text: text("Laptop") }, [paragraph("Ask IT on day one.")]),
    block("numbered_list_item", { rich_text: text("Accounts") }),
    block("to_do", { rich_text: text("Sign the contract"), checked: true }),
    block("to_do", { rich_text: text("Meet the mentor"), checked: false }),
    heading(2, "Tools"),
    block("code", { rich_text: text("bun install"), language: "shell" }),
    block("quote", { rich_text: text("Ship small.") }),
    block("divider", {}),
    block("callout", { rich_text: text("Ask anything.") }),
    block("toggle", { rich_text: text("Details") }, [paragraph("Hidden until opened.")]),
    block("equation", { expression: "e=mc^2" }),
    block("bookmark", { url: "https://example.test", caption: text("Guide") }),
    block("table", {}, [
      block("table_row", { cells: [text("Name"), text("Role")] }),
      block("table_row", { cells: [text("Ada"), text("Owner")] }),
    ]),
    block("column_list", {}, [block("column", {}, [paragraph("Left column.")])]),
    block("child_page", { title: "Holidays" }),
    block("child_database", { title: "Tasks" }),
    heading(3, "Empty heading"),
  ];

  expect(pageSections(pageWith({ Name: title("Handbook") }), blocks)).toEqual([
    { level: 0, content: "Welcome to the team." },
    {
      level: 1,
      prefix: "# Onboarding",
      content: ["* Laptop", "- Ask IT on day one.", "Accounts", "[x] Sign the contract", "[ ] Meet the mentor"].join(
        "\n",
      ),
    },
    {
      level: 2,
      prefix: "## Tools",
      content: [
        "```shell bun install ```",
        "> Ship small.",
        "Ask anything.",
        "Details",
        "- Hidden until opened.",
        "e=mc^2",
        "[Guide](https://example.test)",
        "- ||Name | Role||",
        "- ||Ada | Owner||",
        "- - Left column.",
        "Holidays",
        "Child Database: Tasks",
      ].join("\n"),
    },
    { level: 3, prefix: "### Empty heading", content: "" },
  ]);
});

// fails if: a row of a database loses its properties, carries its title among them, or puts them after the body
it("a row of a database starts with its properties as Property: value, in the columns' order, without the title nor the empty ones", () => {
  const row = pageWith({
    Name: title("Launch the beta"),
    Status: { type: "status", status: { name: "In progress" } },
    Owner: { type: "people", people: [{ name: "Ada" }, { name: "Grace" }] },
    Due: { type: "date", date: { start: "2026-11-01", end: null } },
    Notes: { type: "rich_text", rich_text: [] },
    Tags: { type: "multi_select", multi_select: [{ name: "beta" }, { name: "launch" }] },
  });

  expect(pageSections(row, [paragraph("The beta opens to ten workspaces.")])).toEqual([
    {
      level: 0,
      content: ["Status: In progress", "Owner: Ada, Grace", "Due: 2026-11-01", "Tags: beta, launch"].join("\n"),
    },
    { level: 0, content: "The beta opens to ten workspaces." },
  ]);
  expect(pageTitle(row)).toBe("Launch the beta");
});

// fails if: a page without a title gets an empty one, or the pieces of a rich text are not joined as written
it("a page's title joins its pieces of text as written, and a page without one is Untitled", () => {
  expect(
    pageTitle(pageWith({ Name: { type: "title", title: [{ plain_text: "Road" }, { plain_text: "map Q4" }] } })),
  ).toBe("Roadmap Q4");
  expect(pageTitle(pageWith({ Name: { type: "title", title: [] } }))).toBe("Untitled");
});

// fails if: a type of property is written in another form than Dust's, or a value that is empty is written at all
it.each<{ property: NotionProperty; want: string | null }>([
  {
    property: { type: "rich_text", rich_text: [{ plain_text: "Due " }, { plain_text: "Friday" }] },
    want: "Due Friday",
  },
  { property: { type: "number", number: 42 }, want: "42" },
  { property: { type: "number", number: 0 }, want: "0" },
  { property: { type: "number", number: null }, want: null },
  { property: { type: "select", select: { name: "High" } }, want: "High" },
  { property: { type: "select", select: null }, want: null },
  { property: { type: "multi_select", multi_select: [] }, want: null },
  { property: { type: "status", status: { name: "Done" } }, want: "Done" },
  { property: { type: "date", date: { start: "2026-11-01", end: "2026-11-03" } }, want: "2026-11-01 - 2026-11-03" },
  { property: { type: "checkbox", checkbox: true }, want: "Yes" },
  { property: { type: "checkbox", checkbox: false }, want: "No" },
  { property: { type: "url", url: "https://example.test" }, want: "https://example.test" },
  { property: { type: "email", email: "ada@acme.test" }, want: "ada@acme.test" },
  { property: { type: "phone_number", phone_number: "+55 11 5555-0000" }, want: "+55 11 5555-0000" },
  { property: { type: "people", people: [] }, want: null },
  { property: { type: "formula", formula: { type: "string", string: "on track" } }, want: "on track" },
  { property: { type: "formula", formula: { type: "number", number: 3 } }, want: "3" },
  { property: { type: "formula", formula: { type: "boolean", boolean: false } }, want: "false" },
  { property: { type: "relation", relation: [{ id: "a1" }, { id: "b2" }] }, want: "notion-a1,notion-b2" },
  { property: { type: "unique_id", unique_id: { prefix: "TASK", number: 7 } }, want: "TASK-7" },
  { property: { type: "created_time", created_time: "2026-10-01T00:00:00.000Z" }, want: "2026-10-01T00:00:00.000Z" },
  { property: { type: "created_by", created_by: { name: "Ada" } }, want: "Ada" },
  {
    property: { type: "files", files: [{ name: "plan.pdf", external: { url: "https://files.test/plan.pdf" } }] },
    want: "[plan.pdf](https://files.test/plan.pdf)",
  },
  { property: { type: "rollup", rollup: { type: "number", number: 3 } }, want: null },
  { property: { type: "button", button: {} }, want: null },
])("a property of type $property.type is written as $want", ({ property, want }) => {
  expect(propertyValue(property)).toBe(want);
});
