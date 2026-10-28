import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// nginx -T prints each included file separately, not at the include's position.
const files = new Map();
const dump = readFileSync(0, "utf8");
for (const match of dump.matchAll(
  /^# configuration file ([^\n]+):\n([\s\S]*?)(?=^# configuration file |$(?![\s\S]))/gm,
)) {
  files.set(match[1], match[2]);
}

function parse(source) {
  // Quoted strings may contain braces, semicolons and # (for example a JSON error body).
  const tokens = source
    .match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[^\n]*|[{};]|[^\s{};"'#]+/g)
    .filter((token) => !token.startsWith("#"));
  let position = 0;
  function block(nested = false) {
    const nodes = [];
    while (position < tokens.length) {
      if (tokens[position] === "}") {
        assert.ok(nested, "Unexpected nginx closing brace");
        position++;
        return nodes;
      }
      const words = [];
      while (position < tokens.length && !["{", ";", "}"].includes(tokens[position])) {
        words.push(tokens[position++].replace(/^(["'])([\s\S]*)\1$/, "$2"));
      }
      const delimiter = tokens[position++];
      assert.ok(words.length && ["{", ";"].includes(delimiter), "Invalid nginx directive");
      nodes.push({ words, children: delimiter === "{" ? block(true) : [] });
    }
    assert.ok(!nested, "Unclosed nginx block");
    return nodes;
  }
  return block();
}

function expand(path, ancestors = []) {
  assert.ok(!ancestors.includes(path), `Cyclic nginx include: ${path}`);
  assert.ok(files.has(path), `Missing nginx file in dump: ${path}`);
  function includes(nodes) {
    return nodes.flatMap((node) => {
      if (node.words[0] !== "include") return [{ ...node, children: includes(node.children) }];
      const pattern = node.words[1];
      const matcher = new RegExp(
        `^${pattern
          .split("*")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*")}$`,
      );
      const paths = [...files.keys()].filter((file) => matcher.test(file)).sort();
      assert.ok(paths.length, `Missing nginx include in dump: ${pattern}`);
      return paths.flatMap((file) => expand(file, [...ancestors, path]));
    });
  }
  return includes(parse(files.get(path)));
}

try {
  const root = expand("/etc/nginx/nginx.conf");
  const http = root.filter((node) => node.words[0] === "http");
  assert.equal(http.length, 1, "Expected one nginx http block");
  const servers = http[0].children.filter((node) => node.words[0] === "server");
  assert.equal(servers.length, 1, "SSE check requires the image's single HTTP server");
  const locations = servers[0].children.filter((node) => node.words[0] === "location");
  // Fail closed if routing grows beyond the image's flat exact/prefix locations. A new regex or nested
  // location needs an explicit update here, rather than silently checking a location nginx would not use.
  for (const node of locations) {
    assert.ok(
      !node.children.some((child) => child.words[0] === "location"),
      "Nested nginx locations need SSE routing analysis",
    );
    const [, modifier, path] = node.words;
    assert.ok(
      (node.words.length === 2 && (modifier.startsWith("/") || modifier.startsWith("@"))) ||
        (node.words.length === 3 && ["=", "^~"].includes(modifier) && path.startsWith("/")),
      "Unsupported nginx location needs SSE routing analysis",
    );
  }
  const route = "/api/realtime";
  const exact = locations.find((node) => node.words[1] === "=" && node.words[2] === route);
  const prefix = locations
    .filter((node) => node.words[1] !== "=" && route.startsWith(node.words.at(-1)))
    .sort((a, b) => b.words.at(-1).length - a.words.at(-1).length)[0];
  const selected = exact ?? prefix;
  assert.ok(selected, "No nginx location serves the SSE route");
  assert.ok(
    selected.children.some((node) => node.words.join(" ") === "proxy_buffering off"),
    `SSE ${route} (${selected.words.join(" ")}) must explicitly set proxy_buffering off`,
  );
  console.log(`SSE ${route}: ${selected.words.join(" ")} sets proxy_buffering off`);
} catch (error) {
  console.error(`SSE proxy check: ${error.message}`);
  process.exitCode = 1;
}
