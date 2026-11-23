import { MEET } from "@vibeconferencing/calls/providers/meet-selectors";
import { prepareVoicePage } from "./browser-audio.mjs";
import { exchangeOffer } from "./openai.mjs";

export async function connectVoice(page, config, session, signal) {
  const close = () => page.evaluate(() => window.__agoraMeetVoice?.close()).catch(() => {});
  try {
    await page.waitForFunction(() => Boolean(window.__vibeconfMedia?.currentMic()), undefined, { timeout: 8000 });
    signal?.throwIfAborted();
    const offer = await page.evaluate(prepareVoicePage, {
      transcribe: config.transcribe,
      textBrain: config.textBrain,
      expectedParticipants: config.expectedParticipants,
      roster: {
        region:
          MEET.people.inCallRegion +
          ', [role="region"][aria-label="Na chamada" i], [role="region"][aria-label="Na reunião" i]',
        tile: MEET.people.tile,
        idAttr: MEET.people.idAttr,
      },
    });
    const answer = await exchangeOffer(offer, { apiKey: config.apiKey, session, signal });
    await page.evaluate((sdp) => window.__agoraMeetVoice.acceptAnswer(sdp), answer);
  } catch (error) {
    await close();
    throw error;
  }

  return {
    read: () => page.evaluate(() => window.__agoraMeetVoice?.drain()),
    setEnabled: (enabled) => page.evaluate((value) => window.__agoraMeetVoice.setEnabled(value), enabled),
    acknowledge: (id, text) =>
      page.evaluate(({ id, text }) => window.__agoraMeetVoice.acknowledge(id, text), { id, text }),
    speak: (id, text) => page.evaluate(({ id, text }) => window.__agoraMeetVoice.speak(id, text), { id, text }),
    close,
  };
}
