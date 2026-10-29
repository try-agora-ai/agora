import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { browserProbe } from "./measure-web-fixtures.mjs";

// fails if: CLS sums separate sessions or user-input shifts, LCP is not the latest candidate, or non-interactions become INP
test("the browser probe records latest LCP, the largest CLS session and real interactions", () => {
  const observers = new Map();
  const window = {};
  runInNewContext(`(${browserProbe.toString()})()`, {
    window,
    setTimeout,
    MessageEvent,
    PerformanceObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe({ type }) {
        observers.set(type, this.callback);
      }
    },
  });
  const emit = (type, entries) => observers.get(type)({ getEntries: () => entries });
  emit("largest-contentful-paint", [{ startTime: 100 }, { startTime: 700 }]);
  emit("layout-shift", [
    { startTime: 100, value: 0.01, hadRecentInput: false },
    { startTime: 200, value: 0.02, hadRecentInput: false },
    { startTime: 300, value: 0.5, hadRecentInput: true },
    { startTime: 2000, value: 0.04, hadRecentInput: false },
  ]);
  assert.equal(Number(window.measure.cls.toFixed(3)), 0.04);
  emit("layout-shift", [
    { startTime: 2800, value: 0.02, hadRecentInput: false },
    { startTime: 3600, value: 0.01, hadRecentInput: false },
    { startTime: 4400, value: 0.01, hadRecentInput: false },
    { startTime: 5200, value: 0.01, hadRecentInput: false },
    { startTime: 6000, value: 0.01, hadRecentInput: false },
    { startTime: 6800, value: 0.01, hadRecentInput: false },
    { startTime: 7600, value: 0.08, hadRecentInput: false },
  ]);
  emit("event", [
    { interactionId: 0, duration: 500 },
    { interactionId: 1, duration: 64 },
  ]);
  assert.equal(window.measure.lcp, 700);
  assert.equal(Number(window.measure.cls.toFixed(3)), 0.11);
  assert.deepEqual(Array.from(window.measure.interactions), [64]);
});

// fails if: changing phase inherits the preceding session or pending observer entries leak into the next phase
test("CLS phase boundaries drain pending shifts and reset the session", () => {
  let emit;
  let pending = [];
  const window = {};
  runInNewContext(`(${browserProbe.toString()})()`, {
    window,
    setTimeout,
    MessageEvent,
    PerformanceObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe({ type }) {
        if (type === "layout-shift") emit = (entries) => this.callback({ getEntries: () => entries });
      }
      takeRecords() {
        const records = pending;
        pending = [];
        return records;
      }
    },
  });
  assert.equal(typeof window.measure.resetCls, "function");
  emit([{ startTime: 100, value: 0.03, hadRecentInput: false }]);
  pending = [{ startTime: 200, value: 0.1, hadRecentInput: false }];
  assert.equal(window.measure.resetCls(), 0.13);
  emit([{ startTime: 300, value: 0.2, hadRecentInput: false }]);
  assert.equal(window.measure.resetCls(), 0.2);
  assert.equal(window.measure.cls, 0);
  emit([{ startTime: 400, value: 0.01, hadRecentInput: false }]);
  assert.equal(window.measure.cls, 0.01);
});

// fails if: ready omits the subscribed Room or advertises the old history cursor instead of the replay end
test("ready advertises each subscribed Room's current last seq before delivering events", () => {
  const tasks = [];
  const window = {};
  runInNewContext(`(${browserProbe.toString()})()`, {
    window,
    URL,
    setTimeout: (task) => tasks.push(task),
    MessageEvent,
    PerformanceObserver: class {
      observe() {
        // This transport-only test does not deliver performance entries.
      }
    },
  });
  const first = new window.EventSource("/api/realtime?room=room_a:500&room=room_b:10&stream=first");
  const ready = [];
  first.addEventListener("ready", (event) => ready.push(JSON.parse(event.data)));
  tasks.shift()();
  assert.deepEqual(ready, [
    {
      rooms: [
        { roomId: "room_a", lastSeq: 500 },
        { roomId: "room_b", lastSeq: 500 },
      ],
    },
  ]);
  window.measure.lastSeq = 600;
  const replacement = new window.EventSource("/api/realtime?room=room_a:500&stream=second");
  replacement.addEventListener("ready", (event) => ready.push(JSON.parse(event.data)));
  tasks.shift()();
  assert.deepEqual(ready[1], { rooms: [{ roomId: "room_a", lastSeq: 600 }] });
});
