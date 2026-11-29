// node --experimental-vm-modules codex-reset.test.mjs
// Every host is mocked: this test cannot start Codex or consume a real reset.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SourceTextModule, SyntheticModule } from "node:vm";

const saved = new Map(), tasks = [], calls = [], responses = [];
let checking = true, props = { lang: "en" }, nonce = 0;
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
const cx = { notify() {}, spawn: (f) => tasks.push(f(cx)), timer: { after() {}, every() {} } };
function element() {
  const state = { kids: [], attrs: {} };
  const proxy = new Proxy(state, { get: (s, key) => key === "kids" || key === "attrs" ? s[key] : (...args) => {
    if (key === "child") s.kids.push(args[0]);
    else if (key === "children") s.kids.push(...args[0]);
    else if (key === "when") { if (args[0]) args[1](proxy); }
    else s.attrs[key] = args[0];
    return proxy;
  } });
  return proxy;
}
const host = {
  home: () => "/test-home", appHome: () => "/test-config", props: () => props, checking: () => checking,
  readTextFile: async () => null, watchFolder: () => { throw Error("unexpected watch"); },
  theme: () => ({}), layout: () => null, settings: () => ({ zoom: 1 }), run() {},
  exec: async (command, args) => {
    calls.push({ command, args });
    assert.equal(command, "python3");
    assert.ok(responses.length, "unexpected command: no mocked response queued");
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result;
  },
};
function stub(values) {
  return new SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  });
}
const mod = new SourceTextModule(readFileSync(new URL("./codex.js", import.meta.url), "utf8"));
await mod.link(async (name) => name === "./limits.js"
  ? new SourceTextModule(readFileSync(new URL(name, import.meta.url), "utf8"))
  : stub(name === "herdr" ? host : name === "crypto"
    ? { randomUUID: () => `00000000-0000-4000-8000-${String(++nonce).padStart(12, "0")}` }
    : name === "gpui-kit" ? { View: class {}, div: element, svg: element }
    : { h_flex: element, v_flex: element, Button: { new: (id) => element().id(id) } }));
await mod.evaluate();
async function settle() { while (tasks.length) await Promise.all(tasks.splice(0)); }
const id = "test-reset-only";
const credit = { id, title: "Full reset", expiresAt: Date.now() / 1000 + 3600 };
const snapshot = () => ({ at: Date.now() / 1000, plan: "prolite", windows: [], resets: 3, resetCredits: [credit] });
const reply = (outcome) => ({ code: 0, stdout: JSON.stringify({ outcome }) });
const reading = { code: 0, stdout: JSON.stringify({ at: 1000, rateLimitResetCredits: { availableCount: 3, credits: [
  { ...credit, status: "available" },
] } }) };
async function fresh(clear = true) {
  if (clear) saved.clear();
  calls.length = 0; responses.length = 0;
  checking = true; props = { lang: "en" };
  const view = new mod.namespace.default({ span: () => "", limit: () => null, lang: () => props.lang ?? "en" }); view.init(cx); await settle();
  assert.equal(calls.length, 0, "initial checks must never redeem a reset");
  view.data = snapshot(); checking = false;
  return view;
}
function find(node, id) {
  if (node?.attrs?.id === id) return node;
  for (const child of node?.kids ?? []) { const found = find(child, id); if (found) return found; }
}
function words(node) { return typeof node === "string" ? [node] : node?.kids.flatMap(words) ?? []; }

let view = await fresh();
view.useReset(id, cx); assert.equal(calls.length, 0, "confirmation is required");
view.open.resets = true;
assert.ok(find(view.render(), "use-reset-0"));
view.prepareReset(id, cx);
assert.equal(calls.length, 0, "opening confirmation is read-only");
assert.ok(find(view.render(), "confirm-reset-0"));
assert.ok(words(view.render()).some((text) => text.includes("cannot be undone")));
props.lang = "ko";
assert.ok(words(view.render()).includes("초기화 확인"));
assert.ok(words(view.render()).some((text) => text.includes("되돌릴 수 없습니다")));
view.confirmReset = null; view.useReset(id, cx); assert.equal(calls.length, 0);

for (const mode of ["check", "demo", "polling", "expired", "missing-id"]) {
  view = await fresh(); view.confirmReset = id;
  if (mode === "check") checking = true;
  if (mode === "demo") props = { demo: true };
  if (mode === "polling") view.codexBusy = true;
  if (mode === "expired") view.data.resetCredits = [{ ...credit, expiresAt: 1 }];
  if (mode === "missing-id") view.data.resetCredits = [{ ...credit, id: null }];
  view.useReset(id, cx); assert.equal(calls.length, 0, mode);
}

view = await fresh(); view.prepareReset(id, cx);
const store = globalThis.localStorage.setItem;
globalThis.localStorage.setItem = () => { throw Error("test storage failure"); };
view.useReset(id, cx); assert.equal(calls.length, 0); assert.ok(view.resetStatus.includes("Nothing was sent"));
globalThis.localStorage.setItem = store;

view = await fresh(); view.prepareReset(id, cx);
let release;
responses.push(new Promise((resolve) => { release = resolve; }), reading);
view.useReset(id, cx); view.useReset(id, cx); view.refreshCodex(cx);
assert.equal(calls.length, 1, "duplicate activation and timer polling are blocked while pending");
assert.equal(view.resetBusy, true);
assert.ok(saved.has("reset-attempt"), "the retry key must be saved before sending");
release(reply("reset")); await settle();
assert.equal(view.resetBusy, false); assert.equal(view.canUseReset(id), false);
assert.deepEqual(calls.map((c) => c.args.slice(2, 3)), [["--use-reset"], []]);
assert.equal(calls[0].args[3], id);

view = await fresh(); view.prepareReset(id, cx);
responses.push(new Error("mock timeout"), reading); view.useReset(id, cx); await settle();
const retryKey = calls[0].args.at(-1);
assert.equal(view.resetAttempt.key, retryKey);
assert.equal(calls.filter((c) => c.args.includes("--use-reset")).length, 1, "no automatic redemption retry");
view = await fresh(false); view.prepareReset(id, cx);
responses.push(reply("alreadyRedeemed"), reading); view.useReset(id, cx); await settle();
assert.equal(calls[0].args.at(-1), retryKey, "reloads and retries keep the original idempotency key");
assert.equal(view.canUseReset(id), false);

for (const outcome of ["nothingToReset", "noCredit"]) {
  view = await fresh(); view.prepareReset(id, cx);
  responses.push(reply(outcome), reading); view.useReset(id, cx); await settle();
  const previous = calls[0].args.at(-1);
  view.prepareReset(id, cx); responses.push(reply(outcome), reading); view.useReset(id, cx); await settle();
  assert.notEqual(calls[2].args.at(-1), previous, "a definitive non-redemption allows a new logical attempt");
}

for (const result of [{ code: 1, stdout: "" }, { code: 0, stdout: "not JSON" }, reply("unknown"), reply("constructor")]) {
  view = await fresh(); view.prepareReset(id, cx);
  responses.push(result, reading); view.useReset(id, cx); await settle();
  assert.equal(view.resetAttempt.outcome, undefined);
  assert.ok(view.resetStatus.includes("Could not confirm"));
  assert.equal(calls.length, 2, "only an explicit redemption and a read-only refresh are sent");
}
view = await fresh();
const now = Date.now() / 1000;
const window = { bucket: "codex", name: "Codex", kind: "primary", usedPercent: 16, windowDurationMins: 10080, resetsAt: now + 86400 };
view.data.windows = [window]; view.open.models = true;
responses.push({ code: 0, stdout: JSON.stringify([{ "gpt-6.1-sol": 75, "gpt-6.2-astra": 25 }]) });
view.refreshSplit(cx); view.refreshSplit(cx); await settle();
assert.equal(calls.length, 1);
assert.equal(calls[0].args.length, 3, "weekly-only usage scans one window");
assert.ok(calls[0].args[1].endsWith("codex-model-usage.py"));
assert.equal(Number(calls[0].args[2]), window.resetsAt - 10080 * 60);
assert.deepEqual(view.split[0].parts.map((p) => p.pct), [75, 25]);
assert.ok(find(view.render(), "fold-codex-models"));
assert.ok(words(view.render()).includes("GPT-6.1 Sol"));
props.lang = "ko";
assert.ok(words(view.render()).includes("모델별"));
assert.ok(words(view.render()).includes("로컬 토큰 비중이며 한도 사용 비율과 달라요"));
view.toggle("open", "models", cx);
assert.equal(JSON.parse(saved.get("codex-open")).models, false);

view = await fresh(); view.data.windows = [window];
let completeScan;
responses.push(new Promise((resolve) => { completeScan = resolve; }));
view.refreshSplit(cx);
view.data.windows = [{ ...window, resetsAt: window.resetsAt + 86400 }];
completeScan({ code: 0, stdout: JSON.stringify([{ "gpt-6.1-sol": 100 }]) }); await settle();
assert.deepEqual(view.split, [], "results for the previous quota window must not appear after a reset");
responses.push({ code: 0, stdout: "bad JSON" }); view.refreshSplit(cx); await settle();
assert.equal(view.modelError, true);

for (const mode of ["check", "demo"]) {
  view = await fresh(); view.data.windows = [window];
  if (mode === "check") checking = true;
  else props = { demo: true };
  view.refreshSplit(cx); view.refreshCodex(cx);
  assert.equal(calls.length, 0, "demo/check must not launch any Codex helper");
}
console.log("mocked Codex view and reset safety checks passed");
