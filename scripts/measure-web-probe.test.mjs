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
