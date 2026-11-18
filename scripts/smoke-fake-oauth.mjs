// Google's OAuth faked for the image smoke test (scripts/smoke-images.sh, #247): the token endpoint takes the code
// `smoke-code` once from the client `smoke-client`, and the Drive API's `about` names the account of the token it
// handed out. No real provider is ever called by the smoke test.
import { createServer } from "node:http";

const PORT = 8090;
const CLIENT = { id: "smoke-client", secret: "smoke-client-secret" };
const codes = new Set(["smoke-code"]);
const tokens = new Set();

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    const url = new URL(req.url ?? "/", "http://oauth");
    if (req.method === "POST" && url.pathname === "/google/token") {
      const form = new URLSearchParams(raw);
      if (form.get("client_id") !== CLIENT.id || form.get("client_secret") !== CLIENT.secret) {
        return json(res, 401, { error: "invalid_client" });
      }
      if (form.get("grant_type") !== "authorization_code" || !codes.delete(form.get("code") ?? "")) {
        return json(res, 400, { error: "invalid_grant" });
      }
      const token = `smoke-access-${tokens.size + 1}`;
      tokens.add(token);
      return json(res, 200, { access_token: token, refresh_token: "smoke-refresh", expires_in: 3600 });
    }
    if (req.method === "GET" && url.pathname === "/google/about") {
      const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (!tokens.has(token)) return json(res, 401, { error: "invalid_token" });
      return json(res, 200, {
        user: { permissionId: "smoke-permission", displayName: "Agora admin", emailAddress: "agora-admin@smoke.test" },
      });
    }
    json(res, 404, { error: "not_found" });
  });
  // scripts/smoke-images.sh waits for this line: the vault answers 502 to a provider that is not listening yet (#1138).
}).listen(PORT, () => console.log(`fake OAuth listening on ${PORT}`));
