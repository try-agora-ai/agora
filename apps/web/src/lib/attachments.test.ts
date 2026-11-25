import { expect, it } from "vitest";
import { ATTACHMENT_ACCEPT, attachmentProblem, fileTypeOf } from "./attachments.ts";

// #709: the composer refuses at once what the API would refuse, with the API's words.
const fileOf = (name: string, size = 1) => new File([new Uint8Array(size)], name);
const TYPE = "Send an image, a PDF, a text, Markdown or CSV file, or a Word, PowerPoint or Excel document.";

// fails if: a type the API takes is refused before it is sent, in any case or after another extension
it.each([
  "a.png",
  "a.jpg",
  "a.jpeg",
  "a.gif",
  "a.webp",
  "a.pdf",
  "a.txt",
  "a.md",
  "a.markdown",
  "a.csv",
  "a.docx",
  "a.pptx",
  "a.xlsx",
  "Board.JPEG",
  "Plan.v2.md",
])("%s may go with a message", (name) => {
  expect(attachmentProblem(fileOf(name))).toBeNull();
});

// fails if: a file the API refuses goes on its way, or the person is not told why
it.each([
  ["run.sh", TYPE],
  ["README", TYPE],
  ["Plan.md.sh", TYPE],
  ["Plan.", TYPE],
])("%s is refused: %s", (name, why) => {
  expect(attachmentProblem(fileOf(name))).toBe(why);
});

// fails if: the limit is not 10 MB to the byte
it("a file of 10 MB may go, and one byte more is refused", () => {
  expect(attachmentProblem(fileOf("a.pdf", 10 * 1024 * 1024))).toBeNull();
  expect(attachmentProblem(fileOf("a.pdf", 10 * 1024 * 1024 + 1))).toBe("Send a file of at most 10 MB.");
});

// fails if: the file chooser offers other types than the ones the composer takes
it("the file chooser offers the types a message takes", () => {
  expect(ATTACHMENT_ACCEPT.split(",")).toEqual([
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".pdf",
    ".txt",
    ".md",
    ".markdown",
    ".csv",
    ".docx",
    ".pptx",
    ".xlsx",
  ]);
});

// fails if: a name the API refuses for its length goes on its way, or one at the limit is refused
it("a name of 255 characters may go, and one of 256 is refused", () => {
  expect(attachmentProblem(fileOf(`${"a".repeat(252)}.md`))).toBeNull();
  expect(attachmentProblem(fileOf(`${"a".repeat(253)}.md`))).toBe("Use a file name of at most 255 characters.");
});

// fails if: a file's card shows the icon of another type, or a name with no known extension has no generic icon
it.each([
  ["photo.PNG", "image"],
  ["scan.jpeg", "image"],
  ["Plan.docx", "document"],
  ["notes.md", "document"],
  ["README.markdown", "document"],
  ["todo.txt", "document"],
  ["payroll.xlsx", "spreadsheet"],
  ["export.CSV", "spreadsheet"],
  ["review.pptx", "presentation"],
  ["contract.pdf", "pdf"],
  ["main.ts", "code"],
  ["data.json", "code"],
  ["archive.zip", "other"],
  ["no-extension", "other"],
  ["report.pdf.zip", "other"],
])("#1380: %s is shown as %s", (name, type) => {
  expect(fileTypeOf(name)).toBe(type);
});
