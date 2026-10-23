import { expect, it } from "vitest";
import { renderReport } from "./report.ts";
import type { ProofResult } from "./run.ts";
import { Secrets } from "./secrets.ts";

// #260: the report goes to an issue. Its comparison holds only checked names of fields and types of a closed vocabulary,
// so there is nothing in it to clean; the problems of the checks, free text, are cleaned of the run's secrets.

const secrets = new Secrets(["registeredcanary"]);

/** One source with `checks` and a route both sides answered, with `onlyReal` and `onlyRecorded`. */
function result(options: {
  checks?: ProofResult["sources"][number]["checks"];
  route?: string;
  onlyReal?: string[];
  onlyRecorded?: string[];
}): ProofResult {
  return {
    ok: false,
    sources: [
      {
        name: "Google token",
        checks: options.checks ?? [],
        comparison: {
          ok: false,
          routes: [
            {
              route: options.route ?? "POST /token 200",
              onlyReal: options.onlyReal ?? [],
              onlyRecorded: options.onlyRecorded ?? [],
            },
          ],
          onlyReal: [],
          onlyRecorded: [],
        },
      },
    ],
  };
}

const rendered = (proof: ProofResult) => renderReport(proof, { date: "2026-10-23", secrets }).markdown;

// fails if: a field named like a credential loses its type, or the next field, to the cleaning of free text (the
// reviewer's round 4: `access_token: :secret boolean`)
it("a field named like a credential is told with its type", () => {
  const report = rendered(result({ onlyReal: ["access_token: number", "refresh_token: boolean"] }));

  expect(report).toContain("| `POST /token 200` | `access_token: number`<br>`refresh_token: boolean` | — |");
});

// fails if: a name of a field that is not a plain name (a key that is the account's or the service's text, a token
// among them), a type out of the closed vocabulary, or a route out of the proof's own form reaches the report
it("an entry or a route out of the safe forms is told as such, without its text", () => {
  const report = rendered(
    result({
      route: "GET /drive/v3/files?alt=registeredcanary 200",
      onlyReal: [
        "exportLinks.text/markdowncanary: string",
        "files[].id: ya29.typecanary",
        "$: not json",
        "results[].properties.*: object",
      ],
    }),
  );

  expect(report).toContain(
    "| `a route out of the safe form` | `$: not json`<br>`an entry out of the safe form`<br>`results[].properties.*: object` | — |",
  );
  expect(report).not.toContain("canary");
});

// fails if: a check's problem, free text, reaches the report with a secret of the run
it("a check's problem is told without the run's secrets", () => {
  const report = rendered(
    result({ checks: [{ step: "renewal", name: "Google renews", ok: false, problem: "Bearer registeredcanary" }] }),
  );

  expect(report).toContain("| renewal | Google renews | **failed**: Bearer :secret |");
});
