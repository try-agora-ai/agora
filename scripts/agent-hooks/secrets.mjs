// ADR-0087: only shapes with a very low false-positive rate, because a refusal here stops a commit. Findings carry a
// place and a kind, never the value, so a refusal does not copy the secret into the agent's transcript.

const SECRET_SHAPES = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["AWS access key", /\bA(?:KIA|SIA)(?![0-9A-Z]*EXAMPLE)[0-9A-Z]{16}\b/],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["Anthropic key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]*T3BlbkFJ[A-Za-z0-9_-]+/],
  ["Slack token", /\bxox[abeoprs]-[A-Za-z0-9-]{20,}/],
  ["Stripe live key", /\b[rs]k_live_[A-Za-z0-9]{20,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Resend key", /\bre_(?=[A-Za-z0-9_]*[0-9])[A-Za-z0-9_]{30,}/],
  ["Google OAuth secret", /\bGOCSPX-[A-Za-z0-9_-]{20,}/],
  ["SendGrid key", /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/],
  ["JSON web token", /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/],
  [
    "database URL with a password",
    /\b(?:postgres(?:ql)?|redis|rediss|valkey|mongodb(?:\+srv)?|mysql):\/\/[^\s:@/'"]+:(?!\$|\{|<)[^\s@/'"]{12,}@(?!(?:localhost|127\.0\.0\.1|postgres|redis|valkey|db)[:/'"\s])[^\s/'"]+/,
  ],
];

const SECRET_FILE = /(^|\/)(\.env(\.(?!example$)[^/]+)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]+\.(pem|p12|pfx))$/;

/** The secrets in the lines a unified diff (`git diff -U0`) adds. */
export function scanDiff(diff) {
  const findings = [];
  let file;
  let line = 0;
  for (const text of diff.split("\n")) {
    const target = /^\+\+\+ (?:"?b\/)?(.+?)"?$/.exec(text);
    if (target && text.startsWith("+++ ")) {
      file = target[1] === "/dev/null" ? undefined : target[1];
      if (file && SECRET_FILE.test(file)) findings.push({ file, line: 1, kind: "file that holds secrets" });
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!file || !text.startsWith("+")) continue;
    const shape = SECRET_SHAPES.find(([, pattern]) => pattern.test(text));
    if (shape) findings.push({ file, line, kind: shape[0] });
    line += 1;
  }
  return findings;
}

/** What `git commit` is about to record: the index, or also the tracked changes with `-a` or a path. */
export function stagedSecrets(cwd, git, { includeUnstaged = false } = {}) {
  const base = ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames"];
  const answer = git(includeUnstaged ? [...base, "HEAD"] : [...base, "--cached"], cwd);
  return answer.status === 0 ? scanDiff(answer.stdout) : [];
}
