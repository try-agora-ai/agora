import { appendFileSync } from "node:fs";
import { createJsonLogger } from "@agora/domain/logger";
import { exportLog, shutdownTelemetry, traceFields } from "@agora/telemetry";
import pg from "pg";
import { loadConfig } from "../../apps/api/src/config.ts";
import { createDeps } from "../../apps/api/src/deps.ts";
import { startServer } from "../../apps/api/src/server.ts";
import { epoch } from "./common.mjs";

// Probe only in this entry point: no SQL parameters or Room content leave the process.
const file = process.env.LAB_PROBE_FILE;
let records = [];
const emit = (value) => records.push({ at: epoch(), ...traceFields(), ...value });
const flush = () => {
  if (records.length) appendFileSync(file, `${records.map((item) => JSON.stringify(item)).join("\n")}\n`);
  records = [];
};
const timer = setInterval(flush, 1000);
timer.unref();
const original = pg.Client.prototype.query;
let connection = 0;
const ids = new WeakMap();
const writes = new WeakSet();
pg.Client.prototype.query = function (...args) {
  if (!ids.has(this)) ids.set(this, ++connection);
  const sql = typeof args[0] === "string" ? args[0] : (args[0]?.text ?? "");
  const operation = sql.trim().split(/\s/)[0]?.toUpperCase();
  if (/insert into "?room_event"?/i.test(sql)) writes.add(this);
  const writer = writes.has(this);
  const began = epoch();
  const done = () => {
    emit({ kind: "sql", connection: ids.get(this), operation, writer, began, durationMs: epoch() - began });
    if (operation === "COMMIT" || operation === "ROLLBACK") writes.delete(this);
  };
  const last = args.at(-1);
  if (typeof last === "function") {
    args[args.length - 1] = (...callbackArgs) => {
      done();
      return last(...callbackArgs);
    };
    return original.apply(this, args);
  }
  const result = original.apply(this, args);
  if (result && typeof result.then === "function")
    return result.then(
      (value) => {
        done();
        return value;
      },
      (error) => {
        done();
        throw error;
      },
    );
  return result;
};
const config = loadConfig();
const logger = createJsonLogger({
  level: "info",
  context: traceFields,
  forward: (entry) => {
    exportLog(entry);
    if (["room event appended", "room events delivered", "room replay delivered"].includes(entry.msg))
      emit({ kind: "domain", message: entry.msg, ...entry.fields });
  },
});
const deps = createDeps(config, logger);
const publish = deps.redis.publish.bind(deps.redis);
deps.redis.publish = async (channel, message) => {
  const began = epoch();
  await publish(channel, message);
  if (channel.startsWith("room:")) {
    const { roomId, seq } = JSON.parse(message);
    emit({ kind: "publish", roomId, seq, began, durationMs: epoch() - began });
  }
};
startServer(deps, config, {
  on: (signal, listener) => process.on(signal, listener),
  exit: (code) => {
    flush();
    void shutdownTelemetry(3000).then(() => process.exit(code));
  },
});
