// Codex plan quotas, reset controls and locally recorded token shares.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Button } from "gpui-base";
import { randomUUID } from "crypto";
import { appHome, exec, theme, checking, props } from "herdr";

const MOD = "ai-usage";
const TEXT = {
  en: {
    unitD: "d", unitH: "h", unitM: "m", justNow: "just now", ago: (s) => `${s} ago`,
    byModel: "By model", share: (s) => `Token share ${s}`,
    loading: "Reading local token usage…", noTokens: "No local token usage in this window",
    tokenError: "Local token usage is unavailable", localOnly: "Local token share; not quota attribution",
    emptyCodex: "Install Codex and sign in with ChatGPT to see plan usage",
    primary: "Primary", secondary: "Secondary",
    resets: (n) => `Resets available: ${n}`,
    reset: "Usage limit reset", fullReset: "Full reset", expires: (s) => `Expires ${s}`,
    resetDate: (month, day, hour, minute, zone) =>
      `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month]} ${day}, ${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"} ${zone}`,
    noExpiry: "Expiration not provided", noResets: "No available resets",
    missingResets: "Some reset details are unavailable",
    useReset: "Use reset", confirmReset: "Confirm reset", cancel: "Cancel", resetting: "Using reset…",
    resetWarning: "Use this reset? One available reset will be consumed. This cannot be undone.",
    resetApplied: "Reset applied. Refreshing usage…", resetAlreadyUsed: "Reset already applied. Refreshing usage…",
    resetNotNeeded: "No eligible usage window needs a reset.", resetUnavailable: "This reset is no longer available.",
    resetUnknown: "Could not confirm the result. Refreshing usage; retry this reset to safely check again.",
    resetSaveFailed: "Could not save the reset request. Nothing was sent.",
  },
  ko: {
    unitD: "일", unitH: "시간", unitM: "분", justNow: "방금", ago: (s) => `${s} 전`,
    byModel: "모델별", share: (s) => `토큰 비중 ${s}`,
    loading: "로컬 토큰 사용량을 읽고 있어요…", noTokens: "이 기간의 로컬 토큰 사용 기록이 없어요",
    tokenError: "로컬 토큰 사용량을 확인할 수 없어요", localOnly: "로컬 토큰 비중이며 한도 사용 비율과 달라요",
    emptyCodex: "Codex를 설치하고 ChatGPT로 로그인하면 표시돼요",
    primary: "기본", secondary: "추가",
    resets: (n) => `사용 가능한 초기화: ${n}회`,
    reset: "사용량 한도 초기화", fullReset: "전체 초기화", expires: (s) => `${s}에 만료`,
    resetDate: (month, day, hour, minute, zone) =>
      `${month + 1}월 ${day}일 ${hour < 12 ? "오전" : "오후"} ${hour % 12 || 12}:${minute} ${zone}`,
    noExpiry: "만료 시각 정보 없음", noResets: "사용 가능한 초기화 없음",
    missingResets: "일부 초기화 정보가 제공되지 않았어요",
    useReset: "초기화 사용", confirmReset: "초기화 확인", cancel: "취소", resetting: "초기화 중…",
    resetWarning: "이 초기화를 사용할까요? 사용 가능한 초기화가 1회 차감되며 되돌릴 수 없습니다.",
    resetApplied: "초기화가 적용되었어요. 사용량을 갱신하고 있어요…", resetAlreadyUsed: "이미 적용된 초기화예요. 사용량을 갱신하고 있어요…",
    resetNotNeeded: "초기화가 필요한 사용량 한도가 없어요.", resetUnavailable: "더 이상 사용할 수 없는 초기화예요.",
    resetUnknown: "결과를 확인하지 못했어요. 사용량을 갱신합니다. 같은 초기화를 다시 시도하면 안전하게 확인할 수 있어요.",
    resetSaveFailed: "초기화 요청을 저장하지 못해 전송하지 않았어요.",
  },
};

/** Extracts Codex quota windows, plan and available resets, preferring the multi-bucket response. */
export function codexUsage(result) {
  const map = result?.rateLimitsByLimitId;
  const entries = map && typeof map === "object" && !Array.isArray(map) ? Object.entries(map) : [];
  if (!entries.length && result?.rateLimits) entries.push(["codex", result.rateLimits]);
  const windows = [];
  let plan = null;
  for (const [id, bucket] of entries) {
    if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) continue;
    if (typeof bucket.planType === "string" && (plan == null || id === "codex")) plan = bucket.planType;
    const name = typeof bucket.limitName === "string" && bucket.limitName.trim()
      ? bucket.limitName : id === "codex" ? "Codex" : id;
    for (const kind of ["primary", "secondary"]) {
      const window = bucket[kind];
      if (!window || !Number.isFinite(window.usedPercent)) continue;
      windows.push({
        bucket: id, name, kind, usedPercent: window.usedPercent,
        windowDurationMins: Number.isFinite(window.windowDurationMins) && window.windowDurationMins > 0 ? window.windowDurationMins : null,
        resetsAt: Number.isFinite(window.resetsAt) ? window.resetsAt : null,
      });
    }
  }
  const count = result?.rateLimitResetCredits?.availableCount;
  const resets = Number.isInteger(count) && count >= 0 ? count : null;
  const details = result?.rateLimitResetCredits?.credits;
  const resetCredits = Array.isArray(details) ? details
    .filter((c) => c?.status === "available")
    .map((c) => ({
      id: typeof c.id === "string" && c.id.trim() ? c.id : null,
      title: typeof c.title === "string" && c.title.trim() ? c.title : null,
      expiresAt: Number.isFinite(c.expiresAt) ? c.expiresAt : null,
      expiresTimeZone: typeof c.expiresTimeZone === "string" && c.expiresTimeZone.trim() ? c.expiresTimeZone : null,
    }))
    .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity)) : null;
  return windows.length || resets != null ? { plan, windows, resets, resetCredits } : null;
}

/** Formats a local expiration with translated date text and the helper's time-zone abbreviation. */
export function resetExpiry(epoch, format, timeZone) {
  if (!Number.isFinite(epoch)) return null;
  const date = new Date(epoch * 1000);
  if (!Number.isFinite(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const zone = timeZone ?? `GMT${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  return format(date.getMonth(), date.getDate(), date.getHours(), pad(date.getMinutes()), zone);
}


/** Returns each active main-plan window independently, including weekly-only plans. */
export function codexModelWindows(usage, now) {
  const windows = new Map();
  for (const w of usage?.windows ?? []) {
    const start = w.resetsAt - w.windowDurationMins * 60;
    if (w.bucket !== "codex" || !w.windowDurationMins || w.resetsAt <= now || !Number.isFinite(start) || start < 0) continue;
    const key = `${w.windowDurationMins}:${w.resetsAt}`;
    windows.set(key, { key, minutes: w.windowDurationMins, start });
  }
  return [...windows.values()].sort((a, b) => a.minutes - b.minutes);
}

/** Computes per-model shares of locally counted uncached input and output tokens. */
export function codexModelSplit(tokens) {
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) return [];
  const parts = Object.entries(tokens).filter(([, n]) => Number.isFinite(n) && n > 0)
    .map(([id, n]) => ({ id, name: id.replace(/^gpt-/, "GPT-").replace(/-([a-z])/g, (_, c) => ` ${c.toUpperCase()}`), tokens: n }))
    .sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id));
  const total = parts.reduce((n, p) => n + p.tokens, 0);
  return parts.map((p) => ({ ...p, pct: p.tokens / total * 100 }));
}

/** Assigns theme colors by model, consistently across the displayed quota windows. */
export function codexModelColors(ids, t) {
  const palette = [t.ansi4, t.ansi5, t.ansi6, t.ansi2, t.ansi3, t.ansi1];
  return Object.fromEntries([...new Set(ids)].sort().map((id, i) => [id, palette[i % palette.length] ?? t.accent]));
}

/** Owns Codex data, polling and rendering within the parent mod's lifecycle. */
export default class CodexUsage {
  constructor({ span, limit, lang }) {
    this.span = span;
    this.limit = limit;
    this.getLang = lang;
  }

  init(cx) {
    this.data = null;
    this.split = [];
    this.modelBusy = false;
    this.modelError = false;
    this.resetAttempt = null;
    this.confirmReset = null;
    this.resetBusy = false;
    this.resetStatus = null;
    this.open = { models: false, resets: false };
    this.hidden = false;
    if (props()?.demo) { this.demo(Date.now() / 1000); return; }
    try {
      this.open.resets = JSON.parse(localStorage.getItem("open") ?? "{}").resets ?? false;
      this.hidden = JSON.parse(localStorage.getItem("hidden") ?? "{}").codex ?? false;
    } catch { /* defaults for old fold state */ }
    try {
      Object.assign(this.open, JSON.parse(localStorage.getItem("codex-open") ?? "{}"));
      const hidden = localStorage.getItem("codex-hidden");
      if (hidden != null) this.hidden = hidden === "true";
    } catch { /* keep the previous fold state */ }
    try {
      const attempt = JSON.parse(localStorage.getItem("reset-attempt") ?? "null");
      if (typeof attempt?.creditId === "string" && typeof attempt?.key === "string" && attempt.key) this.resetAttempt = attempt;
    } catch { /* no pending reset */ }
    if (checking()) return;
    cx.timer.after(4000, (cx) => this.refreshCodex(cx));
    cx.timer.every(60000, (cx) => this.refreshCodex(cx));
    cx.timer.every(30000, (cx) => this.refreshSplit(cx));
  }

  demo(now) {
    const week = now + 3 * 86400 + 4 * 3600;
    this.demoNow = now;
    this.open = { models: true, resets: true, ...props().open };
    this.hidden = props().hidden?.codex ?? false;
    this.data = { at: now - 30, ...codexUsage({ rateLimitResetCredits: { availableCount: 3, credits: [
      { id: "demo-reset-1", status: "available", title: "Full reset", expiresAt: now + 2 * 86400 },
      { id: "demo-reset-2", status: "available", title: "Full reset", expiresAt: now + 13 * 86400 },
      { id: "demo-reset-3", status: "available", title: "Full reset", expiresAt: now + 27 * 86400 },
    ] }, rateLimits: {
      planType: "prolite",
      primary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: week },
      secondary: null,
    } }) };
    this.split = codexModelWindows(this.data, now).map((w) => ({
      ...w, parts: codexModelSplit({ "gpt-6.1-sol": 71, "gpt-6.2-astra": 24, "gpt-6.2-sol": 5 }),
    }));
  }

  refreshCodex(cx) {
    if (checking() || props()?.demo || this.codexBusy || this.resetBusy) return;
    this.codexBusy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("python3", ["-I", `${appHome()}/mods/${MOD}/codex-usage.py`], { timeout: 30000 }).catch(() => null);
      this.codexBusy = false;
      cx.notify();
      if (r?.code !== 0) return;
      try {
        const data = JSON.parse(r.stdout);
        const usage = codexUsage(data);
        if (usage && Number.isFinite(data.at)) { this.data = { at: data.at, ...usage }; this.refreshSplit(cx); cx.notify(); }
      } catch { /* keep the last reading and its timestamp */ }
    });
  }

  canUseReset(id) {
    if (checking() || props()?.demo || this.resetBusy || this.codexBusy || !id || !this.data?.resets) return false;
    if (this.resetAttempt?.creditId === id && ["reset", "alreadyRedeemed"].includes(this.resetAttempt.outcome)) return false;
    return Boolean(this.data.resetCredits?.some((c) => c.id === id && (c.expiresAt == null || c.expiresAt > Date.now() / 1000)));
  }

  prepareReset(id, cx) {
    if (!this.canUseReset(id)) return;
    this.confirmReset = id;
    this.resetStatus = null;
    cx.notify();
  }

  useReset(id, cx) {
    if (this.confirmReset !== id || !this.canUseReset(id)) return;
    const tx = TEXT[this.getLang()] ?? TEXT.en;
    if (this.resetAttempt?.creditId !== id || this.resetAttempt.outcome) this.resetAttempt = { creditId: id, key: randomUUID() };
    try { localStorage.setItem("reset-attempt", JSON.stringify(this.resetAttempt)); }
    catch { this.resetStatus = tx.resetSaveFailed; cx.notify(); return; }
    this.resetBusy = true;
    cx.notify();
    const key = this.resetAttempt.key;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", ["-I", `${appHome()}/mods/${MOD}/codex-usage.py`, "--use-reset", id, "--idempotency-key", key], { timeout: 30000 });
        if (r.code !== 0) throw new Error("unconfirmed reset");
        const { outcome } = JSON.parse(r.stdout);
        if (!["reset", "alreadyRedeemed", "nothingToReset", "noCredit"].includes(outcome)) throw new Error("unknown outcome");
        const status = { reset: tx.resetApplied, alreadyRedeemed: tx.resetAlreadyUsed, nothingToReset: tx.resetNotNeeded, noCredit: tx.resetUnavailable }[outcome];
        this.resetAttempt.outcome = outcome;
        try { localStorage.setItem("reset-attempt", JSON.stringify(this.resetAttempt)); } catch { /* the original retry key remains saved */ }
        this.resetStatus = status;
      } catch { this.resetStatus = tx.resetUnknown; }
      this.confirmReset = null;
      this.resetBusy = false;
      this.refreshCodex(cx);
      cx.notify();
    });
  }

  refreshSplit(cx) {
    if (checking() || props()?.demo) return;
    const windows = codexModelWindows(this.data, Date.now() / 1000);
    if (!windows.length || this.modelBusy) return;
    this.modelBusy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("python3", ["-I", `${appHome()}/mods/${MOD}/codex-model-usage.py`, ...windows.map((w) => String(w.start))], { timeout: 30000 }).catch(() => null);
      this.modelBusy = false;
      try {
        if (r?.code !== 0) throw new Error("token scan failed");
        const totals = JSON.parse(r.stdout);
        if (!Array.isArray(totals) || totals.length !== windows.length || totals.some((v) => !v || typeof v !== "object" || Array.isArray(v))) throw new Error("invalid token totals");
        const current = codexModelWindows(this.data, Date.now() / 1000).map((w) => w.key).join("|");
        if (current === windows.map((w) => w.key).join("|")) this.split = windows.map((w, i) => ({ ...w, parts: codexModelSplit(totals[i]) }));
        this.modelError = false;
      } catch { this.modelError = true; }
      cx.notify();
    });
  }

  toggle(store, name, cx) {
    if (store === "hidden") this.hidden = !this.hidden;
    else this.open[name] = !this.open[name];
    try {
      localStorage.setItem(store === "hidden" ? "codex-hidden" : "codex-open", JSON.stringify(store === "hidden" ? this.hidden : this.open));
    } catch { /* not remembered */ }
    cx.notify();
  }

  render() {
    const t = theme();
    const tx = TEXT[this.getLang()] ?? TEXT.en;
    const now = this.demoNow ?? Date.now() / 1000;
    const row = ({ label, lim }) => {
      const pct = lim?.pct ?? 0;
      const color = !lim ? t.muted : pct >= 85 ? t.blocked : pct >= 60 ? t.working : t.accent;
      return h_flex().gap(8).items_center().text_size(11).h(18)
        .child(div().w(104).flex_none().text_color(t.foreground).child(label))
        .child(div().flex_1().min_w(24).h(5).rounded(3).bg(t.raised).overflow_hidden()
          .child(div().h_full().rounded(3).bg(color).w(`${pct}%`)))
        .child(div().w(32).flex_none().text_color(color).child(lim ? `${pct}%` : "—"))
        .child(div().w(60).flex_none().text_color(t.muted).child(lim?.left != null ? this.span(lim.left, tx) : ""));
    };
    const windows = codexModelWindows(this.data, now);
    const partsByWindow = new Map(this.split.map((w) => [w.key, w.parts]));
    const colors = codexModelColors(windows.flatMap((w) => (partsByWindow.get(w.key) ?? []).map((p) => p.id)), t);
    const models = v_flex().gap(4)
      .child(h_flex().id("fold-codex-models").h(20).mt(2).gap(6).items_center().rounded(4).cursor_pointer()
        .text_size(11).text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => this.toggle("open", "models", cx))
        .child(div().w(10).child(this.open.models ? "▾" : "▸"))
        .child(div().child(tx.byModel)))
      .when(this.open.models, (el) => el
        .children(windows.map((w) => {
          const parts = partsByWindow.get(w.key) ?? [];
          return v_flex().gap(4)
            .child(h_flex().gap(8).items_center().text_size(11).h(18)
              .child(div().w(104).flex_none().text_color(t.muted).child(tx.share(this.span(w.minutes * 60, tx))))
              .child(h_flex().flex_1().min_w(24).h(5).rounded(3).bg(t.raised).overflow_hidden()
                .children(parts.map((p) => div().h_full().bg(colors[p.id]).w(`${p.pct}%`))))
              .child(div().w(100).flex_none()))
            .when(parts.length > 0, (el) => el.child(h_flex().flex_wrap().gap(10).pl(16).text_size(11).text_color(t.muted)
              .children(parts.map((p) => h_flex().gap(4).items_center()
                .child(div().w(6).h(6).rounded(3).bg(colors[p.id]))
                .child(div().text_color(t.foreground).child(p.name))
                .child(div().child(`${Math.round(p.pct)}%`))))))
            .when(!parts.length, (el) => el.child(div().pl(16).text_size(11).text_color(t.muted)
              .child(this.modelBusy ? tx.loading : this.modelError ? tx.tokenError : tx.noTokens)));
        }))
        .child(div().pl(16).text_size(10).text_color(t.dim).child(tx.localOnly)));

    const credits = this.data?.resets ? this.data.resetCredits ?? [] : [];
    const resetButton = (id, label, disabled, click) => Button.new(id).h(24).px(8).rounded(6)
      .text_size(11).bg(t.raised).text_color(t.foreground).disabled(disabled)
      .when(disabled, (el) => el.opacity(0.5)).on_click(click).child(label);
    const resetView = this.data?.resets == null ? null : v_flex().gap(4)
      .child(h_flex().id("fold-codex-resets").h(20).mt(2).gap(6).items_center().rounded(4).cursor_pointer()
        .text_size(11).text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => this.toggle("open", "resets", cx))
        .child(div().w(10).child(this.open.resets ? "▾" : "▸"))
        .child(div().child(tx.resets(this.data.resets))))
      .when(this.open.resets, (el) => el
        .children(credits.map((c, index) => {
          const expires = resetExpiry(c.expiresAt, tx.resetDate, c.expiresTimeZone);
          const title = c.title === "Full reset" ? tx.fullReset : c.title ?? tx.reset;
          const confirming = c.id && this.confirmReset === c.id;
          return v_flex().gap(2).pl(16).py(4).text_size(11)
            .when(index > 0, (el) => el.child(div().h(1).w_full().flex_none().bg(t.border).mb(6)))
            .child(h_flex().gap(8).items_center()
              .child(v_flex().flex_1().min_w(0).gap(2)
                .child(div().text_color(t.foreground).child(title))
                .child(div().text_color(t.muted).child(expires ? tx.expires(expires) : tx.noExpiry)))
              .when(!confirming, (el) => el.child(resetButton(`use-reset-${index}`, tx.useReset, !this.canUseReset(c.id), (_e, cx) => this.prepareReset(c.id, cx)).flex_none())))
            .when(confirming, (el) => el
              .child(div().text_color(t.muted).child(tx.resetWarning))
              .child(h_flex().gap(8)
                .child(resetButton(`cancel-reset-${index}`, tx.cancel, this.resetBusy, (_e, cx) => { this.confirmReset = null; cx.notify(); }))
                .child(resetButton(`confirm-reset-${index}`, this.resetBusy ? tx.resetting : tx.confirmReset, !this.canUseReset(c.id), (_e, cx) => this.useReset(c.id, cx)))));
        }))
        .when(this.data.resets === 0, (el) => el.child(div().pl(16).text_size(11).text_color(t.muted).child(tx.noResets)))
        .when(this.data.resets > credits.length, (el) => el.child(div().pl(16).text_size(11).text_color(t.muted).child(tx.missingResets))))
      .when(Boolean(this.resetStatus), (el) => el.child(div().text_size(11).text_color(t.muted).child(this.resetStatus)));

    const age = this.data?.at ? now - this.data.at : null;
    const plan = this.data?.plan === "prolite" ? "Pro Lite" : this.data?.plan ? this.data.plan[0].toUpperCase() + this.data.plan.slice(1) : null;
    const rows = (this.data?.windows ?? []).map((w) => ({
      label: `${w.name} ${w.windowDurationMins ? this.span(w.windowDurationMins * 60, tx) : tx[w.kind]}`,
      lim: this.limit(w.usedPercent, w.resetsAt, now),
    }));
    return v_flex().id("codex-panel").gap(4).flex_none()
      .child(h_flex().id("head-codex").items_center().gap(8).when(!this.hidden, (el) => el.mb(4)).cursor_pointer()
        .on_click((_e, cx) => this.toggle("hidden", null, cx))
        .child(svg(`mods/workspace-chrome/chevron-${this.hidden ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.muted))
        .child(div().text_size(14).font_weight(600).text_color(t.foreground).child("Codex"))
        .when(Boolean(plan), (el) => el.child(div().px(6).py(1).rounded(4).bg(t.raised).text_size(11).text_color(t.muted).child(plan)))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.muted).child(age == null ? "" : age < 90 ? tx.justNow : tx.ago(this.span(age, tx)))))
      .when(!this.data && !this.hidden, (el) => el.child(div().text_size(11).text_color(t.muted).child(tx.emptyCodex)))
      .when(Boolean(this.data) && !this.hidden, (el) => el.children(rows.map(row))
        .when(windows.length > 0, (el) => el.child(models))
        .when(Boolean(resetView), (el) => el.child(resetView)));
  }
}
