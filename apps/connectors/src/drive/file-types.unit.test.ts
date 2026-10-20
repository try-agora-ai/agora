import { expect, it } from "vitest";
import { driveItemOf } from "./file-types.ts";

const MB = 1024 * 1024;

// fails if: a type of the list (D2 of epic #2) is left out, a type outside it is indexed, or a file past 50 MB is read
it.each([
  { name: "a folder", mimeType: "application/vnd.google-apps.folder", file: "Plans", want: { kind: "folder" } },
  {
    name: "a Google Doc",
    mimeType: "application/vnd.google-apps.document",
    file: "Plan",
    want: { kind: "google_doc" },
  },
  {
    name: "a Google Slides",
    mimeType: "application/vnd.google-apps.presentation",
    file: "Deck",
    want: { kind: "google_slides" },
  },
  {
    name: "a Google Sheet",
    mimeType: "application/vnd.google-apps.spreadsheet",
    file: "Budget",
    want: { kind: "google_sheet" },
  },
  { name: "a PDF", mimeType: "application/pdf", file: "a.pdf", size: 49 * MB, want: { kind: "pdf" } },
  {
    name: "a DOCX",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    file: "a.docx",
    want: { kind: "docx" },
  },
  {
    name: "a PPTX",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    file: "a.pptx",
    want: { kind: "pptx" },
  },
  { name: "a CSV", mimeType: "text/csv", file: "a.csv", want: { kind: "csv" } },
  { name: "a Markdown file", mimeType: "text/markdown", file: "a.md", want: { kind: "md" } },
  { name: "a Markdown file Drive took as text", mimeType: "text/plain", file: "README.md", want: { kind: "md" } },
  { name: "a text file", mimeType: "text/plain", file: "notes.txt", want: { kind: "txt" } },
  { name: "a text file without extension", mimeType: "text/plain", file: "NOTES", want: { kind: "txt" } },
  { name: "an image", mimeType: "image/png", file: "a.png", want: { skip: "unsupported_type" } },
  { name: "an audio", mimeType: "audio/mpeg", file: "a.mp3", want: { skip: "unsupported_type" } },
  { name: "a video", mimeType: "video/mp4", file: "a.mp4", want: { skip: "unsupported_type" } },
  { name: "code", mimeType: "text/x-python", file: "deploy.py", want: { skip: "unsupported_type" } },
  { name: "code Drive took as text", mimeType: "text/plain", file: "deploy.sh", want: { skip: "unsupported_type" } },
  {
    name: "JavaScript",
    mimeType: "application/javascript",
    file: "app.js",
    want: { skip: "unsupported_type" },
  },
  {
    name: "a Google Form",
    mimeType: "application/vnd.google-apps.form",
    file: "Survey",
    want: { skip: "unsupported_type" },
  },
  {
    name: "a shortcut",
    mimeType: "application/vnd.google-apps.shortcut",
    file: "Plan",
    want: { skip: "unsupported_type" },
  },
  { name: "a PDF of 50 MB", mimeType: "application/pdf", file: "a.pdf", size: 50 * MB, want: { kind: "pdf" } },
  {
    name: "a PDF past 50 MB",
    mimeType: "application/pdf",
    file: "a.pdf",
    size: 50 * MB + 1,
    want: { skip: "too_large" },
  },
  { name: "a text file past 50 MB", mimeType: "text/plain", file: "a.txt", size: 60 * MB, want: { skip: "too_large" } },
  {
    name: "an image past 50 MB",
    mimeType: "image/png",
    file: "a.png",
    size: 60 * MB,
    want: { skip: "unsupported_type" },
  },
])("what the sync does with $name", ({ mimeType, file, size, want }) => {
  expect(driveItemOf({ mimeType, name: file, size: size === undefined ? undefined : String(size) })).toEqual(want);
});
