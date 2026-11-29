# AI Usage

A panel block showing Claude Code, Antigravity and Codex plan usage: one bar per limit with its reset countdown, Claude's per-model weekly limits, and Claude or Codex models' local token shares under "By model". All three plans refresh with the agents closed. Labels follow your macOS language setting, in English or Korean.

![AI Usage](preview.png)

Codex panel: [English](preview.codex.png) · [한국어](preview.codex.ko.png).

## What you see

Top to bottom, 12px padding, on the theme `background`, with a 1px `border` line at the bottom:

1. **Claude Code section.** A 12px chevron (down when open, right when folded), a 14px semibold title "Claude Code", a small gray pill with the plan ("Max 5x"), and on the right how long ago the data was updated ("just now", "3m ago").
   - Rows, 18px tall, 11px text, in fixed columns: label (104px) · bar (flexible, 5px tall, rounded, `raised` track) · percent (32px) · time to reset (60px, muted, e.g. "2h 5m").
   - "Claude 5h", "Claude 7d", then one row per model limit that Claude Code's `/usage` reports, e.g. "Fable 7d".
   - Bars are `accent`, `working` from 60% and `blocked` from 85%.
   - A collapsible row "▸ By model". When expanded, it shows "Token share 5h" and "Token share 7d": stacked bars split by model, and a legend with a dot, the model name and its share. Model colors: Fable `#e5484d`, Opus `#f0883e`, Sonnet `#f2c94c`, Haiku `#e6d5a8`.
2. **A 1px divider.**
3. **Antigravity section.** Title "Antigravity" and the plan pill ("Google AI Pro").
   - Rows for every Gemini bucket agy reports: "Gemini 5h", "Gemini 7d", and per-model ones such as "Gemini Argon 7d".
   - A collapsible row "▸ By model 2" holding the buckets agy runs Claude and GPT on: "Claude·GPT 5h", "Claude·GPT 7d".
4. **A 1px divider.**
5. **Codex section.** Title "Codex", plan pill, and update age, with the same folding and bar styles.
   - One row per reported quota window, such as "Codex 5h" and "Codex 7d". A weekly-only plan shows only "Codex 7d". Additional buckets use their reported names.
   - Durations come from the quota response; primary and secondary are not assumed to mean 5 hours and 7 days. Unknown durations show "Primary" or "Secondary" ("기본" or "추가").
   - A collapsible "By model" row (Korean: "모델별") shows a stacked token-share bar and model legend for each active main-plan window. Weekly-only plans show "Token share 7d" without needing a 5-hour limit. Colors come from the theme, and each model uses the same color across the displayed windows. A note explains that these are local token shares, not quota attribution. Empty windows and failed local scans have translated messages.
   - Below the quota rows, a chevron and "Resets available: 3" (Korean: "사용 가능한 초기화: 3회"). Clicking expands the available-reset list: each title followed by "Expires Dec 1, 5:43 PM EST" in local time, earliest first. Korean shows "전체 초기화" and "12월 1일 오후 5:43 EST에 만료". Missing titles use "Usage limit reset"; missing expiration times say "Expiration not provided". The fold starts closed and remembers its state; demos start open.
   - Uses `rateLimitResetCredits.availableCount`, including 0; hidden when no valid count is provided. Zero shows "No available resets" when expanded. Partial or missing detail lists say "Some reset details are unavailable". Details show only entries whose status is `available`, and refresh with quotas. Folding Codex hides its reset list too.
   - Each reset has a "Use reset" button (Korean: "초기화 사용"). It opens an inline warning with "Cancel" and "Confirm reset". Confirmation consumes only that reset; cancellation sends nothing. Pending requests disable all reset buttons. Missing IDs, expired entries, demo mode and checks disable activation too.
   - Thin dividers in the theme's `border` color separate reset entries. Each button is centered vertically beside its title and expiration text.

Empty states: "Shows up after you run Claude Code once", "Shows up after your first chat in agy", "Install Codex and sign in with ChatGPT to see plan usage".

In Korean the same screen reads "Claude 5시간", "Fable 7일", "모델별", "토큰 비중 5시간", "방금" and so on. Labels live in the `TEXT` tables in `main.js` and `codex.js`.

## How it behaves

- The block resizes itself to its content (`layout.resize` on its own layout node), so collapsing a section gives the space back to the block below.
- Clicking a section's title line (chevron, title, plan) folds the whole section down to that line; clicking again opens it.
- Fold states (each section, and each "By model") are remembered per block instance in `localStorage`.
- Language: `props().lang` (`"en"` or `"ko"`) if set; otherwise Korean when the first entry of `defaults read -g AppleLanguages` starts with `ko`, English for anything else. The last detected language is kept in `localStorage`, so the block opens in that language before the check finishes.
- A window whose reset time has passed shows 0% until new data arrives.
- Refresh: Claude's `/usage` and the token split run every 30 seconds; agy's `/usage` and Codex's account quota query run every minute. The status line files, when set up, are watched (`watchFolder`) and win whenever they are newer. Countdowns redraw every 30 seconds.
- Codex first polls four seconds after startup, with no overlapping requests. Failed or unusable responses keep the previous reading and its timestamp. Demo mode and `herdr-app check` never launch the Codex helper.
- Codex token shares refresh every 30 seconds and after quota refreshes. Each active window uses its own reported duration and reset timestamp. Results for an old window are discarded if the quota window changes while a scan is running. Codex's section, reset list and model-detail folds remember their state independently; previous Codex fold settings are migrated.
- Reset redemption runs only after explicit confirmation. A UUID from the runtime's `crypto.randomUUID` is saved in per-copy `localStorage` before sending; retries of an uncertain result keep it, including after reload. Confirmed resets stay disabled until fresh data removes them. All outcomes trigger a read-only quota refresh. Redemption never runs automatically or retries on its own.

## Built from

- `mods/ai-usage/main.js`: the view. `herdr` functions: `home`, `appHome`, `readTextFile`, `watchFolder`, `exec`, `theme`, `checking`, `layout`, `settings`, `run`. Command: `layout.resize`. It imports `CodexUsage` from `codex.js`, initializes it with the shared `span`/`limit` formatters and language callback, and renders its section.
- `mods/ai-usage/codex.js`: Codex data parsing, translations, polling, token shares, fold state, reset safeguards and rendering. Reset controls use `Button` from `gpui-base` and `randomUUID` from the runtime's `crypto` module. It uses its parent mod's context and timers, so it adds no separate mod instance.
- `mods/ai-usage/plan-usage.py`: runs `claude -p "/usage" --no-session-persistence --output-format json` (no model call, no tokens) and parses lines like `Current session: 10% used · …`, `Current week (all models): …` and `Current week (Fable): 6% used · resets Nov 29 at 7am (Asia/Seoul)`: the 5h and 7d rows as well as each model's.
- `agy -p "/usage" --log-file /dev/null`, run from the home folder (no model call): one tab-separated line per bucket, such as `Gemini Models	Five Hour Limit Remaining	99%	2026-11-25T12:04:51Z`.
- `mods/ai-usage/limits.js`: `planLimits` (Claude's overall limits) and `agyUsage` (agy's quota buckets), tested by `limits.test.mjs` with `node limits.test.mjs`. Codex's data helpers and their tests live in `codex.js` and `codex.test.mjs`.
- `mods/ai-usage/codex-usage.py`: starts `codex app-server`, sends `initialize` and `initialized`, then calls `account/rateLimits/read` over stdio. Emits `{at, rateLimits, rateLimitsByLimitId, rateLimitResetCredits}` as JSON. Uses Codex's existing sign-in and environment, including `CODEX_HOME`, without reading credentials itself or starting a conversation. The overall request deadline is 20 seconds; the spawned process is terminated, then killed after three seconds if needed. Tested with `python3 mods/ai-usage/codex-usage.test.py`.
- `mods/ai-usage/model-usage.py`: sums input + cache-creation + output tokens per Claude model per hour from `~/.claude/projects/**/*.jsonl` (sub-agents included), reading only new lines (cache in `~/.cache/ai-usage/`).
- `mods/ai-usage/codex-model-usage.py`: reads Codex `turn_context` model IDs and `token_count` usage metadata under `CODEX_HOME`'s `sessions` and `archived_sessions`. It sums uncached input plus output, skips repeated cumulative snapshots and inherited totals, and deduplicates copied history. It incrementally caches only usage metadata under `~/.cache/ai-usage/codex-model-tokens.json`; no Codex command or network request is made. Arguments are window start times, and output is a JSON array of per-model totals in the same order.
- Data files written by the optional status line scripts in `extras/` (updates the moment an open session refreshes, and agy's plan name):
  - `~/.claude/state/statusline-latest.json` (Claude Code `rate_limits`)
  - `~/.cache/agy-statusline/latest.json` (agy `quota`, `plan_tier`)
- The plan pill for Claude comes from `oauthAccount.organizationRateLimitTier` in `~/.claude.json`.
- `props().demo` renders fixed mock numbers for screenshots instead of live data, with all sections expanded; `props().open` (for example `{"claude": false}`) overrides which "By model" folds are open, `props().hidden` (for example `{"codex": true}`) folds whole sections, and `props().width` sets a fixed width. A demo copy reads no files, runs no commands, and leaves the layout untouched; it uses `props().lang`, English by default.

## Watch out

- Claude Code's status line JSON has no per-model limits; only `/usage` shows them. Don't infer Fable's limit from the token split.
- `/usage` prints reset times both as `6:59am` and, on the hour, as `7am`. Parse both.
- agy sends `quota` only after the first request of a session; keep the last quota when a status line arrives without one.
- Two reads of the same agy bucket can disagree; the agy script keeps, per bucket, the later reset window and, within one window, the higher usage.
- Claude Code writes one log entry per content block of a reply with the same message ID; count each ID once.
- agy has no `--json` for `/usage`, and without `--log-file` each run leaves a log file in `~/.gemini/antigravity-cli/log`. It must run in a folder agy trusts (home here), or it may stop to ask.
- macOS only as written (`stat -f`).
- The mod runtime has no `Intl` and no `navigator`, so the language comes from `defaults`, not from JavaScript.
- Reset dates use translated month and day-period text from `TEXT`. The helper adds `expiresTimeZone` to each reset using its expiration date, so daylight-saving changes use the right abbreviation. Without an abbreviation, dates use a GMT offset.
- Codex token shares estimate only locally recorded use; cache reads are excluded, and reasoning tokens are already included in output. A fork's inherited cumulative counters must not be counted as new usage. Copied historical records must be deduplicated, and incomplete lines wait for the next scan. A changed `CODEX_HOME`, rewritten logs or an earlier requested window rebuild the cache. Removed history cannot be recovered.
- The helper defaults to read-only usage. Only the paired `--use-reset` and `--idempotency-key` flags call `account/rateLimitResetCredit/consume`, always with an explicit credit ID. It recognizes `reset`, `alreadyRedeemed`, `nothingToReset` and `noCredit`; transport errors or unknown outcomes retain the original retry key in the view. `codex-reset.test.mjs` uses mocked hosts only, and helper tests replace Codex with fake subprocesses. Never test redemption against a real account without explicit authorization to consume a reset.
- Codex requires a ChatGPT sign-in and a plan exposing quotas. API-key-only accounts have no subscription limits. Prefer `rateLimitsByLimitId` when populated; otherwise use the older `rateLimits` response, without duplicating buckets. Missing quota percentages are unknown, not 0%.

## Done when

- `herdr-app check mods/ai-usage`, `node mods/ai-usage/limits.test.mjs`, `python3 mods/ai-usage/codex-usage.test.py`, `python3 mods/ai-usage/codex-model-usage.test.py`, `node --experimental-vm-modules mods/ai-usage/codex.test.mjs`, and `node --experimental-vm-modules mods/ai-usage/codex-reset.test.mjs` pass.
- With no Claude Code session open, the Claude rows show the same percentages as `claude -p "/usage"`, the header says "just now" within 30 seconds, and a Fable row appears when `/usage` lists one.
- Opening "By model" grows the block and closing it shrinks it, with no gap or clipping.
- With agy installed but not running, the Antigravity rows match `agy -p "/usage"` within a minute, and the Claude·GPT rows sit inside the fold.
- Codex rows match `account/rateLimits/read` within a minute with no open conversation. A weekly-only primary window is labeled "Codex 7d", and folding Codex shrinks the block without clipping. Failed refreshes do not change the last reading's timestamp.
- A weekly-only Codex plan can expand "By model" and show the local 7-day token share. Folding the model and reset details is remembered, and English/Korean screenshots show only the new Codex panel.
