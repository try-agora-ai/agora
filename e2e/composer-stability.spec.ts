import { expect, type Page } from "@playwright/test";
import { api, bodyOf, composer, conversation, test } from "./support/collaboration.ts";

// #434: browser geometry with the real app, API and typing stream; the browser follows the shared test config.

async function startTyping(page: Page, draft: string) {
  await composer(page).fill(draft);
  // Keep writing across the Room's two-second signal limit, including after a preceding stop.
  await composer(page).pressSequentially(" continues", { delay: 250 });
}

async function geometry(page: Page) {
  const rect = (element: Element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  return {
    conversation: await conversation(page).evaluate(rect),
    composer: await page.locator('form[data-slot="composer"]').evaluate(rect),
    reading: await conversation(page).evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      const anchor = [...element.querySelectorAll("article[data-seq]")].find(
        (article) => article.getBoundingClientRect().bottom > top,
      );
      return {
        scrollTop: element.scrollTop,
        anchor: anchor?.getAttribute("data-seq"),
        y: anchor?.getBoundingClientRect().y,
      };
    }),
  };
}

for (const theme of ["Light", "Dark"] as const) {
  for (const width of [320, 390, 1440]) {
    // fails if: the mention action has a smaller hit area than 36 px or no longer returns keyboard focus to Message.
    test(`${theme} ${width}: Mention someone has a 36 px hit area and returns focus to the draft`, async ({
      signIn,
    }, info) => {
      const member = await signIn("Julia Reis");
      const room = await bodyOf<{ id: string }>(
        await api(member, "POST", "/rooms", { name: `Mention size ${crypto.randomUUID()}` }),
        201,
      );
      await member.page.setViewportSize({ width, height: 900 });
      await member.page.evaluate((value) => localStorage.setItem("agora:theme", value), theme.toLowerCase());
      await member.page.goto(`/rooms/${room.id}`);
      const mention = member.page.getByRole("button", { name: "Mention someone" });
      await expect(mention).toBeVisible();
      const size = await mention.evaluate((element) => {
        const { width, height } = element.getBoundingClientRect();
        return { width, height };
      });
      await info.attach("mention-size", { body: JSON.stringify(size), contentType: "application/json" });
      expect(size).toEqual({ width: 36, height: 36 });
      await mention.focus();
      await mention.press("Enter");
      await expect(member.page.getByRole("listbox", { name: "Mention", exact: true })).toBeVisible();
      await expect(composer(member.page)).toBeFocused();
      await expect(composer(member.page)).toHaveValue("@");
      await composer(member.page).press("Escape");
      await expect(member.page.getByRole("listbox", { name: "Mention", exact: true })).toHaveCount(0);
      await expect(composer(member.page)).toBeFocused();
    });

    // fails if: a typing signal changes the space available to the conversation or moves the composer.
    test(`${theme} ${width}: typing starts and stops without moving the conversation or composer`, async ({
      signIn,
    }, info) => {
      const member = await signIn("Julia Reis");
      const writer = await signIn("Igor Santos");
      const reader = await signIn("Helena Prado");
      const me = await bodyOf<{ user: { id: string } }>(await api(member, "GET", "/me"), 200);
      const room = await bodyOf<{ id: string }>(
        await api(writer, "POST", "/rooms", { name: `Composer ${crypto.randomUUID()}` }),
        201,
      );
      const path = `/rooms/${room.id}`;
      expect(
        (await api(writer, "POST", `${path}/members`, { eventId: crypto.randomUUID(), userId: me.user.id })).status(),
      ).toBe(201);
      for (let index = 0; index < 16; index++) {
        expect(
          (
            await api(writer, "POST", `${path}/messages`, {
              eventId: crypto.randomUUID(),
              text: `History ${index}: ${"A conversation that remains readable while someone writes. ".repeat(4)}`,
            })
          ).status(),
        ).toBe(201);
      }
      for (const person of [member, writer, reader]) {
        await person.page.setViewportSize({ width, height: 900 });
        await person.page.evaluate((value) => localStorage.setItem("agora:theme", value), theme.toLowerCase());
        await person.page.goto(path);
        await expect(conversation(person.page)).toBeVisible();
        await person.page.evaluate(() => document.fonts.ready);
      }
      await expect(composer(member.page)).toBeVisible();
      await expect(composer(writer.page)).toBeVisible();
      await expect(reader.page.getByRole("region", { name: "Read-only" })).toBeVisible();
      await expect(composer(reader.page)).toHaveCount(0);
      const readOnlyBefore = await conversation(reader.page).boundingBox();
      await composer(member.page).fill("Keep this draft");
      await member.page.getByLabel("Attach files", { exact: true }).setInputFiles({
        name: "brief.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("A draft attachment"),
      });
      const attachments = member.page.getByRole("list", { name: "Attachments", exact: true });
      await expect(attachments).toContainText("brief.txt");
      await expect(attachments.getByRole("listitem")).toHaveAttribute("aria-busy", "false");
      const before = await geometry(member.page);
      await startTyping(writer.page, "Still writing");
      const typing = member.page.getByRole("status", { name: "Typing", exact: true });
      await expect(typing).toContainText("Igor Santos");
      const feedbackAlpha = await typing.evaluate((element) => {
        const context = document.createElement("canvas").getContext("2d");
        if (!context || !element.parentElement) throw new Error("No feedback paint surface");
        context.fillStyle = getComputedStyle(element.parentElement).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[3];
      });
      // #1297: the typing line lies under the box, on an opaque surface of its own, out of the flow.
      expect(feedbackAlpha).toBe(255);
      const during = await geometry(member.page);
      await info.attach("typing-before-during", {
        body: JSON.stringify({ before, during }),
        contentType: "application/json",
      });
      expect(during).toEqual(before);
      expect(await conversation(reader.page).boundingBox()).toEqual(readOnlyBefore);
      await expect(composer(member.page)).toHaveValue("Keep this draft");
      await expect(composer(member.page)).toBeFocused();
      await composer(writer.page).fill("");
      await expect(typing).toHaveCount(0);
      expect(await geometry(member.page)).toEqual(before);
      await expect(composer(reader.page)).toHaveCount(0);

      for (const position of ["end", "above"] as const) {
        await conversation(member.page).evaluate((element, at) => {
          element.scrollTop = at === "end" ? element.scrollHeight : 40;
        }, position);
        await expect.poll(() => conversation(member.page).evaluate((element) => element.scrollTop > 0)).toBe(true);
        await composer(member.page).focus();
        // The previous pass ends with a long draft, which grows Message: the baseline is the short draft's.
        await composer(member.page).fill("Keep this draft");
        const baseline = await geometry(member.page);
        // A short draft keeps the composer's base height at every width (review of #1067). #1380: brief.txt is a card
        // inside the box, above Message: its 80 px row and the 16 px gap come on top of the short draft's 110 px.
        expect(baseline.composer.height).toBe(206);
        for (const draft of ["Keep this draft", "x".repeat(19_000), "x".repeat(20_001)]) {
          await composer(member.page).fill(draft);
          if (draft.length === 19_000)
            await expect(member.page.getByText("19,000 / 20,000", { exact: true })).toBeVisible();
          if (draft.length === 20_001) await expect(member.page.getByRole("alert")).toContainText("Shorten it to send");
          // Since 2026-11-13 (founder's request) Message grows with a long draft up to its ceiling, max-h-60 (240 px) of text plus
          // the composer's padding, gap, actions bar and border: 326 px at this viewport, with its bottom edge where it was;
          // 422 px with brief.txt's row of cards inside the box (#1380).
          const drafted = await geometry(member.page);
          if (draft.length < 100) expect(drafted).toEqual(baseline);
          else {
            expect(drafted.composer.height).toBe(422);
            expect(drafted.composer.y + drafted.composer.height).toBe(baseline.composer.y + baseline.composer.height);
          }
          await startTyping(writer.page, `Writing ${position} ${draft.length}`);
          await expect(typing).toContainText("Igor Santos");
          expect(await geometry(member.page)).toEqual(drafted);
          await expect(composer(member.page)).toHaveValue(draft);
          await expect(composer(member.page)).toBeFocused();
          await expect(attachments).toContainText("brief.txt");
          if (draft.length > 19_000) {
            await expect(member.page.getByRole("alert")).toHaveCSS("font-weight", "500");
            const typingBox = await typing.boundingBox();
            const noticeBox = await member.page.getByRole("alert").boundingBox();
            if (!typingBox || !noticeBox) throw new Error("Typing or feedback is missing");
            // #1297: the notice above the box, the typing line under it; neither covers the other.
            expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(drafted.composer.y);
            expect(typingBox.y).toBeGreaterThanOrEqual(drafted.composer.y + drafted.composer.height);
            await info.attach(`${position}-typing-notice`, {
              body: await member.page.screenshot(),
              contentType: "image/png",
            });
          }
          await composer(writer.page).fill("");
          await expect(typing).toHaveCount(0);
          expect(await geometry(member.page)).toEqual(drafted);
        }
      }

      await reader.page.getByRole("button", { name: "Join Room", exact: true }).click();
      await expect(composer(reader.page)).toBeVisible();
      await composer(member.page).fill("Keep this draft");
      const withTwoBefore = await geometry(member.page);
      await Promise.all([startTyping(writer.page, "Still writing"), startTyping(reader.page, "Also writing")]);
      await expect(typing).toContainText("Igor Santos");
      await expect(typing).toContainText("Helena Prado");
      expect(await geometry(member.page)).toEqual(withTwoBefore);
      await Promise.all([composer(writer.page).fill(""), composer(reader.page).fill("")]);
      await expect(typing).toHaveCount(0);
      expect(await geometry(member.page)).toEqual(withTwoBefore);

      // A real refusal: keep a chosen mention in the draft while its agent is removed from the Room.
      const agent = await bodyOf<{ id: string }>(
        await api(reader, "POST", "/agents", {
          name: `Stability ${crypto.randomUUID().slice(0, 8)}`,
          description: "A draft-only mention",
          instructions: "Answer.",
          model: "gpt-6-luna",
        }),
        201,
      );
      expect(
        (await api(writer, "POST", `${path}/agents`, { eventId: crypto.randomUUID(), agentId: agent.id })).status(),
      ).toBe(201);
      await composer(member.page).fill("@Stability");
      await expect(member.page.getByRole("option", { name: /^Stability / })).toBeVisible();
      await composer(member.page).press("Enter");
      expect(
        (await api(writer, "DELETE", `${path}/agents/${agent.id}`, { eventId: crypto.randomUUID() })).status(),
      ).toBe(201);
      await composer(member.page).press("Enter");
      await expect(member.page.getByRole("alert")).toContainText("is no longer available in this Room");
      const viewAgents = member.page.getByRole("button", { name: "View Room agents", exact: true });
      await expect(viewAgents).toBeVisible();
      await expect(viewAgents).toHaveCSS("font-weight", "500");
      const refusedBefore = await geometry(member.page);
      await startTyping(writer.page, "Writing during refusal");
      await expect(typing).toContainText("Igor Santos");
      expect(await geometry(member.page)).toEqual(refusedBefore);
      const actionBox = await viewAgents.boundingBox();
      const typingBox = await typing.boundingBox();
      if (!actionBox || !typingBox) throw new Error("Typing or refusal action is missing");
      expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(refusedBefore.composer.y);
      expect(typingBox.y).toBeGreaterThanOrEqual(refusedBefore.composer.y + refusedBefore.composer.height);
      await info.attach("typing-refusal-action", { body: await member.page.screenshot(), contentType: "image/png" });
      await composer(writer.page).fill("");
      await expect(typing).toHaveCount(0);
      expect(await geometry(member.page)).toEqual(refusedBefore);
      const refusedDraft = await composer(member.page).inputValue();
      await viewAgents.click();
      await expect(member.page.getByRole("complementary", { name: "Room details", exact: true })).toBeVisible();
      await member.page.getByRole("button", { name: "Close Room details", exact: true }).click();
      await expect(composer(member.page)).toBeVisible();
      await expect(composer(member.page)).toHaveValue(refusedDraft);
    });

    // fails if: stable rectangles hide the last message behind typing or feedback, even at maximum scroll.
    test(`${theme} ${width}: the last message remains readable at maximum scroll with typing and a limit notice`, async ({
      signIn,
    }, info) => {
      const member = await signIn("Julia Reis");
      const writer = await signIn("Igor Santos");
      const me = await bodyOf<{ user: { id: string } }>(await api(member, "GET", "/me"), 200);
      const room = await bodyOf<{ id: string }>(
        await api(writer, "POST", "/rooms", { name: `Reading ${crypto.randomUUID()}` }),
        201,
      );
      const path = `/rooms/${room.id}`;
      expect(
        (await api(writer, "POST", `${path}/members`, { eventId: crypto.randomUUID(), userId: me.user.id })).status(),
      ).toBe(201);
      for (let index = 0; index < 12; index++) {
        expect(
          (
            await api(writer, "POST", `${path}/messages`, {
              eventId: crypto.randomUUID(),
              text: `History ${index}: ${"The end of this message must remain readable. ".repeat(6)}FINAL WORDS`,
            })
          ).status(),
        ).toBe(201);
      }
      for (const person of [member, writer]) {
        await person.page.setViewportSize({ width, height: 900 });
        await person.page.evaluate((value) => localStorage.setItem("agora:theme", value), theme.toLowerCase());
        await person.page.goto(path);
        await expect(conversation(person.page)).toBeVisible();
        await person.page.evaluate(() => document.fonts.ready);
      }
      await expect(conversation(member.page).getByTestId("message-text")).toHaveCount(12);
      await conversation(member.page).evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect
        .poll(() =>
          conversation(member.page).evaluate(
            (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
          ),
        )
        .toBeLessThan(1);

      async function measure(phase: string) {
        const tail = await conversation(member.page)
          .getByTestId("message-text")
          .last()
          .evaluate((element) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            let node = walker.nextNode();
            let last: Node | null = null;
            while (node) {
              if (node.textContent?.trim()) last = node;
              node = walker.nextNode();
            }
            if (!last) throw new Error("No final message glyph");
            const length = last.textContent?.trimEnd().length ?? 0;
            const range = document.createRange();
            range.setStart(last, length - 1);
            range.setEnd(last, length);
            const { x, y, width, height } = range.getBoundingClientRect();
            const hit = document.elementFromPoint(x + width / 2, y + height / 2);
            const log = element.closest('[role="log"]');
            if (!log) throw new Error("No conversation for the final glyph");
            const viewport = log.getBoundingClientRect();
            return {
              glyph: { x, y, width, height },
              inside:
                x >= viewport.x && x + width <= viewport.right && y >= viewport.y && y + height <= viewport.bottom,
              readable: element.contains(hit),
              hit: hit?.tagName,
              scrollTop: log.scrollTop,
              maxScroll: log.scrollHeight - log.clientHeight,
            };
          });
        const dimensions = await geometry(member.page);
        await info.attach(phase, { body: JSON.stringify({ dimensions, tail }), contentType: "application/json" });
        await info.attach(`${phase}-capture`, { body: await member.page.screenshot(), contentType: "image/png" });
        expect(tail.scrollTop).toBe(tail.maxScroll);
        expect(tail.inside).toBe(true);
        return { dimensions, tail };
      }

      const before = await measure("empty-feedback");
      expect(before.tail.readable).toBe(true);
      // Empty, the composer keeps its base height, even where the placeholder wraps (review of #1067).
      expect(before.dimensions.composer.height).toBe(112);
      await composer(member.page).fill("Keep this draft");
      await startTyping(writer.page, "Someone is writing");
      const typing = member.page.getByRole("status", { name: "Typing", exact: true });
      await expect(typing).toBeVisible();
      const during = await measure("typing-feedback");
      await composer(member.page).fill("x".repeat(20_001));
      await expect(member.page.getByRole("alert")).toContainText("Shorten it to send");
      const withNotice = await measure("typing-limit-feedback");
      await composer(writer.page).fill("");
      await expect(typing).toHaveCount(0);
      const after = await measure("limit-feedback");
      expect(during.dimensions).toEqual(before.dimensions);
      // Since 2026-11-13 the long draft grows Message to its ceiling, its bottom edge in place; typing that stops
      // then moves nothing.
      expect(withNotice.dimensions.composer.height).toBe(326);
      expect(withNotice.dimensions.composer.y + withNotice.dimensions.composer.height).toBe(
        before.dimensions.composer.y + before.dimensions.composer.height,
      );
      expect(after.dimensions).toEqual(withNotice.dimensions);
      expect({
        typing: during.tail.readable,
        typingLimit: withNotice.tail.readable,
        limit: after.tail.readable,
      }).toEqual({ typing: true, typingLimit: true, limit: true });
    });
  }
}
