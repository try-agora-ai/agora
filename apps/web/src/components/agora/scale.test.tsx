import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { COLLECTION_COLUMNS } from "./collection-catalog-item.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { HistoryLoader } from "./history-loader.tsx";
import { MessageBubble } from "./message-bubble.tsx";
import { PEOPLE_COLUMNS } from "./person-row.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { RUN_COLUMNS } from "./run-row.tsx";
import { WorkingDots } from "./working-dots.tsx";

// #481: the measures, radii, shadows and colors of the web come from the scale and the tokens of index.css, read here
// from the app's own styles.

const style = (element: Element) => getComputedStyle(element);
const columnsOf = (className: string) => {
  const { container } = render(<div className={className} />);
  if (!container.firstElementChild) throw new Error("Nothing rendered");
  return style(container.firstElementChild).gridTemplateColumns;
};

// fails if: the person's own message stops using its token, or the bubble's width stops coming from the scale
it("the own message has the color of its token, and the bubble's width comes from the scale", () => {
  applyAppStyles();
  render(
    <>
      <MessageBubble side="end" actor="self" state="default" authorName="Ada Lovelace" text="Reading it now." />
      <MessageBubble side="start" actor="person" state="default" authorName="Bea Souza" text="The brief is ready." />
    </>,
  );

  // The bubble is the first box around the text with a background of its own.
  const bubbleOf = (text: string) => {
    let element: HTMLElement | null = screen.getByText(text);
    while (element && ["", "rgba(0, 0, 0, 0)"].includes(style(element).backgroundColor)) {
      element = element.parentElement;
    }
    return element;
  };
  const own = bubbleOf("Reading it now.");
  const other = bubbleOf("The brief is ready.");
  if (!own || !other) throw new Error("A message has no bubble");
  expect(style(own).backgroundColor).toBe("var(--message-own)");
  expect(style(other).backgroundColor).toBe("var(--muted)");
  // #1304: the column is the reading width and, beside a long bubble, the message's action bar.
  const ownColumn = own.closest("[data-message-body]")?.parentElement;
  const otherColumn = other.closest("[data-message-body]")?.parentElement;
  if (!ownColumn || !otherColumn) throw new Error("A bubble has no column");
  const width = "calc(var(--container-2xl) + (calc(var(--spacing) * 25)))";
  expect(style(ownColumn).maxWidth).toBe(width);
  expect(style(otherColumn).maxWidth).toBe(width);
  // #873: the current person's messages go to the end; everyone else keeps the left reading axis.
  expect(style(ownColumn).alignItems).toBe("flex-end");
  expect(style(otherColumn).alignItems).not.toBe("flex-end");
});

// fails if: the letter of a provider's mark leaves the type scale
it("the letter of the Linear mark is a step of the type scale", () => {
  applyAppStyles();
  const { container } = render(<ProviderMark provider="linear" />);

  const mark = container.querySelector('[data-provider="linear"]');
  if (!mark) throw new Error("No mark");
  expect(style(mark).fontSize).toBe("var(--text-lg)");
});

// fails if: a mark without a letter takes the letter's size or another provider's colors
it("a mark without a letter keeps its own colors and no letter size", () => {
  applyAppStyles();
  const { container } = render(<ProviderMark provider="files" />);

  const mark = container.querySelector('[data-provider="files"]');
  if (!mark) throw new Error("No mark");
  expect(style(mark).backgroundColor).toBe("var(--muted)");
  expect(style(mark).fontSize).not.toBe("var(--text-lg)");
});

// fails if: the working dots leave the spacing scale
it("the working dots measure steps of the spacing scale", () => {
  applyAppStyles();
  const { container } = render(<WorkingDots />);

  const dots = container.querySelector('[data-slot="working-dots"]');
  if (!dots) throw new Error("No dots");
  const { width, height, gap } = style(dots);
  expect({ width, height, gap }).toEqual({
    width: "calc(var(--spacing) * 5.25)",
    height: "calc(var(--spacing) * 1.25)",
    gap: "calc(var(--spacing) * 0.75)",
  });
  for (const dot of dots.children) expect(style(dot).width).toBe("calc(var(--spacing) * 1.25)");
});

// fails if: the shapes that stand in for the first messages leave the spacing scale
it("the placeholder of the first messages measures steps of the spacing scale", () => {
  applyAppStyles();
  render(<HistoryLoader kind="opening" since={Date.now() - 60_000} />);

  // Each row is an avatar and a message, both skeletons.
  const shapes = [
    ...screen.getByRole("status", { name: "Loading messages" }).querySelectorAll('[data-slot="skeleton"]'),
  ];
  const avatar = ["calc(var(--spacing) * 8)", "calc(var(--spacing) * 8)"];
  expect(shapes.map((shape) => [style(shape).width, style(shape).height])).toEqual([
    avatar,
    ["calc(var(--spacing) * 105)", "calc(var(--spacing) * 18)"],
    avatar,
    ["calc(var(--spacing) * 75)", "calc(var(--spacing) * 11)"],
    avatar,
    ["calc(var(--spacing) * 120)", "calc(var(--spacing) * 24)"],
    avatar,
    ["calc(var(--spacing) * 90)", "calc(var(--spacing) * 11)"],
  ]);
});

// fails if: a dialog's shadow stops being its token, or its narrow width stops coming from the scale
it("a dialog has the shadow of its token and a width from the scale", () => {
  applyAppStyles();
  render(
    <ConfirmDialog
      open
      onClose={() => undefined}
      title="Archive Atlas?"
      description="It stops answering mentions."
      confirmLabel="Archive"
      submittingLabel="Archiving…"
      submittingText="Archiving Atlas…"
      onConfirm={() => undefined}
      submitting={false}
      submitError={null}
    />,
  );

  const dialog = screen.getByRole("alertdialog");
  expect(style(dialog).getPropertyValue("--tw-shadow")).toBe("0 6px 24px var(--tw-shadow-color,rgb(0 0 0/0.08))");
  expect(style(dialog).maxWidth).toBe("calc(100% - (calc(var(--spacing) * 8)))");
  expect(style(screen.getByRole("heading", { name: "Archive Atlas?" })).fontSize).toBe("var(--text-base)");
});

// fails if: the columns of the lists of the Library and of Manage leave the spacing scale
it("the columns of the lists are steps of the spacing scale", () => {
  applyAppStyles();

  expect(columnsOf(COLLECTION_COLUMNS)).toBe(
    "calc(var(--spacing) * 19) calc(var(--spacing) * 35) calc(var(--spacing) * 31)",
  );
  expect(columnsOf(PEOPLE_COLUMNS)).toBe(
    "minmax(0,1fr) calc(var(--spacing) * 34) calc(var(--spacing) * 50) calc(var(--spacing) * 8)",
  );
  expect(columnsOf(RUN_COLUMNS)).toBe(
    [30, 28, 16, 10, 22, 16, 32, 22, 22].reduce(
      (columns, step) => `${columns} calc(var(--spacing) * ${step})`,
      "minmax(0,1fr)",
    ),
  );
});
