import type { RateReplyBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { type RateResult, ReplyRating } from "./reply-rating.tsx";

function rated(result: RateResult = { ok: true }) {
  const sent: RateReplyBody[] = [];
  const onRate = async (body: RateReplyBody) => {
    sent.push(body);
    return result;
  };
  return { sent, onRate };
}

// fails if: a thumbs up is not sent, or pressing it again does not withdraw it
it("a member rates a reply up and withdraws the rating by pressing it again", async () => {
  const { sent, onRate } = rated();
  const { rerender } = render(<ReplyRating agentName="Atlas" current={undefined} onRate={onRate} />);

  fireEvent.click(screen.getByRole("button", { name: "Good reply" }));
  await waitFor(() => expect(sent).toEqual([{ rating: "up" }]));
  rerender(
    <ReplyRating
      agentName="Atlas"
      current={{ messageSeq: 3, rating: "up", reason: null, note: null, correctionSeq: null }}
      onRate={onRate}
    />,
  );
  expect(screen.getByRole("button", { name: "Good reply" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Good reply" }));
  await waitFor(() => expect(sent).toEqual([{ rating: "up" }, { rating: null }]));
});

// fails if: a thumbs down does not open "What was wrong?", or Redo does not carry the reason, note and a request
it("a thumbs down asks what was wrong, and Redo sends the correction to ask the agent again", async () => {
  const { sent, onRate } = rated();
  render(<ReplyRating agentName="Atlas" current={undefined} onRate={onRate} />);

  fireEvent.click(screen.getByRole("button", { name: "Bad reply" }));
  await screen.findByText("What was wrong?");
  fireEvent.click(screen.getByRole("button", { name: "Wrong facts" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Details" }), { target: { value: "It is March" } });
  fireEvent.click(screen.getByRole("button", { name: "Redo" }));

  await waitFor(() =>
    expect(sent).toEqual([
      { rating: "down" },
      { rating: "down", reason: "wrong_facts", note: "It is March", askAgain: { eventId: expect.any(String) } },
    ]),
  );
  expect(await screen.findByRole("status")).toHaveProperty("textContent", "Asked Atlas to redo it.");
});

// fails if: "Just note it" asks the agent again, or the person is not told the note is private
it("Just note it keeps the correction private and does not ask the agent", async () => {
  const { sent, onRate } = rated();
  render(<ReplyRating agentName="Atlas" current={undefined} onRate={onRate} />);

  fireEvent.click(screen.getByRole("button", { name: "Bad reply" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tone" }));
  fireEvent.click(screen.getByRole("button", { name: "Just note it" }));

  await waitFor(() => expect(sent).toEqual([{ rating: "down" }, { rating: "down", reason: "tone" }]));
  expect(await screen.findByRole("status")).toHaveProperty("textContent", "Noted. Only you see this.");
});

// fails if: a refused rating is silent
it("a refused rating says why", async () => {
  const { onRate } = rated({ ok: false, message: "Only active members of the Room rate replies." });
  render(<ReplyRating agentName="Atlas" current={undefined} onRate={onRate} />);

  fireEvent.click(screen.getByRole("button", { name: "Good reply" }));

  expect((await screen.findByRole("alert")).textContent).toBe("Only active members of the Room rate replies.");
});

// fails if: an unrated reply shows 👍/👎 at all times on a desktop, or a rated one hides what the person chose
it("the rating shows on hover until the person rates; once rated it stays in view", () => {
  const { onRate } = rated();
  const { rerender } = render(<ReplyRating agentName="Atlas" current={undefined} onRate={onRate} />);
  const fieldset = () => screen.getByRole("group", { name: "Rate this reply" });
  expect(fieldset().getAttribute("data-reveal")).toBe("hover");

  rerender(
    <ReplyRating
      agentName="Atlas"
      current={{ messageSeq: 3, rating: "up", reason: null, note: null, correctionSeq: null }}
      onRate={onRate}
    />,
  );
  expect(fieldset().getAttribute("data-reveal")).toBeNull();
});
