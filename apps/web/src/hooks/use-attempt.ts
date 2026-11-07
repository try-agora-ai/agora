import { useState } from "react";

/**
 * #961: the main action of a dialog. While it is on its way the dialog shows it alone (`submitting`), a new attempt
 * replaces the error of the last one, and `onDone` runs once the action resolves with `null`; any other answer is the
 * message to show (docs/DESIGN.md, "Erro e carregamento").
 */
export function useAttempt(action: () => Promise<string | null>, onDone: () => void) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setSubmitting(true);
    setError(null);
    const failure = await action();
    setSubmitting(false);
    if (failure === null) onDone();
    else setError(failure);
  }

  return { submitting, error, run: () => void run() };
}
