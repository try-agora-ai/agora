import { useEffect, useRef, useState } from "react";

/**
 * #709 (b): dictation by the browser's own speech recognition (Web Speech API), with no dependency and nothing sent to
 * the API. The DOM types of TypeScript do not describe it yet, so only the part used here is typed.
 */
type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
};
type RecognitionConstructor = new () => Recognition;

declare global {
  interface Window {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  }
}

function problemOf(error: string): string | null {
  if (error === "not-allowed" || error === "service-not-allowed") {
    return "Allow the microphone for this site to dictate.";
  }
  if (error === "audio-capture") return "No microphone was found. Connect one to dictate.";
  // Silence, or a stop the person asked for, is not a problem to report.
  if (error === "no-speech" || error === "aborted") return null;
  return "Dictation stopped. Try again.";
}

/** Whether this browser was told before that it processes the audio; it is told once (#709). */
function firstDictation(): boolean {
  try {
    if (window.localStorage.getItem("agora:dictation-notice-seen") === "1") return false;
    window.localStorage.setItem("agora:dictation-notice-seen", "1");
    return true;
  } catch {
    // Storage blocked: telling it every time is the safe side.
    return true;
  }
}

export type Dictation = {
  /** Starts listening; `onTranscript` gets everything heard in this dictation so far, each time it grows or changes.
   * `null` where the browser has no speech recognition (Firefox): there is nothing to offer. */
  start: ((onTranscript: (text: string) => void) => void) | null;
  stop: () => void;
  listening: boolean;
  /** Why the last dictation stopped, when the person can do something about it. */
  problem: string | null;
  /** From the first dictation in this browser on, the composer says who processes the audio. */
  firstUse: boolean;
};

export function useDictation(): Dictation {
  // Chrome and Safari still name it with the prefix.
  const [Constructor] = useState(() => window.SpeechRecognition ?? window.webkitSpeechRecognition);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [firstUse, setFirstUse] = useState(false);
  const current = useRef<Recognition | null>(null);

  // Leaving the Room, or ending a dictation, closes the microphone.
  useEffect(() => {
    const recognition = current.current;
    return () => recognition?.abort();
  }, [listening]);

  function stop() {
    // Let go of it: what the browser still delivers would write over the person's text. The effect above aborts it.
    current.current = null;
    setListening(false);
  }

  function startWith(Recognizer: RecognitionConstructor, onTranscript: (text: string) => void) {
    const recognition = new Recognizer();
    recognition.lang = navigator.language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      if (current.current !== recognition) return;
      // Each event carries every result of this session, the last ones still changing as the person speaks.
      onTranscript(Array.from(event.results, (result) => result[0].transcript).join(""));
    };
    recognition.onerror = (event) => setProblem(problemOf(event.error));
    recognition.onend = () => {
      // A dictation stopped before may end after the next one started.
      if (current.current !== recognition) return;
      current.current = null;
      setListening(false);
    };
    current.current = recognition;
    setProblem(null);
    if (firstDictation()) setFirstUse(true);
    setListening(true);
    recognition.start();
  }

  return {
    start: Constructor ? (onTranscript) => startWith(Constructor, onTranscript) : null,
    stop,
    listening,
    problem,
    firstUse,
  };
}
