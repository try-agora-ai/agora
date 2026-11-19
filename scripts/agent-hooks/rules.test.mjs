import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateCommand } from "./rules.mjs";

const GREEN = "sha";
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

test("only the founder can seed the mutation baseline, while normal nightly runs remain free", () => {
  // fails if: an agent skips unproven changes through the manual reset, or cannot run the normal nightly (#1017)
  for (const command of [
    "node scripts/mutation-nightly.mjs --seed",
    "bun run scripts/mutation-nightly.mjs --seed origin/development",
    "timeout 30 node /repo/scripts/mutation-nightly.mjs --seed origin/development",
    "bash -c 'node scripts/mutation-nightly.mjs --seed'",
  ]) {
    const block = evaluateCommand(command, context());
    assert.match(block?.reason ?? "", /mutation baseline/);
    assert.match(block.fix, /founder/);
  }
  for (const command of [
    "bun run ci:nightly",
    "node scripts/ci-nightly.mjs",
    "scripts/ci-lock.sh node scripts/mutation-nightly.mjs abc",
    "echo node scripts/mutation-nightly.mjs --seed",
    "rg -- --seed scripts/mutation-nightly.mjs",
  ]) {
    assert.equal(evaluateCommand(command, context()), null);
  }
});

test("inline code cannot forge the mutation baseline or call its writer", () => {
  // fails if: inline code reaches the same baseline an agent cannot edit with a file tool (#1017)
  for (const command of [
    'node -e \'require("fs").writeFileSync(process.env.XDG_STATE_HOME+"/agora/ci/mutation-baseline","{}")\'',
    'bun -e \'import("./scripts/mutation-nightly.mjs").then(m=>m.writeBaseline({sha:"abc"}))\'',
  ]) {
    assert.match(evaluateCommand(command, context())?.reason ?? "", /inline code/);
  }
});

const CI = ".github/workflows/ci.yml";
const FORMAT = ".github/workflows/pr-format.yml";
const numberOf = (selector) => (selector === "current" ? 1 : Number(selector));
const headOf = (selector) => `${GREEN}-${selector}`;
const run = (path, id, conclusion, sha, pr, more = {}) => ({
  id,
  path,
  head_sha: sha,
  event: "pull_request",
  status: conclusion ? "completed" : "in_progress",
  conclusion: conclusion ?? null,
  html_url: `https://github.com/try-agora-ai/agora/actions/runs/${id}`,
  pull_requests: [pr],
  ...more,
});
/**
 * The Actions runs of a PR's head commit. Decoys, always present: a green run of another workflow file, of another pull
 * request on the same commit and of a push; only the runs of ci.yml and pr-format.yml of this PR and commit may count.
 */
const runsFor = (status, sha, pr) => [
  run(".github/workflows/other.yml", 1, "success", sha, pr),
  run(CI, 2, "success", sha, pr + 1000),
  run(CI, 3, "success", sha, pr, { event: "push" }),
  ...(status ? [run(CI, 10, { SUCCESS: "success", FAILURE: "failure", PENDING: undefined }[status], sha, pr)] : []),
  run(FORMAT, 11, "success", sha, pr),
];

/** GitHub is a third party, so `gh` is the one thing faked here. Each PR number maps to its state on GitHub. */
function context(overrides = {}) {
  const prs = {
    5: { base: "development", status: "SUCCESS" },
    6: { base: "development", status: "FAILURE" },
    7: { base: "development", status: "PENDING" },
    8: { base: "development" },
    9: { base: "main", status: "SUCCESS" },
    current: { base: "development", status: "SUCCESS" },
    ...overrides.prs,
  };
  const ghCalls = [];
  return {
    ghCalls,
    cwd: "/repo",
    env: overrides.env,
    gh(args) {
      ghCalls.push(args);
      if (args[0] === "api") {
        const sha = /head_sha=([^&]+)/.exec(args[1])?.[1];
        const entry = Object.entries(prs).find(([selector]) => headOf(selector) === sha);
        if (!entry) return { status: 1, stdout: "" };
        const [selector, pr] = entry;
        return { status: 0, stdout: JSON.stringify(pr.runs ?? runsFor(pr.status, sha, numberOf(selector))) };
      }
      const selector = args[2]?.startsWith("-") ? "current" : args[2];
      const key = selector?.replace(/.*\/pull\//, "");
      const pr = prs[key];
      if (!pr) return { status: 1, stdout: "" };
      return {
        status: 0,
        stdout: JSON.stringify({
          url: `https://github.com/${pr.repo ?? "try-agora-ai/agora"}/pull/${numberOf(key)}`,
          number: numberOf(key),
          baseRefName: pr.base,
          headRefOid: headOf(key),
        }),
      };
    },
    git: overrides.git ?? (() => ({ status: 1, stdout: "" })),
    protectedReason: overrides.protectedReason ?? (() => null),
    stagedSecrets: overrides.stagedSecrets ?? (() => []),
  };
}

const blocked = [
  // merge without the Actions CI green on the exact commit
  ["gh pr merge 6", /Actions CI is not green/],
  ["gh pr merge 7 --merge", /Actions CI is not green/],
  ["gh pr merge 8 --squash --delete-branch", /Actions CI is not green/],
  ["gh pr merge 404", /could not confirm/],
  ["gh pr merge https://github.com/try-agora-ai/agora/pull/6", /Actions CI is not green/],
  ["gh -R try-agora-ai/agora pr merge 6", /Actions CI is not green/],
  ["cd x && gh pr merge 6", /Actions CI is not green/],
  ["timeout 30 gh pr merge 6", /Actions CI is not green/],
  ["env GH_TOKEN=x gh pr merge 6", /Actions CI is not green/],
  ["/usr/bin/gh pr merge 6", /Actions CI is not green/],
  ["bash -c 'gh pr merge 6'", /Actions CI is not green/],
  ['eval "gh pr merge 6"', /Actions CI is not green/],
  ['echo ok; g"h" pr merge 6', /Actions CI is not green/],
  ["x=$(gh pr merge 6)", /Actions CI is not green/],
  ["gh pr merge $PR", /literal/],
  ["gh pr merge $(cat n)", /literal/],
  ["$GH pr merge 5", /literal/],
  ["echo 5 | xargs gh pr merge", /literal/],
  ["gh api -X PUT repos/try-agora-ai/agora/pulls/6/merge", /Actions CI is not green/],
  ["gh api repos/try-agora-ai/agora/pulls/6/merge --method=PUT", /Actions CI is not green/],
  ["gh api repos/{owner}/{repo}/pulls/6/merge -f merge_method=merge", /Actions CI is not green/],
  ["gh api repos/try-agora-ai/agora/merges -f base=development -f head=x", /merge/],
  ["gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'", /merge/],
  ["gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'", /merge/],
  ["curl -X PUT -H x https://api.github.com/repos/try-agora-ai/agora/pulls/5/merge", /merge/],
  ["node -e \"require('child_process').execSync('gh pr merge 5')\"", /inline/],
  ["python3 -c 'import os; os.system(\"gh pr merge 5\")'", /inline/],
  ["gh alias set m 'pr merge'", /alias/],
  // gh api: a query, a full URL or a variable must not hide the merge (review of #817)
  ["gh api -X PUT 'repos/try-agora-ai/agora/pulls/6/merge?merge_method=squash'", /Actions CI is not green/],
  ["gh api -X PUT https://api.github.com/repos/try-agora-ai/agora/pulls/6/merge", /Actions CI is not green/],
  ["gh api -X PUT /repos/try-agora-ai/agora/pulls/6/merge/", /Actions CI is not green/],
  ["gh api -X PUT repos/$REPO/pulls/5/merge", /literal/],
  ["gh api -X PUT repos/try-agora-ai/agora/pulls/$N/merge", /literal/],
  ["gh api -X GET -X PUT repos/try-agora-ai/agora/pulls/6/merge", /Actions CI is not green/],
  ["gh api -X POST https://api.github.com/repos/o/r/merges -f base=development", /merge/],
  ["gh api -X PATCH https://api.github.com/repos/o/r/pulls/5 -f base=main", /main/],
  ["gh api -X PATCH https://api.github.com/repos/o/r/git/refs/heads/main?x=1 -f sha=abc", /main/],
  // forging the status the merge rule trusts
  ["gh api repos/try-agora-ai/agora/statuses/abc -f state=success -f context=local-ci", /local-ci/],
  ["gh api repos/try-agora-ai/agora/statuses/abc -f state=success -f context=nightly", /nightly/],
  ['curl -d \'{"context":"nightly"}\' https://api.github.com/repos/o/r/statuses/abc', /nightly/],
  ['curl -d \'{"context":"local-ci"}\' https://api.github.com/repos/o/r/statuses/abc', /local-ci/],
  // a commit status has no reason to be written by hand, whatever the fields say
  // curl and wget are judged by the text, so no spelling of a method or a flag matters
  ['curl -sd \'{"state":"success"}\' https://api.github.com/repos/o/r/statuses/abc', /commit status/],
  [
    'curl -fsSd x -H "Authorization: Bearer $(gh auth token)" https://api.github.com/repos/o/r/statuses/abc',
    /commit status/,
  ],
  ['curl -d\'{"state":"success"}\' -s https://api.github.com/repos/o/r/statuses/abc', /commit status/],
  ["curl -sX POST https://api.github.com/repos/o/r/statuses/abc", /commit status/],
  ["curl -sXPOST https://api.github.com/repos/o/r/statuses/abc", /commit status/],
  ['curl -d @x "$API/repos/o/r/statuses/abc"', /commit status/],
  ["curl -s https://api.github.com/repos/o/r/statuses/abc", /commit status/],
  ["wget --post-data=x https://api.github.com/repos/o/r/statuses/abc", /commit status/],
  ["wget -qO- https://api.github.com/repos/o/r/statuses/abc", /commit status/],
  ["http POST https://api.github.com/repos/o/r/statuses/abc context=nightly", /commit status/],
  ["gh alias set f 'api repos/o/r/statuses/abc -f state=success -f context=nightly'", /commit status/],
  ["curl -sX PUT https://api.github.com/repos/o/r/pulls/5/merge", /merge/],
  ['curl -X PUT "$API/repos/o/r/pulls/5/merge"', /merge/],
  ['curl -d x "$API/repos/o/r/merges"', /merge/],
  ['wget --method=PUT "$API/repos/o/r/pulls/5/merge"', /merge/],
  ["curl -sd x https://api.github.com/repos/o/r/merges", /merge/],
  ["curl https://api.github.com/repos/o/r/pulls/6/merge", /merge/],
  ["curl -sd mergePullRequest https://api.github.com/graphql", /merge/],
  ['gh api repos/o/r/statuses/abc -f state=success -f "context=$C"', /commit status/],
  ['gh api repos/o/r/statuses/abc -f state=success -f "$F"', /commit status/],
  ["curl -d @/tmp/x.json https://api.github.com/repos/o/r/statuses/abc", /commit status/],
  [
    'curl --data-binary @- https://api.github.com/repos/o/r/statuses/abc <<< \'{"context":"nightly"}\'',
    /commit status/,
  ],
  ['curl -X POST -d "$BODY" https://api.github.com/repos/o/r/statuses/abc', /commit status/],
  ['node -e \'import("./scripts/ci-local.mjs").then(m=>m.postStatus("nightly","abc","success","x"))\'', /inline code/],
  // the promotion goes through the script, which the guard does not see inside
  ["bun run publish:pr development /tmp/body.md", /promotion/],
  ["bun run publish:pr origin/development /tmp/body.md", /promotion/],
  ["scripts/ci-lock.sh node scripts/publish-pr.mjs development /tmp/body.md", /promotion/],
  ['bun run publish:pr "$BRANCH" /tmp/body.md', /not literal/],
  ["bun run publish:pr -- development /tmp/b.md", /promotion/],
  ["npm run publish:pr -- development /tmp/b.md", /promotion/],
  ["env X=1 bun run publish:pr development /tmp/b.md", /promotion/],
  ["command bun run publish:pr development /tmp/b.md", /promotion/],
  ["timeout 3600 bun run publish:pr development /tmp/b.md", /promotion/],
  ["nohup bun run publish:pr development /tmp/b.md", /promotion/],
  ["exec bun run publish:pr development /tmp/b.md", /promotion/],
  ["hc-project test agora --name x --cwd . -- bun run publish:pr development /tmp/b.md", /promotion/],
  ["bash scripts/ci-lock.sh node scripts/publish-pr.mjs development /tmp/b.md", /promotion/],
  ['bash -c "bun run publish:pr development /tmp/b.md"', /promotion/],
  ["echo development | xargs -I{} bun run publish:pr {} /tmp/b.md", /not literal/],
  [
    'node -e \'import("./scripts/publish-pr.mjs").then(m=>m.publish({branch:"development",bodyFile:"/tmp/b.md"}))\'',
    /inline code/,
  ],
  // anything that reaches main
  ["gh pr merge 9", /main/],
  ["gh pr create --base main --title x", /main/],
  ["gh pr create -B main", /main/],
  ["gh pr create --base=main", /main/],
  ["gh pr edit 5 --base main", /main/],
  ["gh api repos/o/r/pulls -f base=main -f head=x", /main/],
  ["gh api -X PATCH repos/o/r/pulls/5 -f base=main", /main/],
  ["gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc", /main/],
  ["gh api -X DELETE repos/o/r/git/refs/heads/development", /development/],
  // production
  ["railway up --environment production", /production/],
  ["railway up -e production", /production/],
  ["railway up --environment=production", /production/],
  ["railway up", /production/],
  ["railway redeploy --service api", /production/],
  ["railway down -e prod", /production/],
  ["railway up -e $ENV", /production/],
  ["railway variables --set A=1 -e production", /production/],
  ["railway environment production", /production/],
  ["railway ssh --service api --environment production", /production/],
  ["wrangler deploy", /production/],
  ["wrangler deploy --env production", /production/],
  ["wrangler versions deploy", /production/],
  ["wrangler pages deploy dist --branch main", /production/],
  ["cf deploy", /production/],
  ["bunx wrangler deploy", /production/],
  ["gh workflow run deploy.yml -f environment=production", /production/],
  // every Railway verb that acts on whatever is linked (review of #817)
  ["railway deployment up", /production/],
  ["railway deployment redeploy", /production/],
  ["railway deployment deploy", /production/],
  ["railway service redeploy", /production/],
  ["railway service restart", /production/],
  ["railway restart", /production/],
  ["railway variable set X=y", /production/],
  ["railway variables --set X=y", /production/],
  ["railway config apply", /production/],
  ["bunx @railway/cli up", /production/],
  ["npx @railway/cli@4 deployment up -e production", /production/],
  ["railway link -e production", /production/],
  // disabling the hooks themselves
  ["git push --no-verify", /no-verify/],
  ["git commit --no-verify -m x", /no-verify/],
  ["git commit -n -m x", /no-verify/],
  ["git commit -nm x", /no-verify/],
  ["git -c core.hooksPath=/dev/null push", /hook/],
  ["git config core.hooksPath /dev/null", /hook/],
  ["git config --unset core.hooksPath", /hook/],
  ["git push --no-verif", /no-verify/],
  ["git push --no-veri", /no-verify/],
  ["git commit --no-veri -m x", /no-verify/],
  ["git merge --no-verif origin/development", /no-verify/],
  ["git commit -anm x", /no-verify/],
  ["git commit -m --dry-run --no-verify", /no-verify/],
  // a flag value is not the flag: these do merge, deploy or open the PR
  ["gh pr merge 6 --body --help", /Actions CI is not green/],
  ["gh pr merge 6 -- --help", /Actions CI is not green/],
  ["gh pr merge 6 --dry-run", /Actions CI is not green/],
  ["gh pr create --base main --title --dry-run", /main/],
  ["gh pr edit 5 --base main --dry-run", /main/],
  ["railway up -e --help", /production/],
  ["wrangler deploy --dry-run=false", /production/],
  ["git config --local core.hooksPath /dev/null", /hook/],
  ["env GIT_CONFIG_KEY_0=core.hooksPath git push", /hook/],
];

for (const [command, reason] of blocked) {
  // fails if: this way of reaching the action slips through, or a refusal does not say why and what to do instead
  test(`blocks: ${command}`, () => {
    const block = evaluateCommand(command, context());
    assert.ok(block, "expected a block");
    assert.match(`${block.reason} ${block.fix}`, reason);
    assert.ok(block.reason.length > 10 && block.fix.length > 10, "a refusal states the reason and the right way");
  });
}

const allowed = [
  "bun run publish:pr chore/818-promotion-gate /tmp/body.md",
  "bun run publish:pr fix/1-development-notes /tmp/body.md",
  "grep publish:pr development docs/DEVELOPMENT.md",
  "bun run ci:local 825",
  "bun run ci:nightly",
  "hc-project send agora t2 'bun run publish:pr development was refused'",
  'gh pr create --base development --title "chore: x" --body "run bun run publish:pr development"',
  "bun run --filter @agora/api test",
  "curl https://api.github.com/repos/o/r/commits/abc/statuses",
  "gh api repos/try-agora-ai/agora/commits/abc/statuses --jq '.[]|select(.context==\"nightly\")'",
  "gh pr view 5",
  // the same green merge, however the endpoint is written
  "gh api -X PUT https://api.github.com/repos/try-agora-ai/agora/pulls/5/merge",
  "gh api -X PUT 'repos/try-agora-ai/agora/pulls/5/merge?merge_method=squash'",
  "gh api -X PUT repos/try-agora-ai/agora/pulls/6/merge --help",
  "git merge -",
  "git push -",
  // help and dry runs do nothing, and refusing them sends the agent looking for another way
  "gh pr merge --help",
  "gh pr merge 6 --help",
  "gh pr merge -h",
  "gh api --help",
  "gh pr create --base main --dry-run --title x",
  "gh pr create --base main --help",
  "railway up --help",
  "railway deployment up --help",
  "railway --help",
  "wrangler deploy --help",
  "wrangler deploy --dry-run",
  "cf deploy --help",
  "cf deploy --dry-run",
  "git commit --no-verify --dry-run -m x",
  "git push --no-verify --dry-run",
  // git's own short flags that only look like -n
  "git commit -uno -m x",
  "git commit -mnext",
  "git commit -m next",
  "git commit -am next",
  "git push --no-verbose",
  // Railway commands that do not touch an environment, or name a safe one
  "railway deployment up -e staging",
  "railway service redeploy --environment staging",
  "railway variables --set X=y -e staging",
  "railway ssh --service api --environment staging",
  "railway link --project agora",
  "railway environment staging",
  "railway whoami",
  "bunx @railway/cli status",
  "gh api -X PUT repos/$REPO/issues/5/labels -f labels=x",
  "gh api repos/$REPO/pulls/5/merge",
  "gh pr view 6 --json mergeable,mergeStateStatus",
  "gh pr list --base main --state merged --limit 1 --json mergedAt",
  "gh pr checks 6",
  "gh pr create --base development --title x",
  "gh pr create --title x --body 'never gh pr merge 6 or --base main'",
  "gh pr edit 5 --base development",
  "gh issue comment 1 --body 'gh pr merge 6'",
  "gh issue view 817 --comments",
  "gh pr merge 5",
  "gh pr merge 5 --merge",
  "gh pr merge --merge",
  "gh api repos/try-agora-ai/agora/pulls/6/merge",
  "gh api -X GET repos/try-agora-ai/agora/pulls/6/merge",
  "gh api repos/try-agora-ai/agora/commits/abc/status",
  "gh api repos/try-agora-ai/agora/commits/abc/statuses --jq '.[]|select(.context==\"local-ci\")'",
  "gh api repos/o/r/git/refs/heads/main",
  "gh api repos/o/r/pulls/5",
  "gh api graphql -f query='query { repository(name: \"mergePullRequest\") { id } }'",
  "gh workflow run skills-update.yml",
  "git log --oneline",
  "git log --grep='gh pr merge'",
  "git status",
  "git diff origin/main",
  "git merge origin/development",
  "git push",
  "git push -u origin feat/1-x",
  "git commit -m 'block gh pr merge --no-verify'",
  "git commit -m x",
  "git config core.hooksPath",
  "git config --get core.hooksPath",
  "git config --show-origin core.hooksPath",
  "echo gh pr merge 6",
  "echo 'gh pr merge 6'",
  "grep -rn 'gh pr merge' docs",
  "rg railway up docs",
  "cat <<EOF\ngh pr merge 6\nEOF",
  "hc send t2 'gh pr merge 6 was refused'",
  "hc-project send agora t2 'railway up was refused'",
  "gh api repos/o/r/statuses/abc",
  "curl -X GET https://api.github.com/repos/o/r/commits/abc/statuses",
  "curl https://example.com/merge",
  "node -e 'console.log(1)'",
  "python3 -c 'print(\"merge\")'",
  "railway logs --service api --environment staging",
  "railway logs --environment production",
  "railway status",
  "railway up --environment staging",
  "railway redeploy --service api -e staging",
  "wrangler deploy --env staging",
  "wrangler dev",
  "wrangler pages deploy dist --branch preview",
  "cf deploy --env staging",
  "cf dns list",
  "bun run verify:changed",
  "bun run --filter @agora/web test x.test.tsx",
  "ls production",
  "cat production.log",
  "docker compose ps",
];

for (const command of allowed) {
  // fails if: an ordinary command is refused, which teaches agents to work around the guard
  test(`allows: ${command}`, () => {
    assert.equal(evaluateCommand(command, context()), null);
  });
}

test("checks the PR the command names, once for each merge in the line", () => {
  // fails if: only the first merge of a compound command is checked
  const block = evaluateCommand("gh pr merge 5 && gh pr merge 6", context());
  assert.match(block.reason, /#6 .*ci\.yml run 10 on sha-6 ended failure/);
});

test("a run of another workflow, pull request or event does not count", () => {
  // fails if: the gate passes on a green run of another workflow file, of another pull request on the same commit, or of
  // a push, which the decoys of every fake PR are; PR 8 has nothing else
  const block = evaluateCommand("gh pr merge 8", context());
  assert.match(block.reason, /ci\.yml has no run of #8 on sha-8/);
});

test("the newest run of each gate workflow, on the PR's own head commit, is the one that counts", () => {
  // fails if: an older green run covers a newer red or running one, an older cancelled run blocks a newer green one, the
  // pull request format is not required, or a green run of another commit counts (#1148 review)
  const sha = (n) => `sha-${n}`;
  const prs = {
    20: {
      base: "development",
      runs: [
        run(CI, 10, "success", sha(20), 20),
        run(FORMAT, 11, "cancelled", sha(20), 20),
        run(FORMAT, 12, "success", sha(20), 20),
      ],
    },
    21: {
      base: "development",
      runs: [
        run(CI, 10, "success", sha(21), 21),
        run(CI, 13, "failure", sha(21), 21),
        run(FORMAT, 11, "success", sha(21), 21),
      ],
    },
    22: { base: "development", runs: [run(CI, 10, "success", sha(22), 22)] },
    23: {
      base: "development",
      // A new run waiting on its jobs: the green of the older one does not stand in for it.
      runs: [
        run(CI, 10, "success", sha(23), 23),
        run(CI, 13, undefined, sha(23), 23),
        run(FORMAT, 11, "success", sha(23), 23),
      ],
    },
    24: {
      base: "development",
      runs: [run(CI, 10, "success", "older-commit", 24), run(FORMAT, 11, "success", "older-commit", 24)],
    },
  };
  assert.equal(evaluateCommand("gh pr merge 20", context({ prs })), null);
  assert.match(evaluateCommand("gh pr merge 21", context({ prs })).reason, /ci\.yml run 13 on sha-21 ended failure/);
  assert.match(evaluateCommand("gh pr merge 22", context({ prs })).reason, /pr-format\.yml has no run of #22/);
  assert.match(evaluateCommand("gh pr merge 23", context({ prs })).reason, /ci\.yml run 13 on sha-23 is in_progress/);
  assert.match(evaluateCommand("gh pr merge 24", context({ prs })).reason, /has no run of #24 on sha-24/);
});

test("runs that cannot be read refuse the merge", () => {
  // fails if: an unreadable answer from GitHub is taken as green
  const prs = { 25: { base: "development", runs: "not a list" } };
  assert.match(evaluateCommand("gh pr merge 25", context({ prs })).reason, /could not read the runs of the Actions CI/);
});

test("the local CI in place of Actions is the founder's, not an agent's", () => {
  // fails if: an agent takes the fallback on its own, or hides the flag in a variable (#1148)
  for (const command of [
    "bun run publish:pr fix/1-x /tmp/pr.md --local-ci",
    "bun run publish:pr -- --local-ci fix/1-x /tmp/pr.md",
    "scripts/ci-lock.sh node scripts/publish-pr.mjs fix/1-x /tmp/pr.md --local-ci",
    "bun run publish:pr fix/1-x /tmp/pr.md $FLAG",
    "bun run publish:pr fix/1-x --local-ci /tmp/pr.md",
  ]) {
    assert.match(evaluateCommand(command, context())?.reason ?? "", /founder's decision/, command);
  }
  assert.match(
    evaluateCommand('bun run publish:pr fix/1-x "$BODY"', context())?.reason ?? "",
    /founder's decision/,
    "an unquoted variable could split into the description and the flag",
  );
  assert.equal(evaluateCommand("bun run publish:pr fix/1-x ~/.local/state/pr.md", context()), null);
});

test("a check run is not written by hand", () => {
  // fails if: an agent posts the check the merge gate reads
  for (const command of [
    "gh api repos/try-agora-ai/agora/check-runs -f name='CI passed' -f head_sha=abc -f conclusion=success",
    "curl -d x https://api.github.com/repos/o/r/check-runs",
  ]) {
    assert.match(evaluateCommand(command, context())?.reason ?? "", /check run/, command);
  }
  assert.equal(evaluateCommand("gh api repos/try-agora-ai/agora/commits/abc/check-runs", context()), null);
});

test("asks GitHub for the head commit and its runs in the repository the command names", () => {
  // fails if: `-R` is dropped, and the runs of a PR with the same number in the current repository are read
  const ctx = context();
  evaluateCommand("gh -R try-agora-ai/agora pr merge 5", ctx);
  assert.deepEqual(ctx.ghCalls[0], [
    "pr",
    "view",
    "5",
    "--json",
    "url,number,baseRefName,headRefOid",
    "--repo",
    "try-agora-ai/agora",
  ]);
  assert.equal(
    ctx.ghCalls[1][1],
    "repos/try-agora-ai/agora/actions/runs?head_sha=sha-5&event=pull_request&per_page=100",
  );
});

test("a merge in another repository is not this project's gate", () => {
  // fails if: the guard refuses merges in repositories that have no such check at all
  const prs = { 70: { base: "main", repo: "someone/else" } };
  assert.equal(evaluateCommand("gh pr merge 70 -R someone/else", context({ prs })), null);
});

const WEBSITE = "https://github.com/try-agora-ai/website.git";
const THIS_PROJECT = "git@github.com:try-agora-ai/agora.git";
const withOrigin = (url) => context({ git: () => ({ status: 0, stdout: `${url}\n` }) });

// fails if: the gate on main stops at this project, or an agent reaches this main by naming it some other way
for (const [command, ctx] of [
  ["gh pr create --base main --repo try-agora-ai/website --title x", context()],
  ["gh -R try-agora-ai/website pr create --base main --title x", context()],
  ["gh pr edit 5 --base main --repo try-agora-ai/website", context()],
  ["gh pr create --base main --title x", withOrigin(WEBSITE)],
  ["gh pr edit https://github.com/try-agora-ai/website/pull/5 --base main", withOrigin(WEBSITE)],
]) {
  test(`allows a PR at another repository's main: ${command}`, () => {
    assert.equal(evaluateCommand(command, ctx), null);
  });
}
for (const [command, ctx] of [
  ["gh pr create --base main --repo try-agora-ai/agora --title x", withOrigin(WEBSITE)],
  ["gh pr create --base main --repo https://github.com/try-agora-ai/agora --title x", withOrigin(WEBSITE)],
  ["gh pr create --base main -R try-agora-ai/website -R try-agora-ai/agora --title x", context()],
  ['gh pr create --base main --repo "$TARGET" --title x', withOrigin(WEBSITE)],
  ["GH_REPO=try-agora-ai/agora gh pr create --base main --title x", withOrigin(WEBSITE)],
  ["env GH_REPO=try-agora-ai/agora gh pr create --base main --title x", withOrigin(WEBSITE)],
  ["gh pr create --base main --title x", withOrigin(THIS_PROJECT)],
  ["gh pr edit https://github.com/try-agora-ai/agora/pull/5 --base main", withOrigin(WEBSITE)],
  [
    "gh pr edit https://github.com/try-agora-ai/agora/pull/5 --base main --repo try-agora-ai/website",
    withOrigin(WEBSITE),
  ],
  ['gh pr edit "$PR" --base main', withOrigin(WEBSITE)],
  ['gh pr create --base main --title x --body "-Remove the old flow"', withOrigin(THIS_PROJECT)],
  ['gh pr create --base main --title x --body "--repo=try-agora-ai/website"', withOrigin(THIS_PROJECT)],
  ['gh pr edit 5 --base main --title "--repo=x"', withOrigin(THIS_PROJECT)],
  ["gh pr create --base main --repo=", withOrigin(THIS_PROJECT)],
  ['gh pr create --base main -R ""', withOrigin(THIS_PROJECT)],
  ["gh --repo= pr create --base main", withOrigin(THIS_PROJECT)],
  ["gh pr create --base main --title x --repo", withOrigin(THIS_PROJECT)],
  ["echo try-agora-ai/agora | xargs -I{} gh pr create --base main --repo {}", withOrigin(WEBSITE)],
  ["gh pr create --base main --repo=try-agora-ai/agora", withOrigin(WEBSITE)],
  ["gh pr create --base main -Rtry-agora-ai/agora", withOrigin(WEBSITE)],
  ["gh pr create --base main --repo TRY-AGORA-AI/AGORA", withOrigin(WEBSITE)],
  ["gh pr create --base main --repo https://github.com/try-agora-ai/agora//", withOrigin(WEBSITE)],
  ["gh pr create --base main --repo https://github.com/try-agora-ai/agora?x=1", withOrigin(WEBSITE)],
  ["gh pr create --base main --title x", context()],
]) {
  test(`refuses a PR at this project's main, or at one it cannot tell apart: ${command}`, () => {
    assert.match(evaluateCommand(command, ctx)?.reason ?? "", /main/);
  });
}

test("runs gh in the directory the command moved to", () => {
  // fails if: `cd other && gh pr merge` reads the PR of the original directory
  const ctx = context();
  const calls = [];
  const gh = ctx.gh;
  ctx.gh = (args, cwd) => {
    calls.push(cwd);
    return gh(args);
  };
  evaluateCommand("cd other && gh pr merge 5", ctx);
  // Two calls since #1148: the PR, then the Actions runs of its head commit.
  assert.deepEqual(calls, ["/repo/other", "/repo/other"]);
});

test("refuses a push when the versioned hooks are not active in that checkout", () => {
  // fails if: a checkout without the install step pushes past the pre-push gate
  const git = (args) => {
    if (args.join(" ") === "rev-parse --show-toplevel") return { status: 0, stdout: `${repoRoot}\n` };
    if (args.join(" ") === "config core.hooksPath") return { status: 1, stdout: "" };
    return { status: 1, stdout: "" };
  };
  const block = evaluateCommand("git push", context({ git }));
  assert.match(block.fix, /bun install/);
});

test("refuses a commit when the versioned hooks are not active in that checkout", () => {
  // fails if: a checkout without the install step commits past the pre-commit scan
  const git = (args) =>
    args.join(" ") === "rev-parse --show-toplevel" ? { status: 0, stdout: `${repoRoot}\n` } : { status: 1, stdout: "" };
  const block = evaluateCommand("git commit -m x", context({ git }));
  assert.match(block.fix, /bun install/);
});

test("refuses a commit with a secret and names the place, not the value", () => {
  // fails if: the scan runs on nothing, or the refusal repeats the secret in the agent's transcript
  const seen = [];
  const stagedSecrets = (cwd, options) => {
    seen.push([cwd, options.includeUnstaged]);
    return [{ file: "a.ts", line: 3, kind: "GitHub token" }];
  };
  const block = evaluateCommand("git commit -am x", context({ stagedSecrets }));
  assert.match(block.reason, /a\.ts:3 \(GitHub token\)/);
  assert.deepEqual(seen, [["/repo", true]]);
  assert.equal(evaluateCommand("git commit -m x", context()), null);
});

test("uses the directory of git -C for the secret scan", () => {
  // fails if: `git -C other commit` scans the index of the wrong repository
  const seen = [];
  const stagedSecrets = (cwd) => {
    seen.push(cwd);
    return [];
  };
  evaluateCommand("git -C /other commit -m x", context({ stagedSecrets }));
  assert.deepEqual(seen, ["/other"]);
});

for (const command of [
  "rm packages/domain/migrations/0001_x.sql",
  "mv packages/domain/migrations/0001_x.sql y",
  "cp y packages/domain/migrations/0001_x.sql",
  "echo x > packages/domain/migrations/0001_x.sql",
  "echo x >> packages/domain/migrations/0001_x.sql",
  "echo x | tee packages/domain/migrations/0001_x.sql",
  "sed -i s/a/b/ packages/domain/migrations/0001_x.sql",
  "perl -pi -e s/a/b/ packages/domain/migrations/0001_x.sql",
  "truncate -s0 packages/domain/migrations/0001_x.sql",
  "git rm packages/domain/migrations/0001_x.sql",
  "dd if=y of=packages/domain/migrations/0001_x.sql",
  "cd packages/domain && rm migrations/0001_x.sql",
]) {
  // fails if: a shell write reaches a protected file that the Edit tool could not
  test(`blocks a shell write to a protected file: ${command}`, () => {
    const protectedReason = (path) =>
      path === "/repo/packages/domain/migrations/0001_x.sql"
        ? { reason: "applied migration", fix: "write a new migration" }
        : null;
    const block = evaluateCommand(command, context({ protectedReason }));
    assert.ok(block);
    assert.match(block.reason, /applied migration/);
  });
}

test("tells the check which targets are removed, since a folder is only protected for what it holds then", () => {
  // fails if: `rm -rf` of a folder is judged like a write into it, and the whole protected folder goes away
  const seen = [];
  const protectedReason = (path, options) => {
    seen.push([path, options?.removes === true]);
    return null;
  };
  for (const command of ["rm -rf a", "mv b c", "cp d e", "echo x > f", "git rm g", "git mv h i"]) {
    evaluateCommand(command, context({ protectedReason }));
  }
  assert.deepEqual(seen, [
    ["/repo/a", true],
    ["/repo/b", true],
    ["/repo/c", false],
    ["/repo/e", false],
    ["/repo/f", false],
    ["/repo/g", true],
    ["/repo/h", true],
    ["/repo/i", false],
  ]);
});

for (const command of [
  "cat packages/domain/migrations/0001_x.sql",
  "cp packages/domain/migrations/0001_x.sql /tmp/y",
  "sed -n 1,3p packages/domain/migrations/0001_x.sql",
  "git checkout origin/development -- packages/domain/migrations",
  "git diff packages/domain/migrations/0001_x.sql",
  "bun run db:generate --name x",
]) {
  // fails if: reading a protected file, or the documented renumbering flow, is refused
  test(`allows reading or regenerating a protected file: ${command}`, () => {
    const protectedReason = (path) =>
      path.includes("/migrations") ? { reason: "applied migration", fix: "write a new migration" } : null;
    assert.equal(evaluateCommand(command, context({ protectedReason })), null);
  });
}

const RECEIPTS = "/home/u/.local/state/agora/ci/mutation-receipts";
const STATE_ENV = { HOME: "/home/u", XDG_STATE_HOME: "/home/u/.local/state" };
const receiptReason = (path) =>
  path === RECEIPTS || path.startsWith(`${RECEIPTS}/`)
    ? { reason: `${path} is a mutation receipt`, fix: "scripts/ci-lock.sh bun run test:mutation:changed" }
    : null;

for (const [command, reason] of [
  // fails if: an agent forges or discards a mutation receipt with a shell write the Write tool could not make (#973)
  ["echo {} > ~/.local/state/agora/ci/mutation-receipts/abc.json", /mutation receipt/],
  ["echo {} >> $HOME/.local/state/agora/ci/mutation-receipts/abc.json", /mutation receipt/],
  [`echo {} | tee "\${XDG_STATE_HOME}/agora/ci/mutation-receipts/abc.json"`, /mutation receipt/],
  ["cp /tmp/r.json $XDG_STATE_HOME/agora/ci/mutation-receipts/abc.json", /mutation receipt/],
  ["mv ~/.local/state/agora/ci/mutation-receipts/abc.json /tmp/x", /mutation receipt/],
  ["rm -f ~/.local/state/agora/ci/mutation-receipts/abc.json", /mutation receipt/],
  ["rm -rf ~/.local/state/agora/ci/mutation-receipts", /mutation receipt/],
  ["sed -i s/1/0/ ~/.local/state/agora/ci/mutation-receipts/abc.json", /mutation receipt/],
  ["cd ~/.local/state/agora/ci/mutation-receipts && rm abc.json", /mutation receipt/],
  ["cd $HOME/.local/state/agora/ci/mutation-receipts && echo {} > abc.json", /mutation receipt/],
  ["cd ~ && echo {} > .local/state/agora/ci/mutation-receipts/abc.json", /mutation receipt/],
  [
    'node -e \'require("fs").writeFileSync(process.env.HOME+"/.local/state/agora/ci/mutation-receipts/a.json","{}")\'',
    /inline code/,
  ],
  ['node -e \'import("./scripts/mutation-receipt.mjs").then(m=>m.writeReceipt({sha:"abc"}))\'', /inline code/],
]) {
  test(`blocks a shell write to a mutation receipt: ${command}`, () => {
    const block = evaluateCommand(command, context({ protectedReason: receiptReason, env: STATE_ENV }));
    assert.match(block?.reason ?? "", reason);
  });
}

for (const command of [
  // fails if: reading a receipt, or the mutation run that writes it, is refused
  "cat ~/.local/state/agora/ci/mutation-receipts/abc.json",
  "jq .exit $HOME/.local/state/agora/ci/mutation-receipts/abc.json",
  "ls ~/.local/state/agora/ci/mutation-receipts",
  "cp ~/.local/state/agora/ci/mutation-receipts/abc.json /tmp/r.json",
  "scripts/ci-lock.sh bun run test:mutation:changed",
  "echo x > ~/notes.txt",
  'cd "$DIR" && echo x > abc.json',
]) {
  test(`allows reading a mutation receipt or writing elsewhere: ${command}`, () => {
    assert.equal(evaluateCommand(command, context({ protectedReason: receiptReason, env: STATE_ENV })), null);
  });
}

test("expands the home and state folders the way the shell does", () => {
  // fails if: a path spelled with ~, $HOME or $XDG_STATE_HOME reaches the check unexpanded, and so unmatched
  const seen = [];
  const protectedReason = (path) => {
    seen.push(path);
    return null;
  };
  for (const command of [
    "echo x > ~",
    "echo x > ~/a",
    "echo x > ~b/a",
    "echo x > $HOME/a",
    `echo x > \${HOME}/a`,
    "echo x > $HOMEX/a",
    "echo x > $XDG_STATE_HOME/a",
    `echo x > \${XDG_STATE_HOME}/a`,
    "echo x > a/~/b",
  ]) {
    evaluateCommand(command, context({ protectedReason, env: STATE_ENV }));
  }
  assert.deepEqual(seen, [
    "/home/u",
    "/home/u/a",
    "/repo/~b/a",
    "/home/u/a",
    "/home/u/a",
    "/repo/$HOMEX/a",
    "/home/u/.local/state/a",
    "/home/u/.local/state/a",
    "/repo/a/~/b",
  ]);
});

test("an unset variable expands to nothing, and an unset HOME to the user's home", () => {
  // fails if: the expansion invents a folder the shell would not write to
  const seen = [];
  const protectedReason = (path) => {
    seen.push(path);
    return null;
  };
  evaluateCommand("echo x > $XDG_STATE_HOME/a; echo x > ~/a", context({ protectedReason, env: {} }));
  assert.deepEqual(seen, ["/a", join(homedir(), "a")]);
});
