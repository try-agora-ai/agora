// #1043 (F8): the Email Worker of the agents' invite domain. Cloudflare Email Routing delivers every email sent to
// `*@agents.tryagora.ai` here; the worker takes the calendar invite out of it and posts it, signed, to the API, which
// decides everything else. Nothing of the email is logged. No dependency: the MIME reading below only finds the
// `text/calendar` part, which Google and Outlook send as a part of its own or as an `.ics` attachment.

const MAX_BYTES = 2_000_000;

/** The headers of a MIME part and where its body starts. */
function splitPart(text) {
  const end = text.search(/\r?\n\r?\n/);
  if (end < 0) return { headers: {}, body: "" };
  const raw = text.slice(0, end).replace(/\r?\n[ \t]+/g, " ");
  const headers = {};
  for (const line of raw.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { headers, body: text.slice(end).replace(/^\r?\n\r?\n/, "") };
}

function decode(body, encoding) {
  const kind = (encoding ?? "").toLowerCase();
  if (kind === "base64") {
    const bytes = Uint8Array.from(atob(body.replace(/\s+/g, "")), (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  if (kind === "quoted-printable") {
    const joined = body.replace(/=\r?\n/g, "");
    const bytes = [];
    for (let index = 0; index < joined.length; index += 1) {
      if (joined[index] === "=" && /^[0-9A-F]{2}$/i.test(joined.slice(index + 1, index + 3))) {
        bytes.push(Number.parseInt(joined.slice(index + 1, index + 3), 16));
        index += 2;
      } else {
        bytes.push(joined.charCodeAt(index));
      }
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
  return body;
}

/** The first `text/calendar` part of a MIME message, decoded; null when there is none. */
export function findCalendar(text, depth = 0) {
  if (depth > 5) return null;
  const { headers, body } = splitPart(text);
  const type = headers["content-type"] ?? "text/plain";
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && boundary) {
    for (const part of body.split(`--${boundary}`).slice(1)) {
      if (part.startsWith("--")) break;
      const found = findCalendar(part.replace(/^\r?\n/, ""), depth + 1);
      if (found) return found;
    }
    return null;
  }
  const named = /\.ics"?$/i.test(headers["content-disposition"] ?? "") || /name="?[^"]*\.ics/i.test(type);
  if (/^text\/calendar/i.test(type) || /^application\/ics/i.test(type) || named) {
    return decode(body, headers["content-transfer-encoding"]);
  }
  return null;
}

async function sign(secret, timestamp, body) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export default {
  async email(message, env) {
    if (message.rawSize > MAX_BYTES) {
      message.setReject("Message too large");
      return;
    }
    const raw = await new Response(message.raw).text();
    // The API trusts the sender as the organizer: only an email whose sender domain passed SPF or DKIM goes on.
    const results = (message.headers.get("authentication-results") ?? "").toLowerCase();
    if (!/\b(spf|dkim)=pass\b/.test(results)) {
      message.setReject("Unauthenticated sender");
      return;
    }
    const ics = findCalendar(raw);
    // Not an invite: nothing to do; the sender gets no answer, as for any address that takes no mail.
    if (ics === null) return;
    const body = JSON.stringify({ to: [message.to], from: message.from ?? null, ics });
    const timestamp = String(Date.now());
    const response = await fetch(`${env.AGORA_API_URL}/internal/calendar/invites`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-agora-timestamp": timestamp,
        "x-agora-signature": await sign(env.CALENDAR_INVITE_SECRET, timestamp, body),
      },
      body,
    });
    // A failure of the API makes Email Routing try the delivery again later.
    if (!response.ok && response.status >= 500) throw new Error(`The API answered ${response.status}`);
  },
};
