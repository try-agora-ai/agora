import { createSocket, type Socket } from "node:dgram";
import { afterEach, expect, it } from "vitest";
import { createDnsDomainRecords } from "./dns-domain-records.ts";

type Zone = Record<string, { rcode: number; records: string[][] }>;

const NOERROR = 0;
const SERVFAIL = 2;
const NXDOMAIN = 3;

const sockets: Socket[] = [];

afterEach(async () => {
  await Promise.all(sockets.splice(0).map((socket) => new Promise<void>((resolve) => socket.close(() => resolve()))));
});

/** The end of the question's name, after its labels and the zero that closes them. */
function nameEnd(query: Buffer, start: number): { name: string; end: number } {
  const labels: string[] = [];
  let at = start;
  for (let length = query[at] ?? 0; length > 0; length = query[at] ?? 0) {
    labels.push(query.subarray(at + 1, at + 1 + length).toString("ascii"));
    at += length + 1;
  }
  return { name: labels.join("."), end: at + 1 };
}

/** A DNS server on the loopback, at the network edge: it answers TXT queries from `zone` (RFC 1035, 4.1). */
async function fakeDns(zone: Zone): Promise<string> {
  const socket = createSocket("udp4");
  sockets.push(socket);
  socket.on("message", (query, peer) => {
    const { name, end } = nameEnd(query, 12);
    const question = query.subarray(12, end + 4);
    const { rcode, records } = zone[name] ?? { rcode: NXDOMAIN, records: [] };
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(0x8180 | rcode, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(records.length, 6);
    const answers = records.map((strings) => {
      const data = Buffer.concat(strings.map((text) => Buffer.concat([Buffer.from([text.length]), Buffer.from(text)])));
      const fixed = Buffer.alloc(12);
      fixed.writeUInt16BE(0xc00c, 0); // the name of the question
      fixed.writeUInt16BE(16, 2); // TXT
      fixed.writeUInt16BE(1, 4); // IN
      fixed.writeUInt32BE(60, 6);
      fixed.writeUInt16BE(data.length, 10);
      return Buffer.concat([fixed, data]);
    });
    socket.send(Buffer.concat([header, question, ...answers]), peer.port, peer.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return `127.0.0.1:${socket.address().port}`;
}

// fails if: a record split in strings is answered in pieces, a second record is lost, or another name is asked
it("answers each TXT record of the domain with its strings joined", async () => {
  const server = await fakeDns({
    "acme.com": { rcode: NOERROR, records: [["agora-domain-verification=", "abc"], ["v=spf1 -all"]] },
  });

  expect(await createDnsDomainRecords({ servers: [server] }).txt("acme.com")).toEqual([
    "agora-domain-verification=abc",
    "v=spf1 -all",
  ]);
});

// fails if: a domain without TXT records, or that does not exist, reads as a DNS that did not answer
it.each([
  { case: "has no TXT record", zone: { "acme.com": { rcode: NOERROR, records: [] } } },
  { case: "does not exist", zone: {} },
])("answers no records when the domain $case", async ({ zone }) => {
  const server = await fakeDns(zone);

  expect(await createDnsDomainRecords({ servers: [server] }).txt("acme.com")).toEqual([]);
});

// fails if: a DNS that fails reads as a domain without the record, or escapes as a bug
it("answers null when the DNS fails", async () => {
  const server = await fakeDns({ "acme.com": { rcode: SERVFAIL, records: [] } });

  expect(await createDnsDomainRecords({ servers: [server] }).txt("acme.com")).toBeNull();
});
