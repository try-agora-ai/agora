import { expect, it } from "vitest";
import { agoraHelpTool } from "./agora-help.ts";

// #766, ADR-0083: the tool of the "Agora help" Skill reads the usage guide it is given, and nothing else.

const GUIDE = new Map([
  ["README", "# Agora help"],
  ["rooms", "# Rooms"],
  ["knowledge", "# Knowledge"],
]);
function read(args: Record<string, string>) {
  const tool = agoraHelpTool(GUIDE);
  if (!("parameters" in tool)) throw new Error("The guide's tool takes text arguments");
  return tool.execute(args, AbortSignal.timeout(1_000));
}

// fails if: the tool is named or offered other than the Skill's instructions say, or its page may not be left out
it("is read_agora_help, with an optional page named after the guide's pages", () => {
  const tool = agoraHelpTool(GUIDE);

  expect(tool.name).toBe("read_agora_help");
  expect(tool.description).toBe(
    "Reads a page of Agora's usage guide, which describes what Agora does today with the names on screen. Without a page, gives the guide's start and the names of its pages.",
  );
  expect("parameters" in tool && tool.parameters).toEqual({
    page: { description: "The page's name: knowledge, rooms.", optional: true },
  });
});

// fails if: without a page, or with an empty one, the tool does not give the guide's start and the names of its pages
it.each([{}, { page: "" }, { page: "  " }])("without a page (%j), it gives the start and the pages", async (args) => {
  expect(await read(args)).toEqual({
    content: "# Agora help\n\nThe pages of the guide: knowledge, rooms.",
    resultCount: 1,
  });
});

// fails if: a page is not given whole, as the guide has it
it("gives the page asked for, whole", async () => {
  expect(await read({ page: " knowledge " })).toEqual({ content: "# Knowledge", resultCount: 1 });
});

// fails if: a name that is not a page of the guide, as a path or a file of the workspace, gives anything but the names
it.each(["../package.json", "collections/sales", "README.md", "Knowledge"])(
  "a name that is not a page (%s) gives only the names of the pages",
  async (page) => {
    expect(await read({ page })).toEqual({
      content: `There is no page named "${page}". The pages of the guide: knowledge, rooms.`,
      resultCount: 0,
    });
  },
);
