import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Composer } from "./composer.tsx";

// #709 (b): dictation by the browser's speech recognition (Web Speech API). Only the browser's recognizer is faked.
const noop = () => undefined;

type Result = { isFinal: boolean; 0: { transcript: string } };

class FakeRecognition {
  static all: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  started = false;
  stopped = false;
  onresult: ((event: { resultIndex: number; results: Result[] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;

  constructor() {
    FakeRecognition.all.push(this);
  }
  start() {
    this.started = true;
  }
  abort() {
    this.stopped = true;
  }
  /** The browser ends the session: on its own (silence), or some time after a stop. */
  end() {
    this.onend?.();
  }
  /** What the browser heard so far in this session: each part, and whether it is final. */
  hear(...parts: Array<[string, boolean]>) {
    this.onresult?.({
      resultIndex: 0,
      results: parts.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })),
    });
  }
}

const recognition = () => {
  const last = FakeRecognition.all.at(-1);
  if (!last) throw new Error("no recognition was created");
  return last;
};

afterEach(() => {
  FakeRecognition.all = [];
  vi.unstubAllGlobals();
});

const renderComposer = () =>
  render(
    <Composer
      roomName="launch-plan"
      onSend={noop}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
    />,
  );
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const write = (text: string) => fireEvent.change(message(), { target: { value: text } });

// fails if: the microphone shows where the browser has no speech recognition, and does nothing when pressed
it("without speech recognition in the browser there is no Dictate message", () => {
  vi.stubGlobal("SpeechRecognition", undefined);
  vi.stubGlobal("webkitSpeechRecognition", undefined);
  renderComposer();
  expect(screen.queryByRole("button", { name: "Dictate message" })).not.toBeInTheDocument();
  expect(screen.queryByRole("status", { name: "Dictation" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Mention someone" })).toBeInTheDocument();
});

// fails if: Chrome's prefixed recognizer is not used, or the bar loses the microphone's place after the @
it.each(["SpeechRecognition", "webkitSpeechRecognition"])(
  "with %s the bar offers Dictate message after Mention someone",
  (name) => {
    vi.stubGlobal(name, FakeRecognition);
    renderComposer();
    const actions = screen.getByRole("group", { name: "Message actions" });
    expect(Array.from(actions.querySelectorAll("button"), (button) => button.getAttribute("aria-label"))).toEqual([
      "Mention someone",
      "Dictate message",
    ]);
  },
);

// fails if: the spoken text does not go in at the caret as it is heard, or replaces what was there
it("dictating puts what is heard at the caret as the person speaks, and Stop dictation keeps it", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  renderComposer();
  write("Hello team");
  message().setSelectionRange(5, 5);
  fireEvent.select(message());
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));

  expect(recognition()).toMatchObject({ started: true, continuous: true, interimResults: true });
  const stop = screen.getByRole("button", { name: "Stop dictation" });
  expect(stop).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("status", { name: "Dictation" })).toHaveTextContent("Listening…");

  act(() => recognition().hear(["can you", false]));
  expect(message()).toHaveValue("Hello can you team");
  act(() => recognition().hear(["can you check", true], [" the plan", false]));
  expect(message()).toHaveValue("Hello can you check the plan team");

  fireEvent.click(stop);
  expect(recognition().stopped).toBe(true);
  expect(screen.getByRole("button", { name: "Dictate message" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("status", { name: "Dictation" })).not.toHaveTextContent("Listening…");
  expect(message()).toHaveValue("Hello can you check the plan team");
});

// fails if: the recognizer stopping on its own (silence, end of session) leaves the composer showing it still listens
it("when the browser ends the recognition on its own, the composer stops listening", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => recognition().hear(["ship it", true]));
  act(() => recognition().end());
  expect(screen.getByRole("button", { name: "Dictate message" })).toBeInTheDocument();
  expect(message()).toHaveValue("ship it");
});

// fails if: typing while dictating is overwritten by the next words heard
it("typing while dictating stops the dictation and keeps what was typed", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => recognition().hear(["hello", true]));
  write("hello!");
  expect(recognition().stopped).toBe(true);
  act(() => recognition().hear(["hello there", true]));
  expect(message()).toHaveValue("hello!");
});

// fails if: the person is not told, on the first dictation, who processes the audio, or is told again every time
it("the first dictation says the browser processes the audio; the next ones do not", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  const notice = /your browser processes the audio/i;
  const { unmount } = renderComposer();
  expect(screen.queryByText(notice)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  expect(screen.getByText(notice)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Stop dictation" }));
  unmount();

  renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  expect(screen.queryByText(notice)).not.toBeInTheDocument();
  expect(window.localStorage.getItem("agora:dictation-notice-seen")).toBe("1");
});

// fails if: a refused microphone leaves the composer listening, with no word of why nothing is written
it("a refused microphone stops the dictation and says how to allow it", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => recognition().onerror?.({ error: "not-allowed" }));
  act(() => recognition().end());
  expect(screen.getByRole("button", { name: "Dictate message" })).toBeInTheDocument();
  expect(screen.getByRole("status", { name: "Dictation" })).toHaveTextContent(
    "Allow the microphone for this site to dictate.",
  );
});

// fails if: leaving the Room keeps the microphone open
it("closing the composer while dictating stops the recognition", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  const { unmount } = renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  unmount();
  expect(recognition().stopped).toBe(true);
});

// fails if: words heard after sending write a new draft on their own, or the microphone stays open
it("sending while dictating stops the dictation and leaves the composer empty", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  const onSend = vi.fn();
  render(
    <Composer
      roomName="launch-plan"
      onSend={onSend}
      onDraftChange={noop}
      typingNames={[]}
      candidates={[]}
      onViewMembers={noop}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => recognition().hear(["ship it", true]));
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(onSend).toHaveBeenCalledWith("ship it", { mentions: [], mentionSpans: [] });
  expect(recognition().stopped).toBe(true);
  act(() => recognition().hear(["ship it now", true]));
  expect(message()).toHaveValue("");
});

// fails if: the words heard are not put between what was written with one space on each side, or the caret is not after them
it.each([
  ["Hello team", 5, "can you", "Hello can you team", 13],
  ["Hello team", 6, "can you", "Hello can you team", 14],
  ["team", 0, "can you", "can you team", 8],
  ["Hello", 5, " can you ", "Hello can you", 13],
  ["a b c", 3, "x", "a b x c", 5],
  ["a b c", 2, "x", "a x b c", 4],
  ["Hello team", 5, " ", "Hello team", 5],
])("%j with the caret at %i and %j heard becomes %j", (text, at, heard, expected, caret) => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  renderComposer();
  write(text);
  message().setSelectionRange(at, at);
  fireEvent.select(message());
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => recognition().hear([heard, false]));
  expect(message()).toHaveValue(expected);
  expect(message().selectionStart).toBe(caret);
});

// fails if: a dictation stopped before, ending late, stops the one the person started after it
it("an earlier dictation that ends late does not stop the next one", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  const first = recognition();
  fireEvent.click(screen.getByRole("button", { name: "Stop dictation" }));
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => first.end());
  expect(screen.getByRole("button", { name: "Stop dictation" })).toBeInTheDocument();
  act(() => recognition().hear(["still here", false]));
  expect(message()).toHaveValue("still here");
});

// fails if: what went wrong in one dictation is still shown after the next one
it("a new dictation clears what went wrong in the last one", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => recognition().onerror?.({ error: "not-allowed" }));
  act(() => recognition().end());
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop dictation" }));
  expect(screen.getByRole("status", { name: "Dictation" })).not.toHaveTextContent("Allow the microphone");
});

// fails if: an error the person can act on is not said, or a silence or own stop is reported as a problem
it.each([
  ["not-allowed", "Allow the microphone for this site to dictate."],
  ["service-not-allowed", "Allow the microphone for this site to dictate."],
  ["audio-capture", "No microphone was found. Connect one to dictate."],
  ["network", "Dictation stopped. Try again."],
  ["no-speech", ""],
  ["aborted", ""],
])("the browser's %s error shows %j", (error, shown) => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  window.localStorage.setItem("agora:dictation-notice-seen", "1");
  renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
  act(() => recognition().onerror?.({ error }));
  act(() => recognition().end());
  expect(screen.getByRole("status", { name: "Dictation" }).textContent).toBe(shown);
});

// fails if: a browser blocking storage is never told who processes the audio
it("with storage blocked, each dictation says the browser processes the audio", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  try {
    renderComposer();
    fireEvent.click(screen.getByRole("button", { name: "Dictate message" }));
    expect(screen.getByText(/your browser processes the audio/i)).toBeInTheDocument();
  } finally {
    getItem.mockRestore();
  }
});
