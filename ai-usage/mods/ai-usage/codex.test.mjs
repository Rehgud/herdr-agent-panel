// node --experimental-vm-modules codex.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SourceTextModule, SyntheticModule } from "node:vm";

const unused = () => { throw new Error("unexpected host call"); };
const exports = { div: unused, svg: unused, v_flex: unused, h_flex: unused, Button: {}, randomUUID: unused,
  appHome: unused, exec: unused, theme: unused, checking: unused, props: unused };
const mod = new SourceTextModule(readFileSync(new URL("./codex.js", import.meta.url), "utf8"));
await mod.link(() => new SyntheticModule(Object.keys(exports), function () {
  for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
}));
await mod.evaluate();
const { codexUsage, resetExpiry, codexModelWindows, codexModelSplit, codexModelColors } = mod.namespace;

const week = { usedPercent: 15, windowDurationMins: 10080, resetsAt: 1796587337 };
const five = { usedPercent: 0, windowDurationMins: 300, resetsAt: 1796000000 };
const bucket = { limitId: "codex", planType: "prolite", primary: week, secondary: null };
const weeklyWindow = { bucket: "codex", name: "Codex", kind: "primary", ...week };
assert.deepEqual(codexUsage({ rateLimits: bucket }), { plan: "prolite", windows: [weeklyWindow], resets: null, resetCredits: null });
assert.deepEqual(codexUsage({ rateLimitsByLimitId: {}, rateLimits: bucket }).windows, [weeklyWindow]);
assert.deepEqual(codexUsage({ rateLimits: { primary: five, secondary: week } }), {
  plan: null,
  windows: [{ bucket: "codex", name: "Codex", kind: "primary", ...five }, { bucket: "codex", name: "Codex", kind: "secondary", ...week }],
  resets: null,
  resetCredits: null,
});

// The map wins over the legacy view; a second bucket isn't mistaken for a second model share.
assert.deepEqual(codexUsage({
  rateLimits: { primary: { ...five, usedPercent: 99 } },
  rateLimitsByLimitId: {
    codex: bucket,
    codex_other: { limitName: "Other", primary: { ...five, windowDurationMins: 15 } },
  },
}), {
  plan: "prolite",
  windows: [weeklyWindow, { bucket: "codex_other", name: "Other", kind: "primary", ...five, windowDurationMins: 15 }],
  resets: null,
  resetCredits: null,
});
assert.equal(codexUsage({ rateLimitsByLimitId: { other: { planType: "plus", primary: five }, codex: bucket } }).plan, "prolite");
assert.deepEqual(codexUsage({ rateLimitsByLimitId: { special: { primary: five } } }).windows,
  [{ bucket: "special", name: "special", kind: "primary", ...five }]);
assert.deepEqual(codexUsage({ rateLimits: { primary: { usedPercent: 0 } } }).windows,
  [{ bucket: "codex", name: "Codex", kind: "primary", usedPercent: 0, windowDurationMins: null, resetsAt: null }]);
assert.deepEqual(codexUsage({ rateLimits: { secondary: { usedPercent: 42, windowDurationMins: -1, resetsAt: "invalid" } } }).windows,
  [{ bucket: "codex", name: "Codex", kind: "secondary", usedPercent: 42, windowDurationMins: null, resetsAt: null }]);
for (const result of [null, "bad", {}, { rateLimits: {} }, { rateLimitsByLimitId: [] },
  { rateLimitsByLimitId: { codex: null, other: "bad" } },
  { rateLimits: { primary: { usedPercent: null } } },
  { rateLimits: { primary: { usedPercent: "15" } } },
  { rateLimits: { primary: { usedPercent: Infinity } } },
]) assert.equal(codexUsage(result), null);

// availableCount is authoritative even when credit details are absent or capped.
for (const count of [0, 1, 3]) {
  for (const credits of [null, [], [{}]]) {
    assert.equal(codexUsage({ rateLimits: bucket, rateLimitResetCredits: { availableCount: count, credits } }).resets, count);
  }
}
assert.deepEqual(codexUsage({ rateLimitResetCredits: { availableCount: 0 } }), { plan: null, windows: [], resets: 0, resetCredits: null });
for (const metadata of [null, {}, { availableCount: null }, { availableCount: -1 },
  { availableCount: 1.5 }, { availableCount: "3" }, { availableCount: Infinity }, { credits: [{}, {}] },
]) assert.equal(codexUsage({ rateLimits: bucket, rateLimitResetCredits: metadata }).resets, null);

const details = codexUsage({ rateLimitResetCredits: { availableCount: 3, credits: [
  { status: "available", title: "Full reset", expiresAt: 300 },
  { status: "consumed", title: "Used reset", expiresAt: 100 },
  { status: "expired", title: "Expired reset", expiresAt: 50 },
  null, "bad", {},
  { status: "available", title: " ", expiresAt: "bad" },
  { status: "available", title: "Earlier reset", expiresAt: 200 },
] } });
assert.deepEqual(details.resetCredits, [
  { id: null, title: "Earlier reset", expiresAt: 200, expiresTimeZone: null },
  { id: null, title: "Full reset", expiresAt: 300, expiresTimeZone: null },
  { id: null, title: null, expiresAt: null, expiresTimeZone: null },
]);
assert.equal(details.resets, 3);
assert.equal(codexUsage({ rateLimits: bucket, rateLimitResetCredits: { availableCount: 1, credits: {} } }).resetCredits, null);
assert.deepEqual(codexUsage({ rateLimitResetCredits: { availableCount: 0, credits: [] } }).resetCredits, []);
assert.equal(codexUsage({ rateLimitResetCredits: { availableCount: 1, credits: [
  { status: "available", expiresAt: 1796165016, expiresTimeZone: "EST" },
] } }).resetCredits[0].expiresTimeZone, "EST");
assert.equal(codexUsage({ rateLimitResetCredits: { availableCount: 1, credits: [
  { id: "test-reset-only", status: "available" },
] } }).resetCredits[0].id, "test-reset-only");

const timezone = process.env.TZ;
const dateParts = (...parts) => parts;
try {
  process.env.TZ = "America/New_York";
  assert.deepEqual(resetExpiry(1796165016, dateParts, "EST"), [11, 1, 17, "43", "EST"]);
  assert.deepEqual(resetExpiry(Date.UTC(2026, 6, 1, 21, 43) / 1000, dateParts, "EDT"), [6, 1, 17, "43", "EDT"]);
  assert.deepEqual(resetExpiry(1796165016, dateParts), [11, 1, 17, "43", "GMT-05:00"]);
  assert.deepEqual(resetExpiry(Date.UTC(2026, 11, 2, 5) / 1000, dateParts, "EST"), [11, 2, 0, "00", "EST"]);
  assert.deepEqual(resetExpiry(Date.UTC(2026, 11, 2, 17) / 1000, dateParts, "EST"), [11, 2, 12, "00", "EST"]);
  process.env.TZ = "Asia/Kolkata";
  assert.deepEqual(resetExpiry(Date.UTC(2026, 11, 1, 0, 5) / 1000, dateParts), [11, 1, 5, "35", "GMT+05:30"]);
  for (const value of [null, undefined, "1796165016", NaN, Infinity, 1e20]) assert.equal(resetExpiry(value, dateParts), null);
} finally {
  if (timezone === undefined) delete process.env.TZ;
  else process.env.TZ = timezone;
}


const now = 1795992435;
const weekly = codexUsage({ rateLimits: bucket });
assert.deepEqual(codexModelWindows(weekly, now), [{
  key: `10080:${week.resetsAt}`, minutes: 10080, start: week.resetsAt - 10080 * 60,
}]);
const activeFive = { ...five, resetsAt: now + 3600 };
assert.deepEqual(codexModelWindows(codexUsage({ rateLimits: { primary: activeFive, secondary: week } }), now).map((w) => w.minutes), [300, 10080]);
assert.equal(codexModelWindows(codexUsage({ rateLimits: { primary: week, secondary: week } }), now).length, 1);
assert.deepEqual(codexModelWindows(codexUsage({ rateLimitsByLimitId: { other: { primary: week } } }), now), []);
assert.deepEqual(codexModelWindows(codexUsage({ rateLimits: { primary: { ...week, resetsAt: now - 1 } } }), now), []);
assert.deepEqual(codexModelWindows(codexUsage({ rateLimits: { primary: { usedPercent: 15 } } }), now), []);
assert.deepEqual(codexModelWindows(null, now), []);

const parts = codexModelSplit({ "gpt-6.1-sol": 71, "gpt-6.2-astra": 24, "gpt-6.2-sol": 5, bad: -1, unknown: null });
assert.deepEqual(parts.map((p) => [p.name, p.pct]), [["GPT-6.1 Sol", 71], ["GPT-6.2 Astra", 24], ["GPT-6.2 Sol", 5]]);
assert.ok(Math.abs(codexModelSplit({ a: 1, b: 1, c: 1 }).reduce((n, p) => n + p.pct, 0) - 100) < 1e-9);
for (const value of [null, [], {}, { bad: "1", zero: 0, negative: -1, invalid: Infinity }]) assert.deepEqual(codexModelSplit(value), []);
const palette = { ansi1: "red", ansi2: "green", ansi3: "yellow", ansi4: "blue", ansi5: "purple", ansi6: "cyan", accent: "accent" };
const colors = codexModelColors(["gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol"], palette);
assert.equal(new Set(Object.values(colors)).size, 3);
assert.deepEqual(codexModelColors(["gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.1-sol"], palette), colors);
console.log("codex data ok");
