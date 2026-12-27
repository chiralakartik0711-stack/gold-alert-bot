// Gold (XAU/USD) 5m alert bot: Twelve Data -> Telegram. Runs 24/7 on Railway (Bun).
// Variables to set on the service: TWELVEDATA_API_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
// v6: candles from your Exness account via MetaApi (falls back to Twelve Data); EMA50 trend label; FVG retest alerts
// v7: tighter level test, one signal per candle (with-trend wins), 30-min cooldown, level breaks need a 1.0 pt close (no flip-flops),
//     automatic levels (swings + every 10 pts), early 1m break alerts (EARLY_ALERTS=0 turns them off)
// v8: double top / double bottom alerts (2nd-top rejection and neckline break), entry/SL/TP on every level-break alert, candle OHLC written to the log only
// v8.1: the 30-min cooldown now remembers what was really sent (the old re-simulation could go silent when a setup kept repeating); one private notice when the
//       early 1m alerts hit their daily cap (raise EARLY_MAX_PER_DAY to allow more). Signal logic unchanged.
// v8.2: alert tracker. Every alert that has an entry/SL/TP is followed on later 5m candles until TP, SL or a timeout; one CSV row per result
//       (Railway log lines "TRACK ..." + file alert_log.csv) and a private daily scorecard with the CSV attached. Alerts themselves are unchanged.
//       Optional: TRACK_ALERTS=0 (off), TRACK_FILE (put it on a Railway volume, e.g. /data/alert_log.csv), TRACK_MAX_CANDLES=36 (3 h),
//       TRACK_COST_PTS=0.3, TRACK_NOTIFY=1 (a private message for every result), TRACK_SUMMARY_UTC_HOUR=20 (00:00 Dubai)
// v8.3: the 5-min "no signal" status message is laid out on separate lines (Close / Candle / no signal / nearest levels / ↓ / ↑)
// v8.4: BUY / SELL setup alerts rewritten as a clean plain-English card (header, why, trade plan, trend note). Signals, levels, SL/TP and tracking unchanged.
// v8.5: every BUY / SELL alert shows a plan score /10 (trend, reward:risk, reasons, own level, tight stop); the score is logged (CSV column "score") and the scorecard groups results by score.
// v8.6: the numbers in BUY / SELL alerts are bold (Telegram HTML mode; falls back to plain text if Telegram rejects it).
// v8.7: candle-close alerts for 1-hour, 4-hour and daily candles with Open / High / Low / Close (daily also shows the new day's opening price). HTF_ALERTS=0 turns them off, HTF_FRAMES="1h,4h,1d".
// v8.8: level-break alerts (5m ⬆/⬇ and early ⚡ 1m) use the same clean card as BUY / SELL: what happened, trade idea, score, trend note, bold numbers. Score is logged for them too.
// v8.9: daily scorecard now opens with total BUY / SELL trades (results, open, avg score, net R) and a by-confidence-score breakdown; sent to TELEGRAM_SUMMARY_CHAT_ID (private chat) when set, else TELEGRAM_CHAT_ID.
// v9.8: private "Place trade" button (trade.ts): every accepted alert is also offered in a separate Telegram bot with one tap to send the order, with stop and target, to a MetaApi DEMO account (0.5% risk). Off until TRADE_* variables are set; refuses non-demo accounts.
// v9.9: profit protection for button trades (trade.ts): at +1R close 50% and move SL to breakeven, then trail SL behind each new 5-minute swing. Telegram note on every move. TRAIL_ON=0 turns it off.
// v9.14: SWING PLANS (swing.ts): four long-hold plans A-D watched on the 5m candles, messages only to the private Place-trade chat. SWING_PLANS=0 turns it off.
// v9.13: LIVE GOLD PRICE (live.ts): one pinned message in the alerts chat, edited every 30 s with the Exness price. LIVE_PRICE=0 turns it off.
// v9.12.1: HOLIDAY CALENDAR in the market-hours guard: no candles, status or alerts while gold is shut for a holiday (Christmas, New Year, Good Friday, US early closes).
//        Add or correct a closure without code: MARKET_HOLIDAYS="2027-03-25T21:00Z/2027-03-28T22:05Z=Good Friday, ..." (UTC). MARKET_HOLIDAYS_BUILTIN=0 ignores the built-in list.
// v9.12: FIB + LIQUIDITY TARGETS, watch only (nothing sent or traded differently). For every alert, from the last swing the SMC layer already finds:
//        fib_depth = how deep the entry sits in that swing (0 = at the extreme in the trade's favour, 0.62-0.79 = "OTE" zone), fib_leg = swing with/against the side;
//        two alternative take-profits are followed with the SAME entry and stop: ext = 1.272 Fibonacci extension, liq = nearest liquidity pool beyond entry
//        (equal highs/lows, previous day / Asia high-low, or the swing extreme). CSV gets 9 END columns; the daily scorecard compares them with the real TP. FIB_WATCH=0 = off.
// v9.11: DAY BIAS, watch only (nothing is blocked). Bias = price vs today's 02:00 Dubai open (22:00 UTC): BUY above open + band, SELL below open - band, else NEUTRAL;
//        band = max(DAY_BIAS_MIN_PTS 5, DAY_BIAS_ATR_K 0.5 x 1h ATR). Every sent alert gets a "🧭 Day bias" line (with / against / neutral); CSV gets 3 new END columns
//        day_bias, bias_rel, day_dist; the daily scorecard shows results with / against / neutral. DAY_BIAS=0 turns it off. (11-17 Dec: against-open alerts -14.5R, with +9.0R)
// v9.10: MetaApi guard (maguard.ts): after a 429 rate-limit block, trade calls pause 10 min (one Telegram note) instead of retrying into it; 404s logged with account/region/path; demo gold symbol cached on /data.
// v9.7.1: Telegram sends are retried twice after a dropped connection (alerts were being lost on ECONNRESET).
// v9.7 (from the 8-11 Dec logs): LIVE = setup stop never tighter than STOP_FLOOR_K x ATR (default 0.6; tighter stops won 31%). OPT-IN (default OFF): take profit capped at
//       TP_CAP_R x risk (a candle-by-candle replay of 8-11 Dec gave -0.04R/trade for a 1.5R cap, 90% CI -0.09..+0.02, so no proof; set TP_CAP_R=1.5 to try); the high / low of the last two completed UTC days added to your manual
//       levels, also OPT-IN (default OFF: the replay showed no gain and ~9 extra break notes a day; DYN_LEVELS=1 turns it on). STOP_FLOOR_K=0 turns the floor off. SHADOW ONLY (CSV description column gets a {ext= mv4h= atr= stp= rr0= fl cb} tag,
//       nothing is blocked or sent differently): an opposite alert blocked while the open trade is >= REV_DD_R (0.75) R in drawdown is logged as [opposite-dd];
//       "cb" = CB_N (4) stop-outs within CB_WIN (24) candles would have muted alerts for CB_MUTE (4) candles.
// v9.6 (from the 8-10 Dec log): 1m alerts off (EARLY_ALERTS=0, slippage ate their edge); 5m level breaks are notes "wait for the retest"
//       (BREAK_TRADES=1 restores trades; notes are still followed in the blocked log as [note]); setup stops get an ATR buffer
//       (max(SL_BUFFER, ATR_SL_K x 5m ATR14), ATR_SL_K=0.5); score re-weighted (trend 2/1, best reward:risk 1.5-2.2, +1 with the news bias);
//       news bias from the ForexFactory calendar (high-impact USD): heads-up 15 min before, notes only in the first 15 min after the release,
//       then the 15-min reaction sets a BUY/SELL bias for NEWS_HOLD_MIN (120) min: against-bias setups become notes ([news]); the bias is
//       cancelled if price closes back past the pre-news price. NEWS_BIAS=0 turns it off.
// v9.5: BUY / SELL stands out in every trade alert (not in candle-close messages): bold, full-width letters (Telegram has no font sizes; wide letters
//       look bigger) and a doubled colour icon. SIDE_WIDE=0 = plain bold BUY / SELL. Alert logic unchanged.
// v9.4: every 1-hour candle-close message also lists the current levels (nearest 3 above / below with distance, ★ = your own levels, plus your full list).
//       HTF_LEVELS=0 turns that off. 4-hour and daily messages are unchanged.
// v9.3: (1) every TP / SL / timeout result is posted to the group (RESULT_ALERTS=0 = off; TRACK_NOTIFY=1 still works as the old private-only mode);
//       (2) "+1R reached" info alert: move the stop to breakeven, optionally book 50% (BE_ALERT=0 = off, BE_R=1 = trigger in R), then a
//           "back at breakeven" note if price returns to the entry; only for plans with a target at least BE_R + 0.3 R away;
//       (3) the tracker scores BOTH ways of managing each trade: hold to TP (r_net) vs 50% at +BE_R then SL at breakeven (r_be, be_state: none/be_stop/ran);
//           two new CSV columns at the END (old files are migrated with a backup); the scorecard compares the two. Alerts themselves are unchanged.
//       Candle-order rule: breakeven only counts from the candle AFTER the one that reached +BE_R; if that later candle touches the entry the rest exits at 0 (conservative).
// v9.2: trade gate (GATE_ON=0 turns it off = exactly v9.1). Applies to every alert that carries a trade plan:
//       (1) a 5m break that confirms an open ⚡ early 1m alert on the same level + side is sent as a short "CONFIRMED, same trade" note, not a new trade;
//       (2) same side already open: the alert is sent with an "add-on, skip it if you don't want more risk" note (GATE_SAME_SIDE=1 blocks it instead);
//       (3) no opposite-side alert while a trade is open, unless it is a reversal type (GATE_REVERSAL_TYPES, default sweep_choch,qml_retest,double);
//       (4) a level is locked for GATE_LOCK_CANDLES=6 five-minute candles after a trade on it hits its stop (reversal types exempt).
//       Blocked alerts are not sent but are still followed to TP/SL in alert_log_blocked.csv, so the scorecard shows whether the gate helps.
// v9.1: market-hours guard (no candles, status or alerts while gold is closed over the weekend; status line only for the newest candle).
// v9.0: SMC / ICT / QML layer, additive only. Existing alerts, their logic and their text are unchanged.
//       (a) 7 FLAGS on every alert, appended to the END of alert_log.csv (in_killzone, swept_liq, at_ob, in_fvg, zone, choch_recent, qml);
//           an existing v8.2 CSV is migrated automatically (old rows keep blanks, backup alert_log.csv.v82.bak)
//       (b) 3 NEW ALERT TYPES, tracked and scored like the others: A SWEEP_CHOCH, B QML_RETEST, C SILVER_BULLET
//       (c) one tag line appended to each alert, e.g. "SWEEP+CHoCH | NY KZ | discount | OB"; the scorecard breaks results down by new type and by flag
//       Env (all optional): SMC_ON=1 (master, 0 = exactly v8.2), SMC_FLAGS_ON=1, SMC_TYPES_ON=A,B,C, SMC_DETECTORS=struct,fvg,ob,liq,pd,qml,kz,
//       SMC_SWING_N=3, SMC_FVG_MIN_ATR=0.3, SMC_EQ_TOL_ATR=0.1, SMC_KZ_LONDON=07:00-10:00, SMC_KZ_NY=12:00-15:00, SMC_ASIA=00:00-07:00,
//       SMC_SB_WINDOWS=08:00-09:00,13:00-14:00, SMC_COOLDOWN_MIN=30, SMC_MIN_RR=1.5, SMC_SL_BUF_ATR=0.1, SMC_QML_ZONE_ATR=0.15, SMC_QML_MAX_AGE=120,
//       SMC_RECENT_N=12, SMC_CHOCH_WINDOW=12, SMC_RETEST_WINDOW=24, SMC_SB_SWEEP_LOOK=12, SMC_FILL_CANDLES=6, SMC_PD_MID=0.05, SMC_KEEP=10,
//       SMC_ATR_PERIOD=14, SMC_HIST=600 (candles fetched once at start), SMC_MAX_RISK (default = MAX_RISK)
//       All times/windows are UTC (candles are UTC: Twelve Data timezone=UTC, MetaApi `time`). Any SMC error is logged and skipped, never stops the bot.
// Optional (Exness feed): METAAPI_TOKEN, METAAPI_ACCOUNT_ID, METAAPI_REGION (default london), METAAPI_SYMBOL (default tries XAUUSDm then XAUUSD)
// Optional: LEVELS="3647,3654.5,3660.3,3670,3676,3684,3704.5"  STATUS_EVERY=1 (0 = alerts only, 12 = hourly)

import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { privateSend, tradeInit, tradeOffer } from "./trade";
import { swingFeed } from "./swing";
import { archiveStart } from "./archive";
import { liveStart } from "./live";

const SYMBOL = "XAU/USD";
const INTERVAL = "5min";
const CANDLE_MIN = 5;
const DEFAULT_LEVELS = [3647.0, 3654.5, 3660.3, 3670.0, 3676.0, 3684.0, 3704.5];
const ZONE_TOL = 1.5; // a pattern's wick must come within this many pts of a level (was 3.5)
const SL_BUFFER = 1.5;
const MAX_RISK = 12.0;
const MIN_RR = 1.5;
const LOOKBACK = 12;
const MIN_RANGE = 2.5;
const SWEEP_MIN = 0.5;
const CLOSE_BACK_MIN = 1.0;
const WICK_MIN = 0.35;
const RETEST_LOOKBACK = 12; // a level break counts for a retest within this many candles
const RETEST_TOL = 1.5; // retest candle must come within this many pts of the broken level
const RETEST_DEPTH = 3.0; // ...and may pierce through it by at most this much
const RETEST_CLOSE_MIN = 0.5; // ...and must close at least this far back on the breakout side
const EMA_PERIOD = 50; // trend label on setups: with / against the 5m EMA (informational, does not block)
const FVG_LOOKBACK = 24; // a fair value gap stays valid this many candles (2 h)
const FVG_MIN = 2.0; // smallest gap (pts) worth trading
const FVG_DEPTH = 1.0; // retest candle may pierce the far edge of the gap by at most this much
const POLL_DELAY = 60; // seconds after candle close before fetching (feed needs time to finalize the candle)
const LOCAL_UTC_OFFSET = 4; // Dubai, for times shown in alerts
const BREAK_MIN = 1.0; // a close must be this far beyond a level to count as a break (stops flip-flop alerts)
const BREAK_LOOK = 24; // candles looked back to find which side of a level price was last decisively on
const COOLDOWN_N = 6; // same side + same level setup is not repeated within this many candles (30 min)
const SAME_LEVEL = 2.0; // setups closer than this count as the same level for the cooldown
const SWING_N = 8; // auto levels: swing high/low = extreme of 8 candles each side (40 min)
const AUTO_RANGE = 30; // auto levels only within this many pts of price
const AUTO_MERGE = 3.0; // skip an auto level this close to another level
const ROUND_STEP = 10; // auto levels also at every multiple of 10
const DT_N = 4; // double top/bottom: a swing = extreme of 4 candles each side
const DT_LOOK = 96; // candles searched for the first top (8 h)
const DT_MIN_GAP = 8; // the two tops are at least this many candles apart (40 min)
const DT_TOL = 2.0; // the two tops may differ by at most this many pts
const DT_DEPTH = 6.0; // pullback between the tops at least this deep
const DT_BREAK_WINDOW = 30; // a neckline break counts within this many candles of the second top
const DT_SL_FRAC = 0.5; // neckline-break stop sits this fraction of the pattern height above the neckline
const ATR_SL_K = Math.max(0, Number(Bun.env.ATR_SL_K ?? "0.5") || 0); // v9.6: setup stop buffer = max(SL_BUFFER, ATR_SL_K x 5m ATR14)
const BREAK_TRADES = Bun.env.BREAK_TRADES === "1"; // v9.6: 0 (default) = a 5m level break is a note (wait for the retest), followed silently as [note]
// v9.7 (live): stop never tighter than STOP_FLOOR_K x ATR (tight stops won 31%); target capped at TP_CAP_R x risk (far targets won 33%, <=1.2R won 63%); daily key levels
const STOP_FLOOR_K = Math.max(0, Number(Bun.env.STOP_FLOOR_K ?? "0.6") || 0); // 0 = off
const TP_CAP_R = Math.max(0, Number(Bun.env.TP_CAP_R ?? "0") || 0); // 0 = off (default: the 8-11 Dec replay showed no gain from a 1.5R cap, so it is opt-in)
const DYN_LEVELS = Bun.env.DYN_LEVELS === "1"; // 1 = previous two UTC days' high / low are added to your manual levels (default OFF: no gain in the 8-11 Dec replay)
// v9.7 (shadow only: tagged in the logs, nothing is blocked or sent differently)
const REV_DD_R = Number(Bun.env.REV_DD_R ?? "0.75") || 0.75; // an opposite open trade this deep in drawdown (R) marks the blocked alert [opposite-dd]
const CB_N = Math.max(2, Number(Bun.env.CB_N ?? "4") || 4); // circuit breaker: CB_N stop-outs within CB_WIN candles...
const CB_WIN = Math.max(2, Number(Bun.env.CB_WIN ?? "24") || 24);
const CB_MUTE = Math.max(1, Number(Bun.env.CB_MUTE ?? "4") || 4); // ...would mute alerts for CB_MUTE candles (tag "cb")
let curAtr = 0; // 5m ATR14 of the candle being evaluated (set in rawSetups)
const slBuf = () => Math.max(SL_BUFFER, ATR_SL_K * curAtr);
const BRK_SL = 2.0; // level-break plan: stop this many pts beyond the broken level
const DT_REJECT_ON = Bun.env.DT_REJECT_ALERTS === "1"; // backtest: "2nd top rejected" lost ~0.2R/trade, so off by default
const EARLY_ON = Bun.env.EARLY_ALERTS !== "0"; // 1-minute break alerts on your manual levels (MetaApi only)
const EARLY_NEAR = Number(Bun.env.EARLY_NEAR ?? "6"); // only poll 1m candles while price is within this many pts of a manual level
const EARLY_MAX_PER_DAY = Number(Bun.env.EARLY_MAX_PER_DAY ?? "600"); // cap on 1m requests per UTC day (cost guard)
const EARLY_COOLDOWN_MIN = 15; // same early alert (level + direction) not repeated within this
const TRACK_ON = Bun.env.TRACK_ALERTS !== "0"; // alert tracker (v8.2)
const TRACK_MAX = Number(Bun.env.TRACK_MAX_CANDLES ?? "36"); // an alert still open after this many 5m candles is closed at the market ("TIMEOUT")
const TRACK_COST = Number(Bun.env.TRACK_COST_PTS ?? "0.3"); // pts subtracted from each result (spread / slippage guess)
const TRACK_NOTIFY = Bun.env.TRACK_NOTIFY === "1"; // 1 = a private message for every result (default: daily scorecard only)
const TRACK_SUM_HOUR = Number(Bun.env.TRACK_SUMMARY_UTC_HOUR ?? "20"); // daily scorecard after this UTC hour (20 = 00:00 Dubai)
const TRACK_FILE = Bun.env.TRACK_FILE ?? (existsSync("/data") ? "/data/alert_log.csv" : "alert_log.csv");
const TRACK_STATE_FILE = TRACK_FILE + ".state.json";

const API_KEY = Bun.env.TWELVEDATA_API_KEY ?? "";
const TG_TOKEN = Bun.env.TELEGRAM_BOT_TOKEN ?? "";
const TG_CHAT = Bun.env.TELEGRAM_CHAT_ID ?? "";
const TG_SUMMARY = Bun.env.TELEGRAM_SUMMARY_CHAT_ID || Bun.env.TELEGRAM_CHAT_ID || ""; // daily scorecard + CSV go here (set it to your private chat id)
const TG_GROUP = Bun.env.TELEGRAM_GROUP_ID ?? ""; // optional: a group that also gets trade alerts (not the 5-min status lines)
const STATUS_EVERY = Number(Bun.env.STATUS_EVERY ?? "1");
const MA_TOKEN = Bun.env.METAAPI_TOKEN ?? "";
const MA_ACCOUNT = Bun.env.METAAPI_ACCOUNT_ID ?? "";
const MA_REGION = Bun.env.METAAPI_REGION ?? "london";
const MA_SYMBOLS = (Bun.env.METAAPI_SYMBOL ?? "XAUUSDm,XAUUSD").split(",").map((x) => x.trim()).filter(Boolean);

type Candle = { t: number; o: number; h: number; l: number; c: number };

const f1 = (x: number) => x.toFixed(1);
const B = (x: string | number) => `<b>${x}</b>`; // bold (Telegram HTML mode)
const stripTags = (s: string) => s.replace(/<\/?b>/g, "");
// v9.5: BUY / SELL highlight. Telegram cannot change font size, so the word is bold AND written in full-width letters (they render wider).
const SIDE_WIDE = Bun.env.SIDE_WIDE !== "0";
const sideWord = (side: "BUY" | "SELL") => B(SIDE_WIDE ? (side === "BUY" ? "ＢＵＹ" : "ＳＥＬＬ") : side);
const sideBig = (side: "BUY" | "SELL") => `${side === "BUY" ? "🟢" : "🔴"} ${sideWord(side)}`; // for "Trade idea: ..."
const sideHead = (side: "BUY" | "SELL") => { const i = side === "BUY" ? "🟢" : "🔴"; return `${i}${i} ${sideWord(side)} ${i}${i}`; }; // alert headline
// escape everything for Telegram HTML except our own <b> tags
const toHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/&lt;(\/?)b&gt;/g, "<$1b>");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function scrub(e: unknown): string {
  let s = String((e as any)?.message ?? e);
  for (const secret of [API_KEY, TG_TOKEN, MA_TOKEN]) if (secret) s = s.split(secret).join("***");
  return s;
}

function loadLevels(): number[] {
  const raw = Bun.env.LEVELS;
  if (raw) {
    const v = raw.split(/[,\s]+/).filter(Boolean).map(Number);
    if (v.length && v.every(Number.isFinite)) return v.sort((a, b) => a - b);
  }
  return [...DEFAULT_LEVELS];
}

// v9.7: your manual levels go stale when price leaves their range. Add the high / low of the previous two completed UTC days
// (only days with >= 100 candles, so a weekend gap or a half-day is ignored). Skipped when within AUTO_MERGE of an existing level.
function dynLevels(cs: Candle[], base: number[]): number[] {
  if (!DYN_LEVELS || !cs.length) return [];
  const DAY = 86_400_000;
  const today = Math.floor(cs[cs.length - 1].t / DAY) * DAY;
  const byDay = new Map<number, { h: number; l: number; n: number }>();
  for (const x of cs) {
    const d = Math.floor(x.t / DAY) * DAY;
    if (d >= today) continue;
    const r = byDay.get(d) ?? { h: -Infinity, l: Infinity, n: 0 };
    r.h = Math.max(r.h, x.h);
    r.l = Math.min(r.l, x.l);
    r.n++;
    byDay.set(d, r);
  }
  const days = [...byDay.entries()].filter(([, r]) => r.n >= 100).sort((a, b) => b[0] - a[0]).slice(0, 2);
  const out: number[] = [];
  for (const [, r] of days) {
    for (const L0 of [r.h, r.l]) {
      const L = Math.round(L0 * 10) / 10;
      if ([...base, ...out].some((x) => Math.abs(x - L) < AUTO_MERGE)) continue;
      out.push(L);
    }
  }
  return out;
}
let dynCache: { key: string; v: number[] } = { key: "", v: [] };
function activeManual(): number[] {
  const base = loadLevels();
  const last = smcStore.length ? smcStore[smcStore.length - 1].t : 0;
  const key = `${base.join(",")}|${Math.floor(last / 86_400_000)}|${smcStore.length ? 1 : 0}`;
  if (dynCache.key !== key) dynCache = { key, v: dynLevels(smcStore, base) };
  return [...base, ...dynCache.v].sort((a, b) => a - b);
}

function local(t: number): string {
  return new Date(t + LOCAL_UTC_OFFSET * 3600_000).toISOString().slice(11, 16);
}

// v9.1 market-hours guard: gold trades Sunday 17:00 -> Friday 17:00 New York time (22:00 UTC in winter, 21:00 UTC in summer; Intl handles the DST switch).
// While it is shut, Twelve Data still returns flat, fake-looking candles, so every candle that OPENED while the market was closed is dropped at the feed.
// MARKET_HOURS_GUARD=0 turns it off. MARKET_CLOSE_NY_HOUR / MARKET_OPEN_NY_HOUR (default 17 / 17) move the Friday close / Sunday open if Exness differs.
const MKT_GUARD = (Bun.env.MARKET_HOURS_GUARD ?? "1") !== "0";
const MKT_CLOSE_H = Number(Bun.env.MARKET_CLOSE_NY_HOUR ?? "17");
const MKT_OPEN_H = Number(Bun.env.MARKET_OPEN_NY_HOUR ?? "17");
const nyFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", hourCycle: "h23" });
// v9.12.1 holiday closures, UTC, [close, reopen). Christmas 2026 and New Year 2027 are Exness's published XAU hours; the rest of 2027 follows the
// CME gold calendar, so check Exness's "Holiday trading hours" page nearer the date. Extend this list each December.
type Closure = { from: number; to: number; name: string };
const HOLIDAYS_BUILTIN = [
  "2026-12-24T18:45Z/2026-12-27T23:05Z=Christmas",
  "2026-12-31T22:00Z/2027-01-03T23:05Z=New Year",
  "2027-01-18T19:30Z/2027-01-18T23:00Z=Martin Luther King Day",
  "2027-02-15T19:30Z/2027-02-15T23:00Z=Presidents Day",
  "2027-03-25T21:00Z/2027-03-28T22:05Z=Good Friday",
  "2027-05-31T18:30Z/2027-05-31T22:00Z=Memorial Day",
  "2027-06-18T17:00Z/2027-06-20T22:05Z=Juneteenth",
  "2027-07-05T18:30Z/2027-07-05T22:00Z=Independence Day",
  "2027-09-06T18:30Z/2027-09-06T22:00Z=Labor Day",
  "2027-11-25T19:30Z/2027-11-25T23:00Z=Thanksgiving",
  "2027-11-26T19:45Z/2027-11-28T23:05Z=Thanksgiving Friday",
  "2027-12-23T22:00Z/2027-12-26T23:05Z=Christmas",
].join(",");
function parseClosures(raw: string): Closure[] {
  const out: Closure[] = [];
  for (const part of raw.split(",").map((x) => x.trim()).filter(Boolean)) {
    const [span, name = "holiday"] = part.split("=");
    const [a, b] = span.split("/").map((x) => (/Z$/.test(x.trim()) ? Date.parse(x.trim()) : NaN)); // UTC only: a time without Z is rejected
    if (a < b) out.push({ from: a, to: b, name: name.trim() });
    else console.log(`MARKET_HOLIDAYS: ignored bad entry "${part}"`);
  }
  return out;
}
const CLOSURES = parseClosures([Bun.env.MARKET_HOLIDAYS_BUILTIN === "0" ? "" : HOLIDAYS_BUILTIN, Bun.env.MARKET_HOLIDAYS ?? ""].join(","));
const holidayAt = (t: number): Closure | undefined => CLOSURES.find((h) => t >= h.from && t < h.to);
function marketClosedAt(t: number): boolean {
  if (!MKT_GUARD) return false;
  if (holidayAt(t)) return true;
  const p = nyFmt.formatToParts(new Date(t));
  const wd = p.find((x) => x.type === "weekday")?.value;
  const h = Number(p.find((x) => x.type === "hour")?.value);
  return wd === "Sat" || (wd === "Fri" && h >= MKT_CLOSE_H) || (wd === "Sun" && h < MKT_OPEN_H);
}
const openOnly = (rows: Candle[]): Candle[] => (MKT_GUARD ? rows.filter((x) => !marketClosedAt(x.t)) : rows);
// How many 5m slots back from now must be requested to get n candles that were OPEN (a weekend is 576 closed slots).
function slotsFor(n: number, now = Date.now()): number {
  if (!MKT_GUARD) return n;
  const step = CANDLE_MIN * 60_000;
  let t = Math.floor(now / step) * step - step;
  let open = 0;
  let slots = 0;
  while (open < n && slots < 4000) {
    if (!marketClosedAt(t)) open++;
    t -= step;
    slots++;
  }
  return slots + 2;
}

async function fetchTwelve(n: number, interval = INTERVAL): Promise<Candle[]> {
  const url =
    `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(SYMBOL)}` +
    `&interval=${interval}&outputsize=${Math.min(n, 5000)}&timezone=UTC&apikey=${API_KEY}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  const j: any = await r.json();
  if (j.status === "error" || !j.values) throw new Error(j.message ?? "bad response from Twelve Data");
  return openOnly([...j.values].reverse().map((v: any) => ({
    t: Date.parse(v.datetime.replace(" ", "T") + "Z"),
    o: +v.open, h: +v.high, l: +v.low, c: +v.close,
  })));
}

let maSymbol = ""; // gold symbol that worked on the Exness account
let maRetryAt = 0; // after a MetaApi failure, use Twelve Data until this time
let source = "";

async function fetchMetaApi(n: number, tf = "5m"): Promise<Candle[]> {
  const base = `https://mt-market-data-client-api-v1.${MA_REGION}.agiliumtrade.ai/users/current/accounts/${MA_ACCOUNT}/historical-market-data/symbols`;
  let err = "no symbol worked";
  for (const sym of maSymbol ? [maSymbol] : MA_SYMBOLS) {
    const r = await fetch(`${base}/${encodeURIComponent(sym)}/timeframes/${tf}/candles?limit=${Math.min(n, 1000)}`, {
      headers: { "auth-token": MA_TOKEN, Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      err = `${sym}: HTTP ${r.status} ${(await r.text()).slice(0, 120)}`;
      continue;
    }
    const arr: any[] = await r.json();
    const rows: Candle[] = arr
      .map((v) => ({ t: Date.parse(v.time), o: +v.open, h: +v.high, l: +v.low, c: +v.close }))
      .filter((x) => Number.isFinite(x.t) && Number.isFinite(x.c))
      .sort((a, b) => a.t - b.t);
    if (!rows.length) {
      err = `${sym}: no candles`;
      continue;
    }
    maSymbol = sym;
    return openOnly(rows);
  }
  throw new Error(err);
}

function setSource(name: string) {
  if (name === source) return;
  const first = source === "";
  source = name;
  if (!first) void notify(`Data source is now: ${name}`, false);
}

async function fetchClosed(n = 120): Promise<Candle[]> {
  let rows: Candle[] | null = null;
  const want = slotsFor(n); // over the weekend more slots are requested so n real (open-market) candles still come back
  if (MA_TOKEN && MA_ACCOUNT && Date.now() >= maRetryAt) {
    try {
      rows = await fetchMetaApi(want);
      setSource("Exness (MetaApi)");
    } catch (e) {
      maRetryAt = Date.now() + 600_000;
      console.log("MetaApi failed, using Twelve Data for 10 min:", scrub(e));
    }
  }
  if (!rows) {
    rows = await fetchTwelve(want);
    setSource("Twelve Data");
  }
  const now = Date.now();
  return rows.filter((x) => x.t + CANDLE_MIN * 60_000 <= now).slice(-n);
}

function patterns(c: Candle, p: Candle, prior: Candle[]): [string[], string[]] {
  const body = Math.abs(c.c - c.o);
  const rng = c.h - c.l;
  if (rng < MIN_RANGE) return [[], []];
  const upper = c.h - Math.max(c.o, c.c);
  const lower = Math.min(c.o, c.c) - c.l;
  const bull: string[] = [];
  const bear: string[] = [];
  if (lower >= 2 * body && lower >= 0.5 * rng && upper <= 0.25 * rng) bull.push("Hammer");
  if (upper >= 2 * body && upper >= 0.5 * rng && lower <= 0.25 * rng) bear.push("Shooting star");
  if (c.c > c.o && p.c < p.o && c.c >= p.o && c.o <= p.c) bull.push("Bullish engulfing");
  if (c.c < c.o && p.c > p.o && c.c <= p.o && c.o >= p.c) bear.push("Bearish engulfing");
  if (prior.length) {
    const lo = Math.min(...prior.map((x) => x.l));
    const hi = Math.max(...prior.map((x) => x.h));
    if (lo - c.l >= SWEEP_MIN && c.c - lo >= CLOSE_BACK_MIN && lower >= WICK_MIN * rng)
      bull.push(`Sweep & reclaim of ${f1(lo)}`);
    if (c.h - hi >= SWEEP_MIN && hi - c.c >= CLOSE_BACK_MIN && upper >= WICK_MIN * rng)
      bear.push(`Sweep & rejection of ${f1(hi)}`);
  }
  return [bull, bear];
}

// plan score /10 (a checklist, not a win probability). v9.6 re-weight from the 8-10 Dec log (with-trend and far targets won less):
// trend 2 (against / unknown 1) + reward:risk 3 (1.5-2.2 best, beyond 2.2 = 2) + reasons 2 + your own level 1 + tight stop 1 + with the news bias 1
function planScore(trend: "with" | "against" | "na", rr: number, risk: number, reasons: number, ownLevel: boolean, news = 0): number {
  const rrPts = rr >= MIN_RR && rr <= 2.2 ? 3 : rr > 2.2 ? 2 : rr >= 1.2 ? 2 : rr >= 1 ? 1 : 0;
  return Math.min(10, (trend === "with" ? 2 : 1) + rrPts + (reasons >= 2 ? 2 : 1) + (ownLevel ? 1 : 0) + (risk <= 6 ? 1 : 0) + news);
}
const gradeOf = (s: number) => (s >= 8 ? "Strong" : s >= 6 ? "Good" : s >= 4 ? "Average" : "Weak");

// the ✅ / ⚠ lines under a trade plan
function planNotes(side: "BUY" | "SELL", trend: number | null, withTrend: boolean, rr: number): string[] {
  const notes: string[] = [];
  if (trend !== null) notes.push(withTrend ? `✅ With the trend (${side === "BUY" ? "above" : "below"} EMA${EMA_PERIOD} ${B(f1(trend))})` : `⚠ Against the trend (${side === "BUY" ? "below" : "above"} EMA${EMA_PERIOD} ${B(f1(trend))}), higher risk`);
  if (rr < MIN_RR) notes.push("⚠ Low reward for the risk, consider skipping");
  return notes;
}

function setupText(side: "BUY" | "SELL", pats: string[], level: number, c: Candle, levels: number[], trend: number | null = null, tag = "", plan?: { sl: number; tp: number }, out?: Plan): string | null {
  const entry = c.c;
  let sl = plan ? plan.sl : side === "BUY" ? c.l - slBuf() : c.h + slBuf();
  let risk = side === "BUY" ? entry - sl : sl - entry;
  if (risk <= 0) return null;
  let floored = false;
  if (STOP_FLOOR_K > 0 && curAtr > 0 && risk < STOP_FLOOR_K * curAtr) { // v9.7: a stop inside normal 5m noise gets knocked out
    risk = STOP_FLOOR_K * curAtr;
    sl = side === "BUY" ? entry - risk : entry + risk;
    floored = true;
  }
  if (risk > MAX_RISK) return null;
  let tp: number;
  if (plan) {
    tp = plan.tp;
    if ((tp - entry) * (side === "BUY" ? 1 : -1) <= 0) return null;
  } else if (side === "BUY") {
    const ahead = levels.filter((L) => L >= entry + risk).sort((a, b) => a - b);
    tp = ahead.length ? ahead[0] : entry + 2 * risk;
  } else {
    const ahead = levels.filter((L) => L <= entry - risk).sort((a, b) => b - a);
    tp = ahead.length ? ahead[0] : entry - 2 * risk;
  }
  let rr = Math.abs(tp - entry) / risk;
  const rr0 = rr;
  if (TP_CAP_R > 0 && rr > TP_CAP_R) { // v9.7: take profit no further than TP_CAP_R x risk
    tp = side === "BUY" ? entry + TP_CAP_R * risk : entry - TP_CAP_R * risk;
    rr = TP_CAP_R;
  }
  const withTrend = trend !== null && (side === "BUY" ? c.c >= trend : c.c <= trend);
  const newsPt = newsBonus(side, c.t);
  const score = planScore(trend === null ? "na" : withTrend ? "with" : "against", rr, risk, pats.length, tag === "", newsPt);
  const grade = gradeOf(score);
  if (out) Object.assign(out, { entry, sl, tp, risk, rr, trend: trend === null ? "na" : withTrend ? "with" : "against", score, rr0, floored });
  // the reasons, in plain English (one bullet each); the raw pattern names stay in the tracker log
  const why = pats.map((p) => `• ${plainReason(p, side)}`);
  const candleBased = pats.some((p) => /^(Hammer|Shooting star|Bullish engulfing|Bearish engulfing|Sweep)/.test(p));
  const ownLevel = pats.some((p) => /^(Break & retest|FVG retest|Double )/.test(p)); // these already name their own level
  if (candleBased && !ownLevel) why.push(`• At price level ${B(f1(level))}${tag ? " (auto-detected)" : ""}`);
  const notes = planNotes(side, trend, withTrend, rr);
  if (newsPt) notes.push(`📰 With the news bias (${side})`);
  return (
    `${sideHead(side)} — GOLD (${SYMBOL})\n` +
    `⏰ 5-min candle ${B(`${local(c.t)}–${local(c.t + CANDLE_MIN * 60_000)}`)} (Dubai)\n\n` +
    `📌 Why\n${why.join("\n")}\n\n` +
    `📊 Trade plan\n` +
    `Entry: around ${B(f1(entry))}\n` +
    `Stop Loss: ${B(f1(sl))} (risk ${B(f1(risk))} points)\n` +
    `Take Profit: ${B(f1(tp))} (reward ${B(f1(Math.abs(tp - entry)))} points)\n` +
    `Reward : Risk = ${B(`${f1(rr)} : 1`)}\n` +
    `⭐ Score: ${B(`${score}/10`)} (${grade})` +
    (notes.length ? `\n\n${notes.join("\n")}` : "")
  );
}

// Plain-English wording for each pattern name the detectors produce (side = BUY / SELL of the alert)
function plainReason(p: string, side: "BUY" | "SELL"): string {
  let m: RegExpMatchArray | null;
  if (p === "Hammer") return "Hammer candle: buyers pushed price back up from the low";
  if (p === "Shooting star") return "Shooting star candle: sellers pushed price back down from the high";
  if (p === "Bullish engulfing") return "Bullish engulfing candle: buyers took control from sellers";
  if (p === "Bearish engulfing") return "Bearish engulfing candle: sellers took control from buyers";
  if ((m = p.match(/^Sweep & reclaim of ([\d.]+)$/))) return `Price dipped below ${B(m[1])}, then closed back above it`;
  if ((m = p.match(/^Sweep & rejection of ([\d.]+)$/))) return `Price spiked above ${B(m[1])}, then closed back below it`;
  if ((m = p.match(/^Break & retest of ([\d.]+)$/)))
    return side === "BUY" ? `Price broke above ${B(m[1])}, came back to test it and held` : `Price broke below ${B(m[1])}, came back to test it and was rejected`;
  if ((m = p.match(/^FVG retest ([\d.]+)-([\d.]+)$/)))
    return `Price returned to a gap zone (${B(m[1])} to ${B(m[2])}) and ${side === "BUY" ? "held" : "was rejected"}`;
  if ((m = p.match(/^Double (top|bottom) ([\d.]+)\/([\d.]+), neckline ([\d.]+): (.+)$/))) {
    const what =
      m[5] === "neckline broken"
        ? m[1] === "top" ? `price fell below the dip between the two tops (${B(m[4])})` : `price rose above the peak between the two bottoms (${B(m[4])})`
        : m[1] === "top" ? "price came back to the same high and was rejected" : "price came back to the same low and bounced";
    return `Double ${m[1]} (${B(m[2])} / ${B(m[3])}): ${what}`;
  }
  return p;
}

// Which side of level L a candle closed on: +1 / -1 only if it closed at least BREAK_MIN beyond it, 0 if too close to call
function sideOf(x: Candle, L: number): number {
  return x.c >= L + BREAK_MIN ? 1 : x.c <= L - BREAK_MIN ? -1 : 0;
}

// +1 / -1 if candle k is the first close decisively above / below L since price was last decisively on the other side
function breakAt(candles: Candle[], k: number, L: number, look = BREAK_LOOK): number {
  const side = sideOf(candles[k], L);
  if (!side) return 0;
  for (let j = k - 1; j >= Math.max(0, k - look); j--) {
    const sj = sideOf(candles[j], L);
    if (sj) return sj === side ? 0 : side;
  }
  return 0;
}

// Entry / SL / TP idea for a level break: stop just beyond the broken level, target the next level (else 2R)
function breakPlanData(dir: number, L: number, entry: number, levels: number[], trend: number | null): Plan | null {
  const sell = dir < 0;
  const sl = sell ? L + BRK_SL : L - BRK_SL;
  const risk = sell ? sl - entry : entry - sl;
  if (risk <= 0 || risk > MAX_RISK) return null;
  const ahead = sell
    ? levels.filter((x) => x <= entry - risk).sort((x, y) => y - x)
    : levels.filter((x) => x >= entry + risk).sort((x, y) => x - y);
  const tp = ahead.length ? ahead[0] : sell ? entry - 2 * risk : entry + 2 * risk;
  const rr = Math.abs(tp - entry) / risk;
  const tr = trend === null ? "na" : (sell ? entry <= trend : entry >= trend) ? "with" : "against";
  return { entry, sl, tp, risk, rr, trend: tr, score: planScore(tr, rr, risk, 1, true) };
}

// Alert for a level break. kind "5m" = confirmed 5-minute close, "1m" = early heads-up from a 1-minute close.
// The plan (entry / SL / TP / score) is also returned for the tracker; null when the stop would be too far away.
function breakCard(kind: "5m" | "1m", dir: number, L: number, c: Candle, levels: number[], trend: number | null): { text: string; plan: Plan | null } {
  const side = dir > 0 ? "BUY" : "SELL";
  const word = dir > 0 ? "above" : "below";
  const mins = kind === "5m" ? CANDLE_MIN : 1;
  const plan = breakPlanData(dir, L, c.c, levels, trend);
  const lines = [
    kind === "5m" ? `${dir > 0 ? "⬆" : "⬇"} BREAK ${word.toUpperCase()} ${B(f1(L))} — GOLD (${SYMBOL})` : `⚡ EARLY BREAK ${word.toUpperCase()} ${B(f1(L))} — GOLD (${SYMBOL})`,
    `⏰ ${mins}-min candle ${B(`${local(c.t)}–${local(c.t + mins * 60_000)}`)} (Dubai)`,
    "",
    "📌 What happened",
    `Price closed ${word} ${B(f1(L))} on the ${mins}-min chart (close ${B(f1(c.c))})`,
  ];
  if (kind === "1m") lines.push("The 5-min candle close will confirm it.");
  if (plan && kind === "5m" && !BREAK_TRADES) {
    lines.push("", `👀 ${B("No trade yet")}: wait for a retest of ${B(f1(L))}. If it holds, a ${side} setup alert will follow.`);
  } else if (plan) {
    lines.push(
      "",
      `📊 Trade idea: ${sideBig(side)}`,
      `Entry: around ${B(f1(plan.entry))}`,
      `Stop Loss: ${B(f1(plan.sl))} (risk ${B(f1(plan.risk))} points)`,
      `Take Profit: ${B(f1(plan.tp))} (reward ${B(f1(Math.abs(plan.tp - plan.entry)))} points)`,
      `Reward : Risk = ${B(`${f1(plan.rr)} : 1`)}`,
      `⭐ Score: ${B(`${plan.score}/10`)} (${gradeOf(plan.score!)})`,
    );
    const notes = planNotes(side, trend, plan.trend === "with", plan.rr);
    if (notes.length) lines.push("", ...notes);
  }
  return { text: lines.join("\n"), plan };
}

function breakAlerts(candles: Candle[], levels: number[], all: number[] = levels, trend: number | null = null): { text: string; dir: number; L: number; plan: Plan | null }[] {
  const k = candles.length - 1;
  const c = candles[k];
  const out: { text: string; dir: number; L: number; plan: Plan | null }[] = [];
  for (const L of levels) {
    const b = breakAt(candles, k, L);
    if (b) {
      const card = breakCard("5m", b > 0 ? 1 : -1, L, c, all, trend);
      out.push({ text: card.text, dir: b > 0 ? 1 : -1, L, plan: card.plan });
    }
  }
  return out;
}

// Early heads-up from 1-minute candles: the latest closed 1m candle broke a manual level
function earlyBreaks(c1: Candle[], levels: number[]): { L: number; dir: number; c: Candle }[] {
  const k = c1.length - 1;
  if (k < 1) return [];
  const out: { L: number; dir: number; c: Candle }[] = [];
  for (const L of levels) {
    const b = breakAt(c1, k, L, 60);
    if (b) out.push({ L, dir: b, c: c1[k] });
  }
  return out;
}

// First retest of a level that was broken by a 5m close: price returns to the level and holds.
function findRetest(candles: Candle[], levels: number[]): { side: "BUY" | "SELL"; level: number } | null {
  const n = candles.length;
  const c = candles[n - 1];
  for (const L of levels) {
    for (let k = n - 2; k >= Math.max(1, n - 1 - RETEST_LOOKBACK); k--) {
      const bk = breakAt(candles, k, L);
      const up = bk > 0;
      const down = bk < 0;
      if (!up && !down) continue;
      const between = candles.slice(k + 1, n - 1);
      if (up) {
        const held = between.every((x) => x.c > L);
        const untouched = between.every((x) => x.l > L + RETEST_TOL);
        const touch = c.l <= L + RETEST_TOL && c.l >= L - RETEST_DEPTH;
        if (held && untouched && touch && c.c >= L + RETEST_CLOSE_MIN && c.c > c.o) return { side: "BUY", level: L };
      } else {
        const held = between.every((x) => x.c < L);
        const untouched = between.every((x) => x.h < L - RETEST_TOL);
        const touch = c.h >= L - RETEST_TOL && c.h <= L + RETEST_DEPTH;
        if (held && untouched && touch && c.c <= L - RETEST_CLOSE_MIN && c.c < c.o) return { side: "SELL", level: L };
      }
      break; // only the most recent break of this level counts
    }
  }
  return null;
}

function ema(candles: Candle[], period: number): number | null {
  if (candles.length < period) return null;
  let e = candles.slice(0, period).reduce((s, x) => s + x.c, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < candles.length; i++) e = candles[i].c * k + e * (1 - k);
  return e;
}

// First return into an unfilled 3-candle fair value gap (imbalance): price dips into the gap and holds.
function findFvg(candles: Candle[]): { side: "BUY" | "SELL"; lo: number; hi: number } | null {
  const n = candles.length;
  const c = candles[n - 1];
  for (let i = n - 2; i >= Math.max(2, n - 1 - FVG_LOOKBACK); i--) {
    const a = candles[i - 2], b = candles[i - 1], d = candles[i];
    const between = candles.slice(i + 1, n - 1);
    if (d.l - a.h >= FVG_MIN && b.c > b.o) {
      const lo = a.h, hi = d.l;
      const held = between.every((x) => x.c > lo);
      const untouched = between.every((x) => x.l > hi);
      const touch = c.l <= hi && c.l >= lo - FVG_DEPTH;
      if (held && untouched && touch && c.c > hi && c.c > c.o) return { side: "BUY", lo, hi };
    } else if (a.l - d.h >= FVG_MIN && b.c < b.o) {
      const hi = a.l, lo = d.h;
      const held = between.every((x) => x.c < hi);
      const untouched = between.every((x) => x.h < lo);
      const touch = c.h >= lo && c.h <= hi + FVG_DEPTH;
      if (held && untouched && touch && c.c < lo && c.c < c.o) return { side: "SELL", lo, hi };
    }
  }
  return null;
}

type Dbl = { side: "BUY" | "SELL"; p1: number; p2: number; neck: number; kind: string; sl: number; tp: number };

// Double top (SELL) / double bottom (BUY).
// "2nd top rejected": the last candle comes back to a swing extreme that already turned price once and closes away from it.
// "neckline broken": the last close is the first decisive close through the pullback extreme between the two tops.
function findDouble(candles: Candle[], side: "BUY" | "SELL"): Dbl | null {
  const n = candles.length;
  if (n < 2 * DT_N + DT_MIN_GAP + 2) return null;
  const hi = side === "SELL";
  const ex = (x: Candle) => (hi ? x.h : x.l);
  const beyond = (a: number, b: number) => (hi ? a > b : a < b); // a lies past b in the pattern's direction
  const c = candles[n - 1];
  const sw: number[] = []; // confirmed swing extremes
  for (let i = Math.max(DT_N, n - 1 - DT_LOOK); i < n - 1 - DT_N; i++) {
    const win = candles.slice(i - DT_N, i + DT_N + 1);
    const e = hi ? Math.max(...win.map((x) => x.h)) : Math.min(...win.map((x) => x.l));
    if (ex(candles[i]) === e) sw.push(i);
  }
  const neckOf = (from: number, to: number) => {
    const seg = candles.slice(from, to + 1);
    return hi ? Math.min(...seg.map((x) => x.l)) : Math.max(...seg.map((x) => x.h));
  };
  // neckline broken: two confirmed tops, then the first decisive close through the neckline
  for (let b = sw.length - 1; b >= 1; b--) {
    const i2 = sw[b];
    if (n - 1 - i2 > DT_BREAK_WINDOW) break;
    for (let a = b - 1; a >= 0; a--) {
      const i1 = sw[a];
      if (i2 - i1 < DT_MIN_GAP) continue;
      const p1 = ex(candles[i1]), p2 = ex(candles[i2]);
      if (Math.abs(p1 - p2) > DT_TOL) continue;
      const top = hi ? Math.max(p1, p2) : Math.min(p1, p2);
      if (candles.slice(i1 + 1, i2).some((x) => beyond(ex(x), top))) continue;
      const neck = neckOf(i1, i2);
      const height = Math.abs(top - neck);
      if (height < DT_DEPTH) continue;
      if (candles.slice(i2 + 1).some((x) => beyond(ex(x), top + (hi ? DT_TOL : -DT_TOL)))) continue;
      if (breakAt(candles, n - 1, neck) !== (hi ? -1 : 1)) continue;
      const sl = hi ? Math.max(c.h, neck + DT_SL_FRAC * height) + SL_BUFFER : Math.min(c.l, neck - DT_SL_FRAC * height) - SL_BUFFER;
      const tp = hi ? neck - height : neck + height;
      return { side, p1, p2, neck, kind: "neckline broken", sl, tp };
    }
  }
  // 2nd top rejected: the last candle is the second top
  if (!DT_REJECT_ON) return null;
  for (let s = sw.length - 1; s >= 0; s--) {
    const i1 = sw[s];
    if (n - 1 - i1 < DT_MIN_GAP) continue;
    const p1 = ex(candles[i1]), p2 = ex(c);
    if (Math.abs(p1 - p2) > DT_TOL) continue;
    const top = hi ? Math.max(p1, p2) : Math.min(p1, p2);
    const between = candles.slice(i1 + 1, n - 1);
    if (between.some((x) => beyond(ex(x), top))) continue;
    const neck = neckOf(i1 + 1, n - 2);
    if (Math.abs(top - neck) < DT_DEPTH) continue;
    const rng = c.h - c.l;
    const reject = rng >= MIN_RANGE && (hi ? c.c < c.o && c.c - c.l <= 0.5 * rng : c.c > c.o && c.h - c.c <= 0.5 * rng);
    if (!reject) continue;
    return { side, p1, p2, neck, kind: "2nd top rejected", sl: hi ? top + SL_BUFFER : top - SL_BUFFER, tp: neck };
  }
  return null;
}

type Setup = { side: "BUY" | "SELL"; level: number; text: string; plan?: Plan; desc?: string };

// Setups and level breaks seen on the last candle, before the cooldown is applied
type RawSetups = { setups: Setup[]; breaks: string[]; breakItems: TrackItem[]; breakPairs: { text: string; item: TrackItem | null }[] };
function rawSetups(candles: Candle[], levels: number[], manual: number[]): RawSetups {
  const c = candles[candles.length - 1];
  const p = candles[candles.length - 2];
  const prior = candles.slice(Math.max(0, candles.length - 1 - LOOKBACK), candles.length - 1);
  const [bull, bear] = patterns(c, p, prior);
  const retest = findRetest(candles, levels);
  const fvg = findFvg(candles);
  const trend = ema(candles, EMA_PERIOD);
  const atrS = smcAtrSeries(candles.slice(-30), 14);
  curAtr = Number.isFinite(atrS[atrS.length - 1]) ? atrS[atrS.length - 1] : 0;
  const bx = breakAlerts(candles, manual, levels, trend);
  const breaks = bx.map((b) => b.text);
  const breakPairs = bx.map((b) => ({
    text: b.text,
    item: b.plan ? ({ type: "break5m", side: b.dir > 0 ? "BUY" : "SELL", desc: `5m close ${b.dir > 0 ? "above" : "below"} ${f1(b.L)}`, level: b.L, plan: b.plan, t: c.t } as TrackItem) : null,
  }));
  const breakItems: TrackItem[] = breakPairs.flatMap((x) => (x.item ? [x.item] : []));
  const dTop = findDouble(candles, "SELL");
  const dBot = findDouble(candles, "BUY");
  const brokeUp = bx.some((b) => b.dir > 0);
  const brokeDown = bx.some((b) => b.dir < 0);
  const setups: Setup[] = [];
  const sides: ["BUY" | "SELL", string[], number][] = [["BUY", bull, c.l], ["SELL", bear, c.h]];
  for (const [side, basePats, price] of sides) {
    let pats = [...basePats];
    let level: number | undefined;
    if (pats.length) {
      const near = levels
        .filter((L) => Math.abs(price - L) <= ZONE_TOL)
        .sort((x, y) => Math.abs(price - x) - Math.abs(price - y));
      if (near.length) level = near[0];
      else pats = [];
    }
    if (retest && retest.side === side) {
      pats.push(`Break & retest of ${f1(retest.level)}`);
      level = retest.level;
    }
    let isFvgLevel = false;
    if (fvg && fvg.side === side) {
      pats.push(`FVG retest ${f1(fvg.lo)}-${f1(fvg.hi)}`);
      level = side === "BUY" ? fvg.hi : fvg.lo;
      isFvgLevel = true;
    }
    const dbl = side === "BUY" ? dBot : dTop;
    let plan: { sl: number; tp: number } | undefined;
    if (dbl) {
      pats.push(`Double ${side === "BUY" ? "bottom" : "top"} ${f1(dbl.p1)}/${f1(dbl.p2)}, neckline ${f1(dbl.neck)}: ${dbl.kind}`);
      level = dbl.kind === "neckline broken" ? dbl.neck : side === "BUY" ? Math.min(dbl.p1, dbl.p2) : Math.max(dbl.p1, dbl.p2);
      isFvgLevel = true; // a pattern level, not one of the list
      plan = { sl: dbl.sl, tp: dbl.tp };
    }
    if (!pats.length || level === undefined) continue;
    if ((side === "SELL" && brokeUp) || (side === "BUY" && brokeDown)) continue; // don't fight a level break
    const lv = level;
    const tag = isFvgLevel || manual.some((m) => Math.abs(m - lv) < 0.05) ? "" : " (auto)";
    const info = {} as Plan;
    const t = setupText(side, pats, level, c, levels, trend, tag, plan, info);
    if (t) setups.push({ side, level, text: t, plan: info, desc: pats.join(" + ") });
  }
  // BUY and SELL on the same candle contradict each other: keep the one that agrees with the EMA trend
  if (setups.length === 2 && trend !== null) {
    const keep = c.c >= trend ? "BUY" : "SELL";
    const kept = setups.find((x) => x.side === keep)!;
    kept.text += `\n\nℹ A ${keep === "BUY" ? "SELL" : "BUY"} signal on this candle was skipped (against the trend)`;
    return { setups: [kept], breaks, breakItems, breakPairs };
  }
  return { setups, breaks, breakItems, breakPairs };
}

// A setup alert that was really sent: candle time, side, level. The cooldown remembers these.
type SentSetup = { t: number; side: "BUY" | "SELL"; level: number };
const COOLDOWN_MS = COOLDOWN_N * CANDLE_MIN * 60_000;
const sentState: SentSetup[] = [];

function onCooldown(sent: SentSetup[], t: number, s: Setup): boolean {
  return sent.some((x) => t - x.t <= COOLDOWN_MS && x.side === s.side && Math.abs(x.level - s.level) <= SAME_LEVEL);
}

// What the cooldown would have sent over the last candles. Used once at start-up to seed the memory.
function replaySent(candles: Candle[], levels: number[], manual: number[]): SentSetup[] {
  const sent: SentSetup[] = [];
  for (let k = Math.max(2, candles.length - 1 - 2 * COOLDOWN_N); k < candles.length; k++) {
    const sub = candles.slice(0, k + 1);
    const t = sub[k].t;
    for (const s of rawSetups(sub, levels, manual).setups) {
      if (!onCooldown(sent, t, s)) sent.push({ t, side: s.side, level: s.level });
    }
  }
  return sent;
}

// levels = every level used for patterns / targets; manual = your own levels (the only ones that get "5m CLOSE" alerts)
// state = the cooldown memory (pass sentState). Without it the old stateless re-simulation is used.
// track = optional collector: gets the structured plan of every alert returned (for the alert tracker)
// blocked = v9.2 trade gate collector: when given (live path), alerts the gate stops are moved there instead of being returned / tracked
function evaluate(candles: Candle[], levels: number[], manual: number[] = levels, state?: SentSetup[], track?: TrackItem[], blocked?: TrackItem[]): string[] {
  const n = candles.length;
  if (n < 3) return [];
  if (state) {
    const t = candles[n - 1].t;
    const raw = rawSetups(candles, levels, manual);
    const kept = raw.setups.filter((s) => !onCooldown(state, t, s));
    for (const s of kept) state.push({ t, side: s.side, level: s.level });
    while (state.length && t - state[0].t > 4 * COOLDOWN_MS) state.shift(); // forget old entries
    if (!track || !blocked) {
      if (track) addTrackItems(track, kept, BREAK_TRADES ? raw.breakItems : [], t);
      return [...kept.map((x) => x.text), ...raw.breaks];
    }
    // v9.2 trade gate: setups first, then level breaks (same order as before)
    const out: string[] = [];
    for (const s of kept) {
      if (!s.plan) {
        out.push(s.text);
        continue;
      }
      const it: TrackItem = { type: "setup", side: s.side, desc: s.desc ?? "", level: s.level, plan: s.plan, t };
      const g = gateCheck(it, track);
      if (g.verdict === "block") {
        gateBlock(it, g, blocked);
        continue;
      }
      const nv = newsGate(it); // v9.6: first 15 min after big news / against the news bias = note only
      if (nv) {
        newsShadow(it, blocked);
        out.push(`${nv}\n\n${s.text}`);
        continue;
      }
      out.push(withNote(s.text, g, it));
      track.push(it);
    }
    for (const b of raw.breakPairs) {
      if (!b.item) {
        out.push(b.text); // no trade idea (stop too far): information only, never gated
        continue;
      }
      if (!BREAK_TRADES) {
        // v9.6: a 5m break is a note (wait for the retest); its plan is still followed silently so it keeps being scored
        b.item.shadow = true;
        b.item.desc = `[note] ${b.item.desc}`;
        blocked.push(b.item);
        out.push(b.text);
        continue;
      }
      const g = gateCheck(b.item, track);
      if (g.verdict === "confirm") {
        console.log(`GATE MERGE ${b.item.type} ${b.item.side} ${f1(b.item.level)} confirms ${g.early.id} (no new trade)`);
        out.push(confirmText(b.item, g.early));
        continue;
      }
      if (g.verdict === "block") {
        gateBlock(b.item, g, blocked);
        continue;
      }
      const nb = newsGate(b.item);
      if (nb) {
        newsShadow(b.item, blocked);
        out.push(`${nb}\n\n${b.text}`);
        continue;
      }
      out.push(withNote(b.text, g, b.item));
      track.push(b.item);
    }
    return out;
  }
  // replay the recent candles so the same side + level isn't repeated within COOLDOWN_N candles
  const sent: { k: number; s: Setup }[] = [];
  let cur: RawSetups = { setups: [], breaks: [], breakItems: [], breakPairs: [] };
  for (let k = Math.max(2, n - 1 - 2 * COOLDOWN_N); k < n; k++) {
    const raw = rawSetups(candles.slice(0, k + 1), levels, manual);
    const kept = raw.setups.filter(
      (s) => !sent.some((x) => k - x.k <= COOLDOWN_N && x.s.side === s.side && Math.abs(x.s.level - s.level) <= SAME_LEVEL),
    );
    for (const s of kept) sent.push({ k, s });
    cur = { setups: kept, breaks: raw.breaks, breakItems: raw.breakItems, breakPairs: raw.breakPairs };
  }
  if (track) addTrackItems(track, cur.setups, BREAK_TRADES ? cur.breakItems : [], candles[n - 1].t);
  return [...cur.setups.map((x) => x.text), ...cur.breaks];
}

// Extra levels: swing highs/lows of the last candles plus every multiple of ROUND_STEP, near price, away from your manual levels
function autoLevels(candles: Candle[], manual: number[]): number[] {
  const n = candles.length;
  if (!n) return [];
  const last = candles[n - 1].c;
  const out: number[] = [];
  const add = (L: number) => {
    if (Math.abs(L - last) > AUTO_RANGE) return;
    if ([...manual, ...out].some((x) => Math.abs(x - L) < AUTO_MERGE)) return;
    out.push(Math.round(L * 10) / 10);
  };
  for (let i = SWING_N; i < n - SWING_N; i++) {
    const win = candles.slice(i - SWING_N, i + SWING_N + 1);
    if (candles[i].h >= Math.max(...win.map((x) => x.h))) add(candles[i].h);
    if (candles[i].l <= Math.min(...win.map((x) => x.l))) add(candles[i].l);
  }
  for (let L = Math.ceil((last - AUTO_RANGE) / ROUND_STEP) * ROUND_STEP; L <= last + AUTO_RANGE; L += ROUND_STEP) add(L);
  return out;
}

// Telegram can't colour text, so a coloured dot shows the candle colour: green = closed up, red = closed down
function candleIcon(c: Candle): string {
  return c.c > c.o ? "🟢" : c.c < c.o ? "🔴" : "⚪";
}

function statusText(c: Candle, levels: number[]): string {
  const below = levels.filter((L) => L <= c.c).sort((a, b) => a - b);
  const above = levels.filter((L) => L > c.c).sort((a, b) => a - b);
  const lines = [`${candleIcon(c)} Close ${c.c.toFixed(2)},`, `Candle ${local(c.t)}`, "no signal"];
  const lv: string[] = [];
  if (below.length) lv.push(`↓ ${f1(below[below.length - 1])} (-${f1(c.c - below[below.length - 1])})`);
  if (above.length) lv.push(`↑ ${f1(above[0])} (+${f1(above[0] - c.c)})`);
  if (lv.length) lines.push("nearest levels", ...lv);
  return lines.join("\n");
}

// ------------------------ candle-close alerts (v8.7) ---------------------------
// When a 1-hour, 4-hour or daily candle closes (broker time = UTC on Exness) a message with Open / High / Low / Close is sent.
// The daily message also shows the price the new day opened at. Needs no signal; HTF_ALERTS=0 turns it off, HTF_FRAMES="1h,4h,1d" picks the frames.
type Htf = { tf: string; td: string; ms: number; name: string; icon: string };
const HTF_ON = Bun.env.HTF_ALERTS !== "0";
const HTF_ALL: Htf[] = [
  { tf: "1h", td: "1h", ms: 3600_000, name: "1-HOUR", icon: "🕐" },
  { tf: "4h", td: "4h", ms: 4 * 3600_000, name: "4-HOUR", icon: "🕓" },
  { tf: "1d", td: "1day", ms: 86400_000, name: "DAILY", icon: "📅" },
];
const HTF_PICK = (Bun.env.HTF_FRAMES ?? "1h,4h,1d").split(",").map((x) => x.trim().toLowerCase());
const HTF_USE = HTF_ALL.filter((f) => HTF_PICK.includes(f.tf));

async function fetchHtf(f: Htf, n = 4): Promise<{ rows: Candle[]; src: string }> {
  if (MA_TOKEN && MA_ACCOUNT && Date.now() >= maRetryAt) {
    try {
      return { rows: await fetchMetaApi(n, f.tf), src: "Exness" };
    } catch (e) {
      console.log(`HTF ${f.tf} MetaApi failed:`, scrub(e));
    }
  }
  return { rows: await fetchTwelve(n, f.td), src: "Twelve Data" };
}

const HTF_LEVELS = Bun.env.HTF_LEVELS !== "0"; // v9.4: current levels in every 1-hour candle-close message

// nearest 3 levels above and below the price (distance in points), ★ = one of your own levels, then your full list
function levelLines(price: number, all: number[], mine: number[]): string[] {
  const uniq = [...new Set(all.map((x) => Math.round(x * 100) / 100))];
  const isMine = (L: number) => mine.some((m) => Math.abs(m - L) < 0.05);
  const fmt = (L: number) => `${f1(L)}${isMine(L) ? "★" : ""} (${L > price ? "+" : "-"}${f1(Math.abs(L - price))})`;
  const up = uniq.filter((L) => L > price).sort((a, b) => a - b).slice(0, 3);
  const dn = uniq.filter((L) => L <= price).sort((a, b) => b - a).slice(0, 3);
  if (!up.length && !dn.length) return [];
  return [
    "",
    `📍 ${B("Levels near price")}`,
    ...(up.length ? [`↑ ${up.map(fmt).join(" · ")}`] : []),
    ...(dn.length ? [`↓ ${dn.map(fmt).join(" · ")}`] : []),
    ...(mine.length ? [`★ your levels: ${[...mine].sort((a, b) => a - b).map(f1).join(" · ")}`] : []),
  ];
}

function htfText(f: Htf, c: Candle, nextOpen: number | null, src: string, lvl: string[] = []): string {
  const f2 = (x: number) => x.toFixed(2);
  const chg = c.c - c.o;
  const day = (t: number) => new Date(t + LOCAL_UTC_OFFSET * 3600_000).toUTCString().slice(5, 11);
  const when = f.tf === "1d" ? `${day(c.t)} ${local(c.t)} – ${day(c.t + f.ms)} ${local(c.t + f.ms)}` : `${local(c.t)}–${local(c.t + f.ms)}`;
  const dir = chg > 0 ? `🟢 Closed up by ${B(f2(chg))} points` : chg < 0 ? `🔴 Closed down by ${B(f2(-chg))} points` : "⚪ Closed flat";
  return [
    `${f.icon} ${f.name} candle closed — GOLD (${SYMBOL})`,
    `⏰ ${B(when)} (Dubai)`,
    "",
    dir,
    "",
    `Open: ${B(f2(c.o))}`,
    `High: ${B(f2(c.h))}`,
    `Low: ${B(f2(c.l))}`,
    `Close: ${B(f2(c.c))}`,
    `Range: ${B(f2(c.h - c.l))} points`,
    ...lvl,
    ...(f.tf === "1d" && nextOpen !== null ? ["", `🌅 New day opened at ${B(f2(nextOpen))} (${local(c.t + f.ms)} Dubai)`] : []),
    ...(src === "Exness" ? [] : ["", `Source: ${src} (may differ slightly from Exness)`]),
  ].join("\n");
}

// closeT = the moment a 5m candle just closed. Returns the message for every frame that closes at that moment (or null).
async function htfAlert(closeT: number, now = Date.now(), onlyTf?: string): Promise<string | null> {
  if (!HTF_ON || now - closeT > 15 * 60_000) return null; // skip old boundaries (e.g. after an outage)
  const parts: string[] = [];
  for (const f of HTF_USE) {
    if (onlyTf && f.tf !== onlyTf) continue;
    if (closeT % f.ms !== 0) continue;
    try {
      let c: Candle | undefined;
      let nx: Candle | undefined;
      let src = "";
      for (let a = 0; a < 2 && !c; a++) {
        if (a) await sleep(20_000); // the feed may need a moment to finalise the candle
        const r = await fetchHtf(f);
        src = r.src;
        c = r.rows.find((x) => x.t === closeT - f.ms);
        nx = r.rows.find((x) => x.t === closeT);
      }
      if (!c) {
        console.log(`HTF ${f.tf}: candle ${new Date(closeT - f.ms).toISOString()} not in the feed, skipped`);
        continue;
      }
      let lvl: string[] = [];
      if (HTF_LEVELS && f.tf === "1h") {
        try {
          const mine = activeManual();
          lvl = levelLines(c.c, allLevels.length ? allLevels : mine, mine); // allLevels = manual + auto from the last 5m poll
        } catch (e) {
          console.log("HTF levels failed:", scrub(e));
        }
      }
      parts.push(htfText(f, c, nx ? nx.o : null, src, lvl));
    } catch (e) {
      console.log(`HTF ${f.tf} failed:`, scrub(e));
    }
  }
  return parts.length ? parts.join("\n\n──────────\n\n") : null;
}

// html=true: the text may contain <b>..</b> (bold), everything else is escaped. If Telegram rejects it, the plain text is sent instead, so no alert is lost.
async function sendTo(chat: string, text: string, html = false) {
  try {
    // v9.7.1: a dropped connection (ECONNRESET / timeout, seen ~8 times in 3 days) used to lose the message; retry twice before giving up
    const send = async (body: Record<string, string>): Promise<Response> => {
      for (let k = 0; ; k++) {
        try {
          return await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams(body).toString(),
            signal: AbortSignal.timeout(15000),
          });
        } catch (e) {
          if (k >= 2) throw e;
          console.log(`Telegram send retry ${k + 1} (chat ${chat}):`, scrub(e));
          await sleep(1500 * (k + 1));
        }
      }
    };
    let r = await send(html ? { chat_id: chat, text: toHtml(text), parse_mode: "HTML" } : { chat_id: chat, text });
    if (!r.ok && html) {
      console.log(`Telegram rejected the bold text (chat ${chat}), sending plain:`, r.status, scrub(await r.text()));
      r = await send({ chat_id: chat, text: stripTags(text) });
    }
    if (!r.ok) console.log(`Telegram error (chat ${chat}):`, r.status, scrub(await r.text()));
  } catch (e) {
    console.log(`Telegram error (chat ${chat}):`, scrub(e));
  }
}

// toGroup=false keeps a message private (status lines, warnings)
async function notify(text: string, toGroup = true) {
  const html = text.includes("<b>");
  console.log(`\n[${new Date().toISOString()}]\n${stripTags(text)}\n`);
  if (!TG_TOKEN) return;
  if (TG_CHAT) await sendTo(TG_CHAT, text, html);
  if (toGroup && TG_GROUP) await sendTo(TG_GROUP, text, html);
}

async function sleepToNextClose() {
  const now = Date.now() / 1000;
  const step = CANDLE_MIN * 60;
  const target = (Math.floor(now / step) + 1) * step + POLL_DELAY;
  await sleep(Math.max(1, target - now) * 1000);
}

// ------------------------------ alert tracker (v8.2) ---------------------------
// Follows every alert that has an entry/SL/TP on later 5m candles until TP, SL or TRACK_MAX candles (then it is closed at the market).
// Results are in R (1R = the planned stop distance); "net" subtracts TRACK_COST pts. Same candle touching both SL and TP counts as a loss.
// Fills are idealised (no real spread/slippage). This never changes, delays or blocks an alert.
type Plan = { entry: number; sl: number; tp: number; risk: number; rr: number; trend: "with" | "against" | "na"; score?: number; rr0?: number; floored?: boolean };
type SmcFlags = { in_killzone: string; swept_liq: string; at_ob: string; in_fvg: string; zone: string; choch_recent: string; qml: string };
type SmcSent = { type: string; dir: number; t: number; key: string };
// limit = the plan's entry is a resting limit order: the tracker waits for a fill (SMC_FILL_CANDLES) before following SL/TP (v9.0, silver bullet only)
// shadow = blocked by the v9.2 trade gate: not sent, followed only for alert_log_blocked.csv
type TrackItem = { type: "setup" | "break5m" | "early1m" | "sweep_choch" | "qml_retest" | "silver_bullet"; side: "BUY" | "SELL"; desc: string; level: number; plan: Plan; t: number; flags?: SmcFlags; limit?: boolean; shadow?: boolean; tags?: string; dbias?: DayBias; fib?: FibInfo };
type Tracked = TrackItem & { id: string; from: number; chop: number; last: number; n: number; mfe: number; mae: number; filled?: boolean; pend?: number; pendLast?: number; beAt?: number; beStop?: number };
type Done = { a: Tracked; result: "TP" | "SL" | "SL_both" | "TIMEOUT"; exit: number; gross: number; net: number; t: number };

const OLD_HEAD = "id,candle_utc,type,side,pattern,level,entry,sl,tp,risk_pts,rr_plan,trend,chop,result,exit,candles,mfe_r,mae_r,r_gross,r_net,resolved_utc,score"; // v8.9 header (22 columns, with score)
const OLD_HEAD21 = OLD_HEAD.replace(",score", ""); // v8.2-v8.4 header (21 columns)
const FLAG_COLS = ["in_killzone", "swept_liq", "at_ob", "in_fvg", "zone", "choch_recent", "qml"]; // v9.0: appended at the END
const V90_HEAD = OLD_HEAD + "," + FLAG_COLS.join(","); // v9.0-v9.2 header (29 columns)
const BE_COLS = ["r_be", "be_state"]; // v9.3: appended at the END
const V93_HEAD = V90_HEAD + "," + BE_COLS.join(","); // v9.3-v9.10 header (31 columns)
const BIAS_COLS = ["day_bias", "bias_rel", "day_dist"]; // v9.11: appended at the END
const V911_HEAD = V93_HEAD + "," + BIAS_COLS.join(","); // v9.11 header (34 columns)
const FIB_COLS = ["fib_depth", "fib_leg", "ext_rr", "ext_res", "ext_r", "liq_kind", "liq_rr", "liq_res", "liq_r"]; // v9.12: appended at the END
const TRACK_HEAD = V911_HEAD + "," + FIB_COLS.join(",");
const trackOpen: Tracked[] = [];
// ---- v9.3 result alerts + partial-booking test ----
const RESULT_ALERTS = (Bun.env.RESULT_ALERTS ?? "1") !== "0";
const BE_ALERT = (Bun.env.BE_ALERT ?? "1") !== "0";
const BE_R = Math.max(0.3, Number(Bun.env.BE_R ?? "1") || 1); // the move (in R) at which half is booked and the stop goes to breakeven
const BE_FRAC = 0.5; // share of the lot booked at BE_R
const beEligible = (p: Plan) => p.rr >= BE_R + 0.3; // a target barely beyond the trigger gets no partial plan
const trackEvents: { kind: "reach" | "stop"; a: Tracked }[] = [];
const takeTrackEvents = () => trackEvents.splice(0);
// R result if half is booked at +BE_R and the rest gets its stop at breakeven (same cost model as r_net)
function beResult(d: Done): { r: number; state: "none" | "be_stop" | "ran" } {
  const a = d.a;
  const cost = TRACK_COST / a.plan.risk;
  if (!a.beAt) return { r: d.net, state: "none" };
  if (a.beStop) return { r: BE_FRAC * BE_R - cost, state: "be_stop" };
  if (d.result === "SL" || d.result === "SL_both") return { r: d.net, state: "none" };
  return { r: BE_FRAC * BE_R + (1 - BE_FRAC) * d.gross - cost, state: "ran" };
}
const trackState = { seq: 0, since: 0, lastSummaryAt: 0, recent: [] as { L: number; dir: number; t: number }[], smcSent: [] as SmcSent[], locks: [] as { L: number; until: number }[], stops: [] as number[], fibFollow: [] as FibFollow[] };

// ---- v9.2 trade gate ----
const GATE_ON = (Bun.env.GATE_ON ?? "1") !== "0" && TRACK_ON; // needs the tracker: it is what knows which trades are open
const GATE_LOCK_N = Math.max(0, Number(Bun.env.GATE_LOCK_CANDLES ?? "6") || 0); // candles a level stays locked after a stop-out on it (0 = off)
const GATE_SAME_SIDE = (Bun.env.GATE_SAME_SIDE ?? "0") === "1"; // rule (2): 1 = one open trade per side (blocks), 0 (default) = same-side alerts are sent with an "add-on" note
const GATE_REVERSAL = new Set((Bun.env.GATE_REVERSAL_TYPES ?? "sweep_choch,qml_retest,double").toLowerCase().split(/[,\s]+/).filter(Boolean));
const TRACK_BLOCKED_FILE = TRACK_FILE.replace(/\.csv$/i, "") + "_blocked.csv";
const realOpen = () => trackOpen.filter((a) => !a.shadow);

type Gate = { verdict: "pass"; note?: string } | { verdict: "confirm"; early: Tracked } | { verdict: "block"; code: "same" | "opposite" | "lock"; reason: string; tag?: string };

// Reversal types may trade against an open position and through a locked level (structure-confirmed turns)
function isReversal(it: TrackItem): boolean {
  if (GATE_REVERSAL.has(it.type)) return true;
  return GATE_REVERSAL.has("double") && it.type === "setup" && /Double (top|bottom)/.test(it.desc);
}

const gateName = (a: TrackItem) => `${a.type === "setup" ? "setup" : a.type === "break5m" ? "5m break" : a.type === "early1m" ? "early 1m" : a.type} ${a.side} @${f1(a.plan.entry)} (${local(a.t)})`;

// accepted = alerts already let through on this same candle (not in trackOpen yet)
function gateCheck(it: TrackItem, accepted: TrackItem[] = []): Gate {
  if (!GATE_ON) return { verdict: "pass" };
  const step = CANDLE_MIN * 60_000;
  if (it.type === "break5m") {
    // the ⚡ 1m alert came from a 1m candle inside this 5m candle (or the one before): this close confirms it
    const early = realOpen().find((a) => a.type === "early1m" && a.side === it.side && Math.abs(a.level - it.level) < 0.05 && a.t >= it.t - step && a.t < it.t + step);
    if (early) return { verdict: "confirm", early };
  }
  // a trade whose stop or target price is already beyond the current price is over (the tracker books it at the 5m close)
  const px = it.plan.entry;
  const live = (a: TrackItem) => !(a.side === "BUY" ? px <= a.plan.sl || px >= a.plan.tp : px >= a.plan.sl || px <= a.plan.tp);
  const open: TrackItem[] = [...realOpen(), ...accepted].filter(live);
  const same = open.find((a) => a.side === it.side);
  if (same && GATE_SAME_SIDE) return { verdict: "block", code: "same", reason: `a ${it.side} trade is already open: ${gateName(same)}` };
  const rev = isReversal(it);
  const opp = open.find((a) => a.side !== it.side);
  if (opp && !rev) {
    // v9.7 shadow: is every opposite open trade already deep in drawdown? Then the alert is tagged [opposite-dd] (still blocked, followed as before)
    const ddR = (a: TrackItem) => (a.side === "BUY" ? a.plan.entry - px : px - a.plan.entry) / a.plan.risk;
    const deep = open.filter((a) => a.side !== it.side).every((a) => ddR(a) >= REV_DD_R);
    return { verdict: "block", code: "opposite", reason: `opposite trade still open: ${gateName(opp)}${deep ? " (already in drawdown)" : ""}`, tag: deep ? "opposite-dd" : undefined };
  }
  trackState.locks = trackState.locks.filter((x) => x.until > it.t - step);
  const lock = trackState.locks.find((x) => Math.abs(x.L - it.level) <= SAME_LEVEL && it.t < x.until);
  if (lock && !rev) return { verdict: "block", code: "lock", reason: `level ${f1(lock.L)} locked after a stop-out until ${local(lock.until)}` };
  if (same) return { verdict: "pass", note: `ℹ You already have a ${it.side} open (${gateName(same)}). This one is an add-on: skip it if you don't want more risk.` };
  return { verdict: "pass" };
}
const withNote = (text: string, g: Gate, it?: TrackItem) => {
  const out = g.verdict === "pass" && g.note ? `${text}\n\n${g.note}` : text;
  const line = it ? dayBiasLine(it) : ""; // v9.11: watch only, never blocks
  return line ? `${out}\n\n${line}` : out;
};

// ---- v9.12 Fibonacci + liquidity targets (WATCH ONLY: logged and scored, never sent, never changes a plan) ----
type AltT = { kind: string; tp: number; rr: number; res?: "TP" | "SL"; r?: number };
type FibInfo = { depth: number; leg: "with" | "against" | ""; ext?: AltT; liq?: AltT };
const FIB_ON = (Bun.env.FIB_WATCH ?? "1") !== "0";
const FIB_EXT = Number(Bun.env.FIB_EXT ?? "1.272") || 1.272;
function fibInfo(it: TrackItem): FibInfo | undefined {
  if (!FIB_ON || !smcLast) return undefined;
  try {
    const ctx = smcLast, sw = ctx.swings;
    if (!sw.length) return undefined;
    const s0 = sw[sw.length - 1];
    let other: Swing | undefined;
    for (let i = sw.length - 2; i >= 0; i--) {
      const s = sw[i];
      if (s.type !== s0.type && (s0.type === "H" ? s.p < s0.p : s.p > s0.p)) { other = s; break; }
    }
    if (!other) return undefined;
    const lo = Math.min(s0.p, other.p), hi = Math.max(s0.p, other.p), size = hi - lo;
    if (!(size > 0)) return undefined;
    const p = it.plan, buy = it.side === "BUY", d = buy ? 1 : -1;
    const legUp = s0.type === "H";
    const depth = buy ? (hi - p.entry) / size : (p.entry - lo) / size; // 0 = at the swing extreme on the trade's side (no pullback), 1 = the whole swing given back
    const leg: FibInfo["leg"] = legUp === buy ? "with" : "against";
    const alt = (kind: string, tp: number): AltT | undefined => {
      const rr = ((tp - p.entry) * d) / p.risk;
      return Number.isFinite(rr) && rr >= 0.3 ? { kind, tp, rr } : undefined;
    };
    const ext = alt("ext", buy ? lo + FIB_EXT * size : hi - FIB_EXT * size);
    const minGap = 0.3 * p.risk;
    const cands: { kind: string; level: number }[] = ctx.pools.filter((x) => x.high === buy).map((x) => ({ kind: x.kind, level: x.level }));
    cands.push({ kind: buy ? "SWH" : "SWL", level: buy ? hi : lo });
    const ahead = cands.filter((x) => (x.level - p.entry) * d >= minGap).sort((a, b) => (a.level - p.entry) * d - (b.level - p.entry) * d);
    const liq = ahead.length ? alt(ahead[0].kind, ahead[0].level) : undefined;
    return { depth, leg, ext, liq };
  } catch (e) {
    console.log("FIB info skipped:", scrub(e));
    return undefined;
  }
}
// When the real TP comes first and an alternative target lies further away, that target keeps being followed (same stop) until it is
// hit, the stop is hit, or the usual timeout; the result goes to fib_log.csv (joined back by id in the scorecard).
type FibFollow = { id: string; side: "BUY" | "SELL"; entry: number; sl: number; risk: number; n: number; last: number; ext?: AltT; liq?: AltT };
const FIB_FILE = TRACK_FILE.replace(/\.csv$/i, "").replace(/alert_log$/, "fib_log") + (TRACK_FILE.includes("alert_log") ? ".csv" : "_fib.csv");
const FIB_HEAD = "id,ext_res,ext_r,liq_res,liq_r,resolved_utc";
function fibFollowAdd(d: Done) {
  const f = d.a.fib;
  if (!FIB_ON || !f || d.result !== "TP") return;
  const pend = (t?: AltT) => (t && !t.res ? { ...t } : undefined);
  const ext = pend(f.ext), liq = pend(f.liq);
  if (!ext && !liq) return;
  if (!trackState.fibFollow) trackState.fibFollow = [];
  trackState.fibFollow.push({ id: d.a.id, side: d.a.side, entry: d.a.plan.entry, sl: d.a.plan.sl, risk: d.a.plan.risk, n: d.a.n, last: d.a.last, ext, liq });
}
function fibFollowStep(c: Candle) {
  const xs = trackState.fibFollow ?? [];
  if (!xs.length) return;
  const keep: FibFollow[] = [];
  for (const x of xs) {
    try {
      if (c.t <= x.last) { keep.push(x); continue; }
      x.last = c.t;
      x.n++;
      const buy = x.side === "BUY";
      const hitSl = buy ? c.l <= x.sl : c.h >= x.sl;
      for (const t of [x.ext, x.liq]) {
        if (!t || t.res) continue;
        if (hitSl) { t.res = "SL"; t.r = -1; }
        else if (buy ? c.h >= t.tp : c.l <= t.tp) { t.res = "TP"; t.r = t.rr; }
        else if (x.n >= TRACK_MAX) { (t as any).res = "TIMEOUT"; t.r = ((buy ? c.c - x.entry : x.entry - c.c) / x.risk); }
      }
      if ((x.ext && !x.ext.res) || (x.liq && !x.liq.res)) { keep.push(x); continue; }
      const cost = TRACK_COST / x.risk;
      const col = (t?: AltT) => (t ? [t.res ?? "", (t.r! - cost).toFixed(2)] : ["", ""]);
      const row = [x.id, ...col(x.ext), ...col(x.liq), new Date(c.t + CANDLE_MIN * 60_000).toISOString().slice(0, 16)].join(",");
      console.log("FIB", row);
      if (!existsSync(FIB_FILE)) writeFileSync(FIB_FILE, FIB_HEAD + "\n");
      appendFileSync(FIB_FILE, row + "\n");
    } catch (e) {
      console.log("FIB follow skipped:", scrub(e));
    }
  }
  trackState.fibFollow = keep;
  if (!trackOpen.length) trackSave(); // otherwise trackResolve saves
}
function fibLogMap(): Map<string, string[]> {
  const m = new Map<string, string[]>();
  try {
    if (existsSync(FIB_FILE)) for (const l of readFileSync(FIB_FILE, "utf8").split("\n").slice(1).filter(Boolean)) { const r = l.split(","); m.set(r[0], r); }
  } catch {}
  return m;
}
// Same conservative rule as the main tracker: a candle that touches both the stop and the target counts as the stop.
function fibStep(a: Tracked, c: Candle, hitSl: boolean) {
  const f = a.fib;
  if (!f) return;
  for (const t of [f.ext, f.liq]) {
    if (!t || t.res) continue;
    if (hitSl) { t.res = "SL"; t.r = -1; continue; }
    if (a.side === "BUY" ? c.h >= t.tp : c.l <= t.tp) { t.res = "TP"; t.r = t.rr; }
  }
}
function fibCols(d: Done): string[] {
  const f = d.a.fib;
  if (!f) return ["", "", "", "", "", "", "", "", ""];
  const cost = TRACK_COST / d.a.plan.risk;
  const out = (t?: AltT): [string, string, string] => {
    if (!t) return ["", "", ""];
    if (t.res) return [t.rr.toFixed(2), t.res, (t.r! - cost).toFixed(2)];
    if (d.result === "SL" || d.result === "SL_both") return [t.rr.toFixed(2), "SL", (-1 - cost).toFixed(2)];
    if (d.result === "TIMEOUT") return [t.rr.toFixed(2), "TIMEOUT", (d.gross - cost).toFixed(2)];
    return [t.rr.toFixed(2), "OPEN", ""]; // the real TP came first and this target lies further away: not decided
  };
  const e = out(f.ext), l = out(f.liq);
  return [f.depth.toFixed(2), f.leg, e[0], e[1], e[2], f.liq ? f.liq.kind : "", l[0], l[1], l[2]];
}
// Scorecard line: the alternative targets vs the real one, on the alerts where the alternative was decided
function fibSummaryText(rows: string[][]): string {
  if (!FIB_ON) return "";
  const H = TRACK_HEAD.split(",");
  const ix = (k: string) => H.indexOf(k);
  const iD = ix("fib_depth"), iRN = ix("r_net");
  const fl = fibLogMap();
  rows = rows.map((x) => {
    const f = fl.get(x[0]);
    if (!f) return x;
    const y = [...x];
    if (y[ix("ext_res")] === "OPEN" && f[1]) { y[ix("ext_res")] = f[1]; y[ix("ext_r")] = f[2]; }
    if (y[ix("liq_res")] === "OPEN" && f[3]) { y[ix("liq_res")] = f[3]; y[ix("liq_r")] = f[4]; }
    return y;
  });
  const cmp = (res: string, r: string) => {
    const xs = rows.filter((x) => ["TP", "SL", "TIMEOUT"].includes(x[ix(res)] ?? ""));
    const open = rows.filter((x) => x[ix(res)] === "OPEN").length;
    const alt = xs.reduce((s, x) => s + (Number(x[ix(r)]) || 0), 0), real = xs.reduce((s, x) => s + (Number(x[iRN]) || 0), 0);
    return `${B(sg(alt) + "R")} vs real TP ${sg(real)}R (${xs.length} alerts${open ? `, ${open} still undecided` : ""})`;
  };
  const ote = rows.filter((x) => x[iD] !== "" && x[iD] !== undefined && Number(x[iD]) >= 0.618 && Number(x[iD]) <= 0.79);
  const shallow = rows.filter((x) => x[iD] !== "" && x[iD] !== undefined && Number(x[iD]) < 0.382);
  return [
    "",
    `📐 ${B("Fib / liquidity (watch only)")}`,
    `Entry in OTE 62-79%: ${fmtStat(stat(ote))} | shallow <38%: ${fmtStat(stat(shallow))}`,
    `Target at ${FIB_EXT} extension: ${cmp("ext_res", "ext_r")}`,
    `Target at next liquidity pool: ${cmp("liq_res", "liq_r")}`,
  ].join("\n");
}

// ---- v9.11 day bias (WATCH ONLY: shown on alerts, logged, scored; never blocks or changes a plan) ----
type DayBias = { bias: "BUY" | "SELL" | "NEUTRAL" | "na"; open: number; dist: number; band: number };
const DAY_BIAS_ON = (Bun.env.DAY_BIAS ?? "1") !== "0";
const DAY_BIAS_MIN = Math.max(0, Number(Bun.env.DAY_BIAS_MIN_PTS ?? "5") || 0);
const DAY_BIAS_K = Math.max(0, Number(Bun.env.DAY_BIAS_ATR_K ?? "0.5") || 0);
let biasSrc: Candle[] = []; // closed 5m candles, set every candle in handleCandle (the SMC store when it has more history)
function biasFeed(cs: Candle[]) {
  const m = new Map<number, Candle>(smcStore.map((x) => [x.t, x]));
  for (const x of cs) m.set(x.t, x);
  biasSrc = [...m.values()].sort((a, b) => a.t - b.t).slice(-1500);
}
// The trading day opens at 22:00 UTC (02:00 Dubai, after the daily break)
function dayStartOf(t: number): number {
  const D = 86_400_000, H = 3_600_000;
  return Math.floor((t + 2 * H) / D) * D - 2 * H;
}
function hourAtr(t: number, n = 14): number {
  const H = 3_600_000;
  const cur = Math.floor(t / H);
  const hrs = new Map<number, { h: number; l: number; c: number }>();
  for (const x of biasSrc) {
    const k = Math.floor(x.t / H);
    if (x.t > t || k >= cur || k < cur - 30) continue; // complete hours only, last 30 h
    const b = hrs.get(k);
    if (!b) hrs.set(k, { h: x.h, l: x.l, c: x.c });
    else { b.h = Math.max(b.h, x.h); b.l = Math.min(b.l, x.l); b.c = x.c; }
  }
  const ks = [...hrs.keys()].sort((a, b) => a - b);
  const tr: number[] = [];
  for (let i = 1; i < ks.length; i++) {
    const b = hrs.get(ks[i])!, pc = hrs.get(ks[i - 1])!.c;
    tr.push(Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc)));
  }
  const last = tr.slice(-n);
  return last.length >= 4 ? last.reduce((a, b) => a + b, 0) / last.length : NaN;
}
function dayBiasAt(t: number, price: number): DayBias {
  const na: DayBias = { bias: "na", open: NaN, dist: NaN, band: NaN };
  if (!DAY_BIAS_ON || !Number.isFinite(price)) return na;
  try {
    const start = dayStartOf(t);
    const first = biasSrc.find((x) => x.t >= start && x.t <= t);
    if (!first) return na;
    const atr = hourAtr(t);
    const band = Math.max(DAY_BIAS_MIN, Number.isFinite(atr) ? DAY_BIAS_K * atr : 0);
    const dist = price - first.o;
    return { bias: dist > band ? "BUY" : dist < -band ? "SELL" : "NEUTRAL", open: first.o, dist, band };
  } catch {
    return na;
  }
}
const biasRel = (side: string, b?: DayBias) => (!b || b.bias === "na" ? "" : b.bias === "NEUTRAL" ? "neutral" : b.bias === side ? "with" : "against");
const biasCols = (a: TrackItem) => (a.dbias && a.dbias.bias !== "na" ? [a.dbias.bias, biasRel(a.side, a.dbias), a.dbias.dist.toFixed(2)] : ["", "", ""]);
function dayBiasLine(it: TrackItem): string {
  if (it.dbias === undefined) it.dbias = dayBiasAt(it.t, it.plan.entry);
  const b = it.dbias;
  if (b.bias === "na") return "";
  const d = (b.dist >= 0 ? "+" : "") + b.dist.toFixed(1);
  const head = `🧭 Day bias: ${B(b.bias === "BUY" ? "BUY ▲" : b.bias === "SELL" ? "SELL ▼" : "NEUTRAL")} (price ${B(d)} pts vs today's 02:00 open ${f1(b.open)})`;
  const rel = biasRel(it.side, b);
  if (rel === "with") return `${head}\n✅ This ${it.side} is ${B("WITH")} the day bias.`;
  if (rel === "against") return `${head}\n⚠ This ${it.side} is ${B("AGAINST")} the day bias. Take extra care (watch only, not blocked).`;
  return `${head}\n➖ Price is near the open (within ±${b.band.toFixed(1)}), no clear day side yet.`;
}

function gateBlock(it: TrackItem, g: Extract<Gate, { verdict: "block" }>, blocked: TrackItem[]) {
  console.log(`GATE BLOCK ${it.type} ${it.side} ${f1(it.level)} entry ${f1(it.plan.entry)}: ${g.reason}`);
  it.shadow = true;
  it.desc = `[${g.tag ?? g.code}] ${it.desc}`;
  blocked.push(it);
}

// The short note that replaces a 5m break card when it only confirms an open ⚡ early alert
function confirmText(it: TrackItem, early: Tracked): string {
  const word = it.side === "BUY" ? "above" : "below";
  const p = early.plan;
  return [
    `✅ CONFIRMED: 5-min close ${word} ${B(f1(it.level))} — GOLD (${SYMBOL})`,
    `⏰ 5-min candle ${B(`${local(it.t)}–${local(it.t + CANDLE_MIN * 60_000)}`)} (Dubai)`,
    "",
    `This confirms the ⚡ early ${it.side} alert from ${B(local(early.t))}.`,
    "Same trade, no new entry. Plan unchanged:",
    `Entry ${B(f1(p.entry))} | Stop Loss ${B(f1(p.sl))} | Take Profit ${B(f1(p.tp))}`,
  ].join("\n");
}

function addTrackItems(track: TrackItem[], kept: Setup[], breakItems: TrackItem[], t: number) {
  for (const s of kept) if (s.plan) track.push({ type: "setup", side: s.side, desc: s.desc ?? "", level: s.level, plan: s.plan, t });
  track.push(...breakItems);
}

function trackSave() {
  if (!TRACK_ON) return;
  try {
    writeFileSync(TRACK_STATE_FILE, JSON.stringify({ open: trackOpen, state: trackState }));
  } catch (e) {
    console.log("Tracker save failed:", scrub(e));
  }
}

function trackLoad() {
  if (!TRACK_ON) return;
  try {
    if (existsSync(TRACK_STATE_FILE)) {
      const j = JSON.parse(readFileSync(TRACK_STATE_FILE, "utf8"));
      trackOpen.length = 0;
      trackOpen.push(...(j.open ?? []));
      Object.assign(trackState, j.state ?? {});
    }
    if (!trackState.since) trackState.since = Date.now();
    if (!existsSync(TRACK_FILE)) writeFileSync(TRACK_FILE, TRACK_HEAD + "\n");
    else console.log("CSV check:", migrateCsv(TRACK_FILE));
    if (existsSync(TRACK_BLOCKED_FILE)) console.log("Blocked CSV check:", migrateCsv(TRACK_BLOCKED_FILE));
  } catch (e) {
    console.log("Tracker load failed:", scrub(e));
  }
}

// v9.0: an existing v8.9 CSV (22 columns; a 21-column one also works) gets the 7 flag columns at the end; old rows keep blanks. Safe: backup + temp file + rename.
function migrateCsv(file: string): "none" | "ok" | "migrated" | "unknown" {
  if (!existsSync(file)) return "none";
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const head = lines[0].trim();
  if (head === TRACK_HEAD) return "ok";
  if (head === "") {
    writeFileSync(file, TRACK_HEAD + "\n" + lines.slice(1).filter((l) => l.trim()).map((l) => padRow(l)).join("\n") + (lines.slice(1).some((l) => l.trim()) ? "\n" : ""));
    return "migrated";
  }
  if (head !== OLD_HEAD && head !== OLD_HEAD21 && head !== V90_HEAD && head !== V93_HEAD && head !== V911_HEAD) {
    console.log("CSV header is not a known header, left untouched:", head.slice(0, 80));
    return "unknown";
  }
  const bak = file + (head === V911_HEAD ? ".v911.bak" : head === V93_HEAD ? ".v910.bak" : head === V90_HEAD ? ".v92.bak" : ".v89.bak");
  if (!existsSync(bak)) writeFileSync(bak, readFileSync(file));
  const rows = lines.slice(1).filter((l) => l.trim()).map((l) => padRow(head === OLD_HEAD21 ? l + "," : l)); // 21-col rows get a blank score first
  const tmp = file + ".tmp";
  writeFileSync(tmp, [TRACK_HEAD, ...rows].join("\n") + "\n");
  renameSync(tmp, file);
  return "migrated";
}
const COLS_ALL = TRACK_HEAD.split(",").length;
function padRow(l: string): string {
  const n = l.split(",").length;
  return n >= COLS_ALL ? l : l + ",".repeat(COLS_ALL - n);
}

// from = start time of the first 5m candle that may count for these alerts
function trackAdd(items: TrackItem[], from: number) {
  if (!TRACK_ON || !items.length) return;
  for (const it of items) {
    if (it.dbias === undefined) it.dbias = dayBiasAt(it.t, it.plan.entry); // v9.11 (watch only)
    if (it.fib === undefined) it.fib = fibInfo(it); // v9.12 (watch only)
    if (it.flags === undefined) it.flags = smcFlagsForItem(it); // v8.3: flags on every alert (the 1m early alerts get them here)
    let chop = 0; // level breaks only: an opposite-direction break alert on the same level within the last 30 min
    if (it.type === "break5m" || it.type === "early1m") {
      const dir = it.side === "BUY" ? 1 : -1;
      trackState.recent = trackState.recent.filter((r) => it.t - r.t <= 30 * 60_000);
      chop = trackState.recent.filter((r) => Math.abs(r.L - it.level) < 0.05 && r.dir === -dir).length;
      if (!it.shadow) trackState.recent.push({ L: it.level, dir, t: it.t }); // v9.2: only alerts really sent count for chop
    }
    trackState.seq++;
    const id = `${new Date(it.t).toISOString().slice(0, 16).replace(/[-:T]/g, "")}-${it.shadow ? "B" : ""}${trackState.seq}`;
    trackOpen.push({ ...it, id, from, chop, last: 0, n: 0, mfe: 0, mae: 0 });
  }
  trackSave();
}

// Feed one closed 5m candle to an open alert; returns the result once it is decided
function stepAlert(a: Tracked, c: Candle): Done | null {
  if (c.t < a.from || c.t <= a.last) return null;
  a.last = c.t;
  a.n++;
  const buy = a.side === "BUY";
  const p = a.plan;
  const fav = (buy ? c.h - p.entry : p.entry - c.l) / p.risk;
  const eligible = beEligible(p);
  // v9.3: breakeven counts only from the candle AFTER the one that reached +BE_R (order inside a candle is unknown)
  if (eligible && a.beAt && !a.beStop && c.t > a.beAt && (buy ? c.l <= p.entry : c.h >= p.entry)) {
    a.beStop = c.t;
    if (!a.shadow && BE_ALERT) trackEvents.push({ kind: "stop", a });
  }
  a.mfe = Math.max(a.mfe, fav);
  a.mae = Math.max(a.mae, (buy ? p.entry - c.l : c.h - p.entry) / p.risk);
  const hitSl = buy ? c.l <= p.sl : c.h >= p.sl;
  const hitTp = buy ? c.h >= p.tp : c.l <= p.tp;
  if (eligible && !a.beAt && fav >= BE_R && !hitSl) {
    a.beAt = c.t; // a candle that also hit the stop is not counted (conservative)
    if (!a.shadow && BE_ALERT && !hitTp) trackEvents.push({ kind: "reach", a });
  }
  fibStep(a, c, hitSl); // v9.12 watch only: the alternative targets, same entry and stop
  const done = (result: Done["result"], exit: number, gross: number): Done => ({ a, result, exit, gross, net: gross - TRACK_COST / p.risk, t: c.t + CANDLE_MIN * 60_000 });
  if (hitSl && hitTp) return done("SL_both", p.sl, -1);
  if (hitSl) return done("SL", p.sl, -1);
  if (hitTp) return done("TP", p.tp, p.rr);
  if (a.n >= TRACK_MAX || c.t - a.from >= (TRACK_MAX - 1) * CANDLE_MIN * 60_000)
    return done("TIMEOUT", c.c, (buy ? c.c - p.entry : p.entry - c.c) / p.risk);
  return null;
}

const csvClean = (s: string) => s.replace(/[,"\r\n]/g, ";");

function csvRow(d: Done): string {
  const a = d.a;
  const p = a.plan;
  const f = (x: number) => x.toFixed(2);
  const be = beResult(d);
  return [
    a.id, new Date(a.t).toISOString().slice(0, 16), a.type, a.side, csvClean(a.tags ? `${a.desc} ${a.tags}` : a.desc), f(a.level), f(p.entry), f(p.sl), f(p.tp), f(p.risk), f(p.rr),
    p.trend, a.chop, d.result, f(d.exit), a.n, f(a.mfe), f(a.mae), f(d.gross), f(d.net), new Date(d.t).toISOString().slice(0, 16), p.score ?? "",
    ...FLAG_COLS.map((k) => (a.flags ? (a.flags as any)[k] ?? "" : "")),
    f(be.r), be.state,
    ...biasCols(a),
    ...fibCols(d),
  ].join(",");
}

// v8.3: fill logic for limit-entry alerts. Fill = the candle trades through the entry. On the fill candle only the stop is checked (order inside a candle is unknown).
function pendStep(a: Tracked, c: Candle): Done | "wait" | "cancel" | null {
  if (!a.limit || a.filled) return null;
  if (c.t < a.from || c.t <= (a.pendLast ?? 0)) return "wait";
  a.pendLast = c.t;
  a.pend = (a.pend ?? 0) + 1;
  const buy = a.side === "BUY";
  const p = a.plan;
  if (buy ? c.l <= p.entry : c.h >= p.entry) {
    a.filled = true;
    a.last = c.t;
    a.from = c.t + CANDLE_MIN * 60_000; // follow from the next candle
    if (buy ? c.l <= p.sl : c.h >= p.sl) {
      a.n = 1;
      return { a, result: "SL", exit: p.sl, gross: -1, net: -1 - TRACK_COST / p.risk, t: c.t + CANDLE_MIN * 60_000 };
    }
    return "wait";
  }
  if (buy ? c.h >= p.tp : c.l <= p.tp) return "cancel"; // ran to the target without a fill
  return a.pend >= SMC_FILL_N ? "cancel" : "wait";
}

// Feed one new closed candle to every open alert; finished ones are written to the CSV and the log
function trackResolve(c: Candle): Done[] {
  if (!TRACK_ON) return [];
  fibFollowStep(c); // v9.12 watch only
  if (!trackOpen.length) return [];
  const done: Done[] = [];
  const still: Tracked[] = [];
  for (const a of trackOpen) {
    const pre = pendStep(a, c); // v8.3: resting limit orders wait for their fill first (other alerts: always null)
    if (pre === "cancel") {
      console.log(`TRACK NOFILL ${a.id} ${a.type} ${a.side} entry ${f1(a.plan.entry)} (limit never filled, not scored)`);
      continue;
    }
    if (pre === "wait") {
      still.push(a);
      continue;
    }
    const d = pre ?? stepAlert(a, c);
    if (d) done.push(d);
    else still.push(a);
  }
  trackOpen.length = 0;
  trackOpen.push(...still);
  for (const d of done) {
    fibFollowAdd(d); // v9.12: keep following a further alternative target (after this candle)
    const row = csvRow(d);
    if (d.a.shadow) {
      console.log("TRACK_BLOCKED", row);
      try {
        if (!existsSync(TRACK_BLOCKED_FILE)) writeFileSync(TRACK_BLOCKED_FILE, TRACK_HEAD + "\n");
        appendFileSync(TRACK_BLOCKED_FILE, row + "\n");
      } catch (e) {
        console.log("Blocked-log write failed:", scrub(e));
      }
      continue;
    }
    console.log("TRACK", row);
    try {
      appendFileSync(TRACK_FILE, row + "\n");
    } catch (e) {
      console.log("Tracker write failed:", scrub(e));
    }
    if (d.result === "SL" || d.result === "SL_both") { // v9.7 shadow: stop-out times for the circuit-breaker tag
      trackState.stops.push(d.t);
      while (trackState.stops.length > 12) trackState.stops.shift();
    }
    // v9.2: a stop-out locks its level for the next GATE_LOCK_N candles (this candle's own new alerts included)
    if (GATE_ON && GATE_LOCK_N > 0 && (d.result === "SL" || d.result === "SL_both")) {
      const until = c.t + (GATE_LOCK_N + 1) * CANDLE_MIN * 60_000;
      trackState.locks = trackState.locks.filter((x) => Math.abs(x.L - d.a.level) >= 0.05);
      trackState.locks.push({ L: d.a.level, until });
      console.log(`GATE LOCK ${f1(d.a.level)} until ${local(until)} (stop-out of ${d.a.id})`);
    }
  }
  trackSave();
  return done;
}

function resultText(d: Done): string {
  const a = d.a;
  const p = a.plan;
  const head = d.result === "TP" ? `✅ ${B("TP HIT")}` : d.result === "TIMEOUT" ? `⏱ ${B("TIMED OUT")} (closed at market)` : `❌ ${B("SL HIT")}`;
  const lines = [
    `${head} — ${a.side} ${B(f1(p.entry))} → ${B(f1(d.exit))}`,
    `${B(sg(d.net) + "R")} net after cost | ${a.n * CANDLE_MIN} min | alert ${B(local(a.t))} (Dubai) | ${a.desc}`,
  ];
  const be = beResult(d);
  if (a.beStop) lines.push(`ℹ Price had returned to breakeven (${B(f1(p.entry))}) at ${B(local(a.beStop))}: if you moved your SL there, the rest of the trade closed at 0 (about ${B(sg(be.r) + "R")} in total with a 50% partial).`);
  else if (be.state === "ran" && d.result === "TP") lines.push(`ℹ With 50% booked at +${BE_R}R and the stop at breakeven: ${B(sg(be.r) + "R")} instead of ${sg(d.net)}R.`);
  return lines.join("\n");
}

// v9.3: information alerts for the partial-booking idea (never part of the trade plan itself)
function eventText(e: { kind: "reach" | "stop"; a: Tracked }): string {
  const a = e.a;
  const p = a.plan;
  if (e.kind === "reach")
    return [
      `🛡 ${B(`+${BE_R}R REACHED`)} — ${a.side} @${B(f1(p.entry))} (alert ${B(local(a.t))})`,
      `Price moved at least ${B(f1(p.risk * BE_R))} pts in your favour in the last 5-min candle.`,
      `Option: move your Stop Loss to breakeven ${B(f1(p.entry))} (and book 50% if your lot is 0.02 or more). Take Profit stays ${B(f1(p.tp))}.`,
    ].join("\n");
  return [
    `🛡 ${B("BACK AT BREAKEVEN")} — ${a.side} @${B(f1(p.entry))} (alert ${B(local(a.t))})`,
    `Price returned to the entry. If you moved your SL to breakeven, the rest is closed at 0; the part booked at +${BE_R}R stays as profit.`,
  ].join("\n");
}

// v9.3 scorecard block: the same trades managed two ways
function bePlanText(all: string[][], rows: string[][]): string {
  const part = (rs: string[][]) => {
    const x = rs.filter((r) => r[29] !== undefined && r[29] !== "");
    return {
      n: x.length,
      hold: x.reduce((t, r) => t + (Number(r[19]) || 0), 0),
      be: x.reduce((t, r) => t + (Number(r[29]) || 0), 0),
      stop: x.filter((r) => r[30] === "be_stop").length,
      ran: x.filter((r) => r[30] === "ran").length,
    };
  };
  const a = part(all);
  if (!a.n) return "";
  const t = part(rows);
  const f = (q: ReturnType<typeof part>) => `${q.n} trades: hold to TP ${sg(q.hold)}R | 50% at +${BE_R}R then breakeven ${sg(q.be)}R (${q.stop} stopped at breakeven, ${q.ran} ran on)`;
  return ["", `🛡 ${B("Partial-booking test")} (same trades, two ways to manage them)`, `Today: ${f(t)}`, `All time: ${f(a)}`].join("\n");
}

function trackRows(): string[][] {
  try {
    return readFileSync(TRACK_FILE, "utf8").split("\n").slice(1).filter(Boolean).map((l) => l.split(","));
  } catch {
    return [];
  }
}

type Stat = { n: number; w: number; l: number; t: number; r: number };
function stat(rows: string[][]): Stat {
  const s: Stat = { n: rows.length, w: 0, l: 0, t: 0, r: 0 };
  for (const r of rows) {
    if (r[13] === "TP") s.w++;
    else if (r[13] === "TIMEOUT") s.t++;
    else s.l++;
    s.r += Number(r[19]) || 0;
  }
  return s;
}
const sg = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(1);
const fmtStat = (s: Stat) => (s.n ? `${s.n} (${s.w}W/${s.l}L/${s.t}T) ${sg(s.r)}R` : "0");
const dubai = (ms: number) => new Date(ms + LOCAL_UTC_OFFSET * 3600_000).toISOString().slice(0, 16).replace("T", " ");

// One alert, resolved (CSV row) or still open, for the per-side totals
type Issued = { side: string; score: number | null; result: string; net: number };
function issuedSince(sinceMs: number): Issued[] {
  const out: Issued[] = [];
  for (const r of trackRows()) {
    if (Date.parse(r[1] + ":00Z") < sinceMs) continue;
    out.push({ side: r[3], score: r[21] ? Number(r[21]) : null, result: r[13] === "TP" ? "TP" : r[13] === "TIMEOUT" ? "T" : "SL", net: Number(r[19]) || 0 });
  }
  for (const a of realOpen()) if (a.t >= sinceMs) out.push({ side: a.side, score: a.plan.score ?? null, result: "OPEN", net: 0 });
  return out;
}

// v9.2: what the trade gate stopped, and how those alerts would have done
function gateRows(): string[][] {
  try {
    return existsSync(TRACK_BLOCKED_FILE) ? readFileSync(TRACK_BLOCKED_FILE, "utf8").split("\n").slice(1).filter(Boolean).map((l) => l.split(",")) : [];
  } catch {
    return [];
  }
}
function gateSummaryText(sinceMs: number): string {
  if (!GATE_ON) return "";
  const all = gateRows();
  const rows = all.filter((r) => Date.parse(r[20] + ":00Z") > sinceMs);
  const by = (code: string) => fmtStat(stat(rows.filter((r) => r[4].startsWith(`[${code}]`))));
  return [
    "",
    `🚧 ${B("Trade gate")} (alerts NOT sent, followed anyway — would-be results)`,
    `Today: ${fmtStat(stat(rows))} | same side open ${by("same")} | opposite open ${by("opposite")} (of which losing ${by("opposite-dd")}) | level locked ${by("lock")}`,
    `All time blocked: ${fmtStat(stat(all))}. Negative R here = the gate saved you that much.`,
  ].join("\n");
}

function sideLine(icon: string, side: string, xs: Issued[]): string {
  const m = xs.filter((x) => x.side === side);
  if (!m.length) return `${icon} ${side}: ${B(0)} trades`;
  const c = (r: string) => m.filter((x) => x.result === r).length;
  const sc = m.filter((x) => x.score !== null).map((x) => x.score as number);
  const avg = sc.length ? ` | ⭐ avg ${B((sc.reduce((a, b) => a + b, 0) / sc.length).toFixed(1))}/10` : "";
  const net = m.reduce((a, x) => a + x.net, 0);
  return `${icon} ${side}: ${B(m.length)} trades | ✅ ${B(c("TP"))} ❌ ${B(c("SL"))} ⏱ ${B(c("T"))} ⏳ ${B(c("OPEN"))}${avg} | ${B(sg(net) + "R")}`;
}

function bandLine(label: string, xs: Issued[], lo: number, hi: number): string {
  const m = xs.filter((x) => x.score !== null && (x.score as number) >= lo && (x.score as number) <= hi);
  if (!m.length) return `${label}: ${B(0)}`;
  const n = (side: string, r?: string) => m.filter((x) => x.side === side && (!r || x.result === r)).length;
  const w = m.filter((x) => x.result === "TP").length;
  const l = m.filter((x) => x.result === "SL").length;
  return `${label}: ${B(m.length)} trades (BUY ${B(n("BUY"))} / SELL ${B(n("SELL"))}) | ✅ ${B(w)} ❌ ${B(l)}`;
}

function summaryText(sinceMs: number): string | null {
  const all = trackRows();
  const rows = all.filter((r) => Date.parse(r[20] + ":00Z") > sinceMs);
  if (!rows.length && !trackOpen.length && !gateRows().length) return null;
  const by = (f: (r: string[]) => boolean) => fmtStat(stat(rows.filter(f)));
  const tot = stat(all);
  const xs = issuedSince(sinceMs);
  const cnt = (r: string) => xs.filter((x) => x.result === r).length;
  return [
    `📊 Alert scorecard since ${dubai(sinceMs)} (Dubai)`,
    "",
    `📅 ${B("Trades today")}`,
    sideLine("🟢", "BUY", xs),
    sideLine("🔴", "SELL", xs),
    `Total: ${B(xs.length)} trades | ✅ ${B(cnt("TP"))} ❌ ${B(cnt("SL"))} ⏱ ${B(cnt("T"))} ⏳ ${B(cnt("OPEN"))}`,
    "",
    `⭐ ${B("By confidence score")} (out of 10)`,
    bandLine("Strong 8-10", xs, 8, 10),
    bandLine("Good 6-7", xs, 6, 7.99),
    bandLine("Average/Weak 1-5", xs, 0, 5.99),
    "✅ target hit | ❌ stop hit | ⏱ timed out | ⏳ still open",
    "",
    `Resolved: ${fmtStat(stat(rows))}`,
    `By type: setup ${by((r) => r[2] === "setup")} | 5m break ${by((r) => r[2] === "break5m")} | early 1m ${by((r) => r[2] === "early1m")}`,
    `Trend: with ${by((r) => r[11] === "with")} | against ${by((r) => r[11] === "against")}`,
    ...(DAY_BIAS_ON ? [`🧭 Day bias (watch only): with ${by((r) => r[32] === "with")} | against ${by((r) => r[32] === "against")} | neutral ${by((r) => r[32] === "neutral")}`] : []),
    `Score: 8-10 ${by((r) => Number(r[21]) >= 8)} | 6-7 ${by((r) => Number(r[21]) >= 6 && Number(r[21]) < 8)} | 1-5 ${by((r) => r[21] !== "" && r[21] !== undefined && Number(r[21]) < 6)}`,
    `Break alerts right after a flip on the same level (chop): ${by((r) => (r[2] === "break5m" || r[2] === "early1m") && r[12] !== "0")}`,
    `All time (since ${dubai(trackState.since)}): ${tot.n} alerts, win ${tot.n ? Math.round((100 * tot.w) / tot.n) : 0}%, avg ${sg(tot.n ? tot.r / tot.n : 0)}R, total ${sg(tot.r)}R`,
    `Still open: ${realOpen().length}`,
    `R = planned stop distance, net of ${TRACK_COST} pts cost. Idealised fills, not real trades.`,
  ].join("\n") + gateSummaryText(sinceMs) + fibSummaryText(rows) + bePlanText(all, rows) + smcSummaryText(all, rows);
}

async function sendFile(chat: string, name: string, body: string) {
  try {
    const fd = new FormData();
    fd.append("chat_id", chat);
    fd.append("document", new Blob([body], { type: "text/csv" }), name);
    const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendDocument`, { method: "POST", body: fd, signal: AbortSignal.timeout(30000) });
    if (!r.ok) console.log(`Telegram file error (chat ${chat}):`, r.status, scrub(await r.text()));
  } catch (e) {
    console.log(`Telegram file error (chat ${chat}):`, scrub(e));
  }
}

// Once a day after TRACK_SUM_HOUR (UTC): private scorecard since the previous one, with the CSV attached
async function trackSummary() {
  if (!TRACK_ON || !TG_TOKEN || !TG_SUMMARY) return;
  const now = Date.now();
  const d = new Date(now);
  if (d.getUTCHours() < TRACK_SUM_HOUR) return;
  if (trackState.lastSummaryAt >= Date.parse(d.toISOString().slice(0, 10) + "T00:00:00Z") + TRACK_SUM_HOUR * 3600_000) return; // already sent today
  const text = summaryText(trackState.lastSummaryAt || trackState.since || 0);
  trackState.lastSummaryAt = now;
  trackSave();
  if (!text) return;
  await sendTo(TG_SUMMARY, text, text.includes("<b>"));
  try {
    await sendFile(TG_SUMMARY, "alert_log.csv", readFileSync(TRACK_FILE, "utf8"));
  } catch {}
  try {
    if (GATE_ON && existsSync(TRACK_BLOCKED_FILE)) await sendFile(TG_SUMMARY, "alert_log_blocked.csv", readFileSync(TRACK_BLOCKED_FILE, "utf8"));
  } catch {}
}

// ------------------------------ SMC / ICT / QML layer (v8.3) ---------------------
// Additive only: flags on every alert + three new alert types. Never changes or blocks an existing alert. All times UTC (candle open time).
// Everything runs on CLOSED 5m candles from one rolling store (smcStore); 15m / 1h bias is aggregated from the same candles (no extra API calls).
// Every detector sits behind SMC_DETECTORS and a try/catch: an error is logged, the detector returns nothing, the bot carries on.
const numEnv = (k: string, d: number) => {
  const raw = Bun.env[k];
  const v = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(v) ? v : d;
};
const SMC_ON = (Bun.env.SMC_ON ?? "1") !== "0"; // master switch: 0 = exactly v8.2
const SMC_FLAGS_ON = (Bun.env.SMC_FLAGS_ON ?? "1") !== "0"; // flag columns + tag line on existing alerts
const SMC_TYPES = new Set(
  (Bun.env.SMC_TYPES_ON ?? "A,B,C").toUpperCase().split(/[,\s]+/).filter(Boolean)
    .map((x) => (x === "SWEEP_CHOCH" ? "A" : x === "QML_RETEST" ? "B" : x === "SILVER_BULLET" ? "C" : x)),
);
const SMC_DET = new Set((Bun.env.SMC_DETECTORS ?? "struct,fvg,ob,liq,pd,qml,kz").toLowerCase().split(/[,\s]+/).filter(Boolean));
const det = (n: string) => SMC_ON && SMC_DET.has(n);
const SMC_SWING_N = Math.max(1, Math.round(numEnv("SMC_SWING_N", 3)));
const SMC_ATR_P = Math.max(2, Math.round(numEnv("SMC_ATR_PERIOD", 14)));
const SMC_FVG_MIN_ATR = numEnv("SMC_FVG_MIN_ATR", 0.3);
const SMC_EQ_TOL = numEnv("SMC_EQ_TOL_ATR", 0.1);
const SMC_EQ_LOOK = 100; // candles searched for equal highs / lows
const SMC_COOLDOWN_MS = numEnv("SMC_COOLDOWN_MIN", 30) * 60_000;
const SMC_RECENT = numEnv("SMC_RECENT_N", 12); // "recent" for the sweep / CHoCH flags (candles)
const SMC_CHOCH_WIN = numEnv("SMC_CHOCH_WINDOW", 12); // type A: CHoCH within this many candles of the sweep
const SMC_RETEST_WIN = numEnv("SMC_RETEST_WINDOW", 24); // type A: retest within this many candles of the CHoCH
const SMC_SB_LOOK = numEnv("SMC_SB_SWEEP_LOOK", 12); // type C: a sweep this many candles before the window counts too
const SMC_FILL_N = numEnv("SMC_FILL_CANDLES", 6); // resting limit orders (type C) are dropped after this many unfilled candles
const SMC_MIN_RR = numEnv("SMC_MIN_RR", 1.5);
const SMC_BUF = numEnv("SMC_SL_BUF_ATR", 0.1);
const SMC_QML_Z = numEnv("SMC_QML_ZONE_ATR", 0.15); // QML entry zone = left shoulder level +/- this * ATR
const SMC_QML_AGE = numEnv("SMC_QML_MAX_AGE", 120);
const SMC_PD_MID = numEnv("SMC_PD_MID", 0.05); // "mid" = within this of 50% of the swing range
const SMC_KEEP = Math.max(1, Math.round(numEnv("SMC_KEEP", 10)));
const SMC_HIST = Math.max(120, Math.round(numEnv("SMC_HIST", 600)));
const SMC_MAX_RISK = numEnv("SMC_MAX_RISK", MAX_RISK);
const SMC_SWEEP_LOOK = Math.max(48, SMC_CHOCH_WIN + SMC_RETEST_WIN + SMC_RECENT + 4); // candles scanned for sweeps each time
const DAY_MS = 86_400_000;

type Win = [number, number]; // minutes of the UTC day, [start, end)
function parseWins(raw: string | undefined, dflt: Win[]): Win[] {
  try {
    const out: Win[] = [];
    for (const part of (raw ?? "").split(",")) {
      const m = part.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
      if (!m) continue;
      const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
      if (a >= 0 && a <= 1440 && b >= 0 && b <= 1440 && a !== b) out.push([a, b]);
    }
    return out.length ? out : dflt;
  } catch {
    return dflt;
  }
}
const KZ_LON = parseWins(Bun.env.SMC_KZ_LONDON ?? "07:00-10:00", [[420, 600]]);
const KZ_NY = parseWins(Bun.env.SMC_KZ_NY ?? "12:00-15:00", [[720, 900]]);
const SB_WIN = parseWins(Bun.env.SMC_SB_WINDOWS ?? "08:00-09:00,13:00-14:00", [[480, 540], [780, 840]]);
const ASIA = parseWins(Bun.env.SMC_ASIA ?? "00:00-07:00", [[0, 420]])[0];
const minOfDay = (t: number) => Math.floor((((t % DAY_MS) + DAY_MS) % DAY_MS) / 60_000);
function inWin(t: number, w: Win[]): Win | null {
  const m = minOfDay(t);
  for (const x of w) if (x[0] < x[1] ? m >= x[0] && m < x[1] : m >= x[0] || m < x[1]) return x;
  return null;
}
// kill zone of a candle by its OPEN time (UTC): 07:00 candle is London, 10:00 candle is not
function kzOf(t: number): "none" | "london" | "ny" {
  return inWin(t, KZ_LON) ? "london" : inWin(t, KZ_NY) ? "ny" : "none";
}

type Swing = { i: number; p: number; type: "H" | "L" };
type Ev = { k: number; dir: 1 | -1; kind: "BOS" | "CHOCH"; level: number; sw: number };
type Fvg = { k3: number; t: number; dir: 1 | -1; lo: number; hi: number; filled: boolean };
type Ob = { j: number; k: number; dir: 1 | -1; lo: number; hi: number };
type Pool = { kind: "EQH" | "EQL" | "PDH" | "PDL" | "ASH" | "ASL"; high: boolean; level: number };
type Sweep = { k: number; t: number; dir: 1 | -1; level: number; kind: Pool["kind"]; wick: number };
type Qml = { dir: 1 | -1; ia: number; ib: number; ic: number; kb: number; shoulder: number; neck: number; head: number; lo: number; hi: number };
type SmcCtx = {
  cs: Candle[]; n: number; t: number; atr: number; px: number;
  swings: Swing[]; events: Ev[]; trend: number;
  fvgAll: Fvg[]; fvgs: Fvg[]; obs: Ob[]; pools: Pool[]; sweeps: Sweep[]; qmls: Qml[];
  range: { lo: number; hi: number } | null; bias15: string; bias1h: string;
};

function smcLog(where: string, e: unknown) {
  console.log(`SMC error in ${where} (skipped):`, scrub(e));
}
function safe<T>(where: string, fn: () => T, dflt: T): T {
  try {
    return fn();
  } catch (e) {
    smcLog(where, e);
    return dflt;
  }
}

// 1. ATR: simple mean of the true range over SMC_ATR_P candles (the v8.2 bot has no ATR, this is the one used everywhere in the SMC layer)
function smcAtrSeries(cs: Candle[], period = SMC_ATR_P): number[] {
  const tr: number[] = [];
  const out: number[] = [];
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    const pc = i ? cs[i - 1].c : c.o;
    tr.push(Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc)));
    const from = Math.max(0, i - period + 1);
    let s = 0;
    for (let j = from; j <= i; j++) s += tr[j];
    out.push(s / (i - from + 1));
  }
  return out;
}

// 2. Swings: fractal pivot, N candles each side. Left side strict, right side non-strict (so a double top gives one pivot per top).
// A pivot at i is only known N candles later (i <= last - N): no look-ahead.
function smcSwings(cs: Candle[], N = SMC_SWING_N): Swing[] {
  const out: Swing[] = [];
  for (let i = N; i < cs.length - N; i++) {
    let hi = true, lo = true;
    for (let j = 1; j <= N; j++) {
      if (!(cs[i].h > cs[i - j].h) || !(cs[i].h >= cs[i + j].h)) hi = false;
      if (!(cs[i].l < cs[i - j].l) || !(cs[i].l <= cs[i + j].l)) lo = false;
    }
    if (hi) out.push({ i, p: cs[i].h, type: "H" });
    if (lo) out.push({ i, p: cs[i].l, type: "L" });
  }
  return out;
}

// 3. BOS / CHoCH on closes. Trend starts undecided. A close beyond the last swing in the trend direction = BOS; beyond the last OPPOSING swing = CHoCH
// (and the trend flips). A swing is used once. sw = index of the swing that was broken.
function smcStructure(cs: Candle[], sw: Swing[], N = SMC_SWING_N): { events: Ev[]; trend: number } {
  const events: Ev[] = [];
  let trend = 0, sp = 0;
  let lastH: Swing | null = null, lastL: Swing | null = null;
  for (let k = 0; k < cs.length; k++) {
    while (sp < sw.length && sw[sp].i <= k - N) {
      const s = sw[sp++];
      if (s.type === "H") lastH = s;
      else lastL = s;
    }
    const c = cs[k].c;
    if (lastH && c > lastH.p) {
      events.push({ k, dir: 1, kind: trend === -1 ? "CHOCH" : "BOS", level: lastH.p, sw: lastH.i });
      trend = 1;
      lastH = null;
    } else if (lastL && c < lastL.p) {
      events.push({ k, dir: -1, kind: trend === 1 ? "CHOCH" : "BOS", level: lastL.p, sw: lastL.i });
      trend = -1;
      lastL = null;
    }
  }
  return { events, trend };
}

// 4. FVG: c1.high < c3.low (bullish) or c1.low > c3.high (bearish), size >= SMC_FVG_MIN_ATR * ATR. Filled = a later CLOSE through the whole gap.
function smcFvgs(cs: Candle[], atr: number[], from = 2): Fvg[] {
  const out: Fvg[] = [];
  for (let k = Math.max(2, from); k < cs.length; k++) {
    const a = cs[k - 2], c3 = cs[k];
    const min = SMC_FVG_MIN_ATR * atr[k];
    if (c3.l > a.h && c3.l - a.h >= min) out.push({ k3: k, t: c3.t, dir: 1, lo: a.h, hi: c3.l, filled: false });
    else if (a.l > c3.h && a.l - c3.h >= min) out.push({ k3: k, t: c3.t, dir: -1, lo: c3.h, hi: a.l, filled: false });
  }
  for (const g of out) {
    for (let q = g.k3 + 1; q < cs.length; q++) {
      if (g.dir > 0 ? cs[q].c < g.lo : cs[q].c > g.hi) {
        g.filled = true;
        break;
      }
    }
  }
  return out;
}

// 5. Order block: the last opposite candle before the impulse that produced the BOS / CHoCH. Zone = that candle's range.
// Impulse origin = the extreme between the broken swing and the break; the OB is the last opposite candle at or before that extreme (max 5 back).
// Invalid once a later candle CLOSES through the zone.
function smcObs(cs: Candle[], events: Ev[], from = 0): Ob[] {
  const out: Ob[] = [];
  for (const e of events) {
    if (e.k < from) continue;
    const up = e.dir > 0;
    let m = e.sw;
    for (let q = e.sw; q <= e.k; q++) if (up ? cs[q].l < cs[m].l : cs[q].h > cs[m].h) m = q;
    let j = -1;
    for (let q = m; q >= Math.max(0, m - 5); q--) {
      if (up ? cs[q].c < cs[q].o : cs[q].c > cs[q].o) {
        j = q;
        break;
      }
    }
    if (j < 0 || out.some((o) => o.j === j && o.dir === e.dir)) continue;
    const lo = cs[j].l, hi = cs[j].h;
    let dead = false;
    for (let q = j + 1; q < cs.length; q++) {
      if (up ? cs[q].c < lo : cs[q].c > hi) {
        dead = true;
        break;
      }
    }
    if (!dead) out.push({ j, k: e.k, dir: e.dir, lo, hi });
  }
  return out;
}

// 6. Liquidity pools known after candle L: equal highs / lows (swings within SMC_EQ_TOL*ATR that nobody has taken yet), previous UTC day high / low,
// completed Asia session high / low. A pool disappears once a later wick goes beyond it.
function smcPoolsAsOf(cs: Candle[], sw: Swing[], atr: number[], L: number): Pool[] {
  const out: Pool[] = [];
  if (L < 1 || L >= cs.length) return out;
  const tol = SMC_EQ_TOL * atr[L];
  const lo0 = Math.max(0, L - SMC_EQ_LOOK);
  const live = (s: Swing) => {
    for (let j = s.i + 1; j <= L; j++) if (s.type === "H" ? cs[j].h > s.p + tol : cs[j].l < s.p - tol) return false;
    return true;
  };
  for (const type of ["H", "L"] as const) {
    const ss = sw.filter((s) => s.type === type && s.i >= lo0 && s.i <= L - SMC_SWING_N && live(s));
    for (const s of ss) {
      const grp = ss.filter((x) => Math.abs(x.p - s.p) <= tol);
      if (grp.length < 2) continue;
      const level = type === "H" ? Math.max(...grp.map((x) => x.p)) : Math.min(...grp.map((x) => x.p));
      if (!out.some((o) => o.high === (type === "H") && o.kind.startsWith("EQ") && Math.abs(o.level - level) <= tol))
        out.push({ kind: type === "H" ? "EQH" : "EQL", high: type === "H", level });
    }
  }
  const tL = cs[L].t;
  const D = Math.floor(tL / DAY_MS) * DAY_MS;
  const range = (a: number, b: number) => {
    let h = -Infinity, l = Infinity, n = 0;
    for (let j = 0; j <= L; j++) {
      const x = cs[j];
      if (x.t >= a && x.t < b) {
        n++;
        if (x.h > h) h = x.h;
        if (x.l < l) l = x.l;
      }
    }
    return { h, l, n };
  };
  const taken = (from: number, high: boolean, lvl: number) => {
    for (let j = 0; j <= L; j++) if (cs[j].t >= from && (high ? cs[j].h > lvl : cs[j].l < lvl)) return true;
    return false;
  };
  const pd = range(D - DAY_MS, D);
  if (pd.n >= 100) {
    if (!taken(D, true, pd.h)) out.push({ kind: "PDH", high: true, level: pd.h });
    if (!taken(D, false, pd.l)) out.push({ kind: "PDL", high: false, level: pd.l });
  }
  let a0 = D + ASIA[0] * 60_000, a1 = D + ASIA[1] * 60_000;
  if (tL < a1) {
    a0 -= DAY_MS;
    a1 -= DAY_MS;
  } // today's session is still forming: use the last completed one
  const as = range(a0, a1);
  if (as.n >= Math.floor(0.6 * ((ASIA[1] - ASIA[0]) / CANDLE_MIN))) {
    if (!taken(a1, true, as.h)) out.push({ kind: "ASH", high: true, level: as.h });
    if (!taken(a1, false, as.l)) out.push({ kind: "ASL", high: false, level: as.l });
  }
  return out;
}

// Sweep = wick beyond a pool that existed before the candle AND the candle closes back inside. dir +1: lows swept (bullish), -1: highs swept.
function smcSweeps(cs: Candle[], sw: Swing[], atr: number[], from: number): Sweep[] {
  const out: Sweep[] = [];
  for (let k = Math.max(2, from); k < cs.length; k++) {
    const c = cs[k];
    for (const p of smcPoolsAsOf(cs, sw, atr, k - 1)) {
      if (p.high && c.h > p.level && c.c < p.level) out.push({ k, t: c.t, dir: -1, level: p.level, kind: p.kind, wick: c.h });
      else if (!p.high && c.l < p.level && c.c > p.level) out.push({ k, t: c.t, dir: 1, level: p.level, kind: p.kind, wick: c.l });
    }
  }
  return out;
}
const POOL_NAME: Record<Pool["kind"], string> = { EQH: "equal highs", EQL: "equal lows", PDH: "prev-day high", PDL: "prev-day low", ASH: "Asia high", ASL: "Asia low" };

// 7. Premium / discount: where price sits inside the range of the last swing leg (the most recent confirmed swing and the latest opposite swing that makes a valid range)
function smcRange(sw: Swing[]): { lo: number; hi: number } | null {
  if (!sw.length) return null;
  const s0 = sw[sw.length - 1];
  for (let i = sw.length - 2; i >= 0; i--) {
    const s = sw[i];
    if (s.type !== s0.type && (s0.type === "H" ? s.p < s0.p : s.p > s0.p)) return s0.type === "H" ? { lo: s.p, hi: s0.p } : { lo: s0.p, hi: s.p };
  }
  return null;
}
function smcZone(range: { lo: number; hi: number } | null, px: number): string {
  if (!range) return "";
  const pos = (px - range.lo) / (range.hi - range.lo);
  return Math.abs(pos - 0.5) <= SMC_PD_MID ? "mid" : pos < 0.5 ? "discount" : "premium";
}

// 8. QML (quasimodo). Bearish: pivots HH, HL, HH' (head) then a close below the HL. Entry zone = the first HH (left shoulder) +/- SMC_QML_Z*ATR,
// stop beyond the head. Bullish is the mirror (LL, LH, LL' then a close above the LH, entry at the first LL). Dead if price trades beyond the head.
function smcQml(cs: Candle[], sw: Swing[], atrNow: number): Qml[] {
  const zz: Swing[] = [];
  for (const s of [...sw].sort((a, b) => a.i - b.i || (a.type === "H" ? -1 : 1))) {
    const last = zz[zz.length - 1];
    if (last && last.type === s.type) {
      if (s.type === "H" ? s.p > last.p : s.p < last.p) zz[zz.length - 1] = s;
    } else zz.push(s);
  }
  const out: Qml[] = [];
  const n = cs.length;
  const z = SMC_QML_Z * atrNow;
  for (let t = 0; t + 4 < zz.length; t++) {
    const [p0, p1, pa, pb, pc] = [zz[t], zz[t + 1], zz[t + 2], zz[t + 3], zz[t + 4]];
    const bear = p0.type === "H" && pa.p > p0.p && pb.p > p1.p && pc.p > pa.p;
    const bull = p0.type === "L" && pa.p < p0.p && pb.p < p1.p && pc.p < pa.p;
    if (!bear && !bull) continue;
    let kb = -1;
    for (let k = pc.i + 1; k < n; k++) {
      if (bear ? cs[k].c < pb.p : cs[k].c > pb.p) {
        kb = k;
        break;
      }
    }
    if (kb < 0 || n - 1 - kb > SMC_QML_AGE || kb - pc.i > 60) continue;
    let dead = false;
    for (let k = pc.i + 1; k < n; k++) if (bear ? cs[k].h > pc.p : cs[k].l < pc.p) { dead = true; break; }
    if (dead) continue;
    out.push({ dir: bear ? -1 : 1, ia: pa.i, ib: pb.i, ic: pc.i, kb, shoulder: pa.p, neck: pb.p, head: pc.p, lo: pa.p - z, hi: pa.p + z });
  }
  return out;
}

// 15m / 1h bias: trend of BOS / CHoCH structure on candles aggregated from the 5m store (only buckets that are complete)
function smcBias(cs: Candle[], tfMin: number): string {
  if (cs.length < 10) return "";
  const ms = tfMin * 60_000;
  const endT = cs[cs.length - 1].t + CANDLE_MIN * 60_000;
  const agg: Candle[] = [];
  for (const c of cs) {
    const b = Math.floor(c.t / ms) * ms;
    const last = agg[agg.length - 1];
    if (last && last.t === b) {
      last.h = Math.max(last.h, c.h);
      last.l = Math.min(last.l, c.l);
      last.c = c.c;
    } else agg.push({ t: b, o: c.o, h: c.h, l: c.l, c: c.c });
  }
  while (agg.length && agg[agg.length - 1].t + ms > endT) agg.pop();
  if (agg.length < 2 * SMC_SWING_N + 3) return "";
  const t = smcStructure(agg, smcSwings(agg, SMC_SWING_N), SMC_SWING_N).trend;
  return t > 0 ? "up" : t < 0 ? "down" : "flat";
}

// Everything the flags and the new alerts need, computed once per closed candle from cs (last element = the alert candle)
function smcBuild(cs: Candle[]): SmcCtx {
  const n = cs.length;
  const atrA = smcAtrSeries(cs);
  const atr = atrA[n - 1];
  const sw = safe("swings", () => smcSwings(cs), [] as Swing[]);
  const st = det("struct") ? safe("structure", () => smcStructure(cs, sw), { events: [] as Ev[], trend: 0 }) : { events: [] as Ev[], trend: 0 };
  const from300 = Math.max(2, n - 300);
  const fvgAll = det("fvg") ? safe("fvg", () => smcFvgs(cs, atrA, from300), [] as Fvg[]) : [];
  const fvgs = fvgAll.filter((g) => !g.filled).slice(-SMC_KEEP);
  const obs = det("ob") ? safe("ob", () => smcObs(cs, st.events, Math.max(0, n - 300)).slice(-SMC_KEEP), [] as Ob[]) : [];
  const pools = det("liq") ? safe("pools", () => smcPoolsAsOf(cs, sw, atrA, n - 1), [] as Pool[]) : [];
  const sweeps = det("liq") ? safe("sweeps", () => smcSweeps(cs, sw, atrA, n - SMC_SWEEP_LOOK), [] as Sweep[]) : [];
  const qmls = det("qml") ? safe("qml", () => smcQml(cs, sw, atr), [] as Qml[]) : [];
  const range = det("pd") ? safe("range", () => smcRange(sw), null) : null;
  return {
    cs, n, t: cs[n - 1].t, atr, px: cs[n - 1].c, swings: sw, events: st.events, trend: st.trend,
    fvgAll, fvgs, obs, pools, sweeps, qmls, range,
    bias15: safe("bias15", () => smcBias(cs, 15), ""), bias1h: safe("bias1h", () => smcBias(cs, 60), ""),
  };
}

// The 7 flags for an alert in direction `side` seen on a candle spanning lo..hi (px = its close). "" = not computed (detector off / error).
function smcFlagsOf(ctx: SmcCtx, side: "BUY" | "SELL", t: number, lo: number, hi: number, px: number): SmcFlags {
  const d = side === "BUY" ? 1 : -1;
  const f: SmcFlags = { in_killzone: "", swept_liq: "", at_ob: "", in_fvg: "", zone: "", choch_recent: "", qml: "" };
  const recent = (k: number) => ctx.n - 1 - k <= SMC_RECENT;
  const run = (name: string, fn: () => void) => safe("flag " + name, fn, undefined);
  if (det("kz")) run("kz", () => (f.in_killzone = kzOf(t)));
  if (det("liq")) run("sweep", () => (f.swept_liq = ctx.sweeps.some((s) => s.dir === d && recent(s.k)) ? "1" : "0"));
  if (det("ob")) run("ob", () => (f.at_ob = ctx.obs.some((o) => o.dir === d && o.lo <= hi && o.hi >= lo) ? "1" : "0"));
  if (det("fvg")) run("fvg", () => (f.in_fvg = ctx.fvgs.some((g) => g.dir === d && g.k3 < ctx.n - 1 && g.lo <= hi && g.hi >= lo) ? "1" : "0"));
  if (det("pd")) run("pd", () => (f.zone = smcZone(ctx.range, px)));
  if (det("struct")) run("choch", () => (f.choch_recent = ctx.events.some((e) => e.kind === "CHOCH" && e.dir === d && recent(e.k)) ? "1" : "0"));
  if (det("qml")) run("qml", () => (f.qml = ctx.qmls.some((q) => q.dir === d && q.lo <= hi && q.hi >= lo) ? "1" : "0"));
  return f;
}

let smcLast: SmcCtx | null = null; // context of the latest 5m candle (used for the 1-minute early alerts)
function smcFlagsForItem(it: TrackItem): SmcFlags | undefined {
  if (!SMC_ON || !SMC_FLAGS_ON || !smcLast) return undefined;
  return safe("flags", () => smcFlagsOf(smcLast!, it.side, it.t, it.plan.entry, it.plan.entry, it.plan.entry), undefined);
}

// "SWEEP+CHoCH | NY KZ | discount | OB": one extra line under an alert. lead = the alert's own label (new types), then the flag parts.
function smcTag(f: SmcFlags | undefined, lead = ""): string {
  const parts: string[] = [];
  if (lead) parts.push(lead);
  if (f) {
    const sw = f.swept_liq === "1", ch = f.choch_recent === "1";
    const sc = sw && ch ? "SWEEP+CHoCH" : sw ? "SWEEP" : ch ? "CHoCH" : "";
    if (sc && sc !== lead) parts.push(sc);
    if (f.in_killzone === "london") parts.push("London KZ");
    else if (f.in_killzone === "ny") parts.push("NY KZ");
    if (f.zone) parts.push(f.zone);
    if (f.at_ob === "1") parts.push("OB");
    if (f.in_fvg === "1") parts.push("FVG");
    if (f.qml === "1" && lead !== "QML") parts.push("QML");
  }
  return parts.join(" | ");
}

// ---- new alert types -------------------------------------------------------
// Dedupe: the same zone never alerts twice; each type + direction waits SMC_COOLDOWN_MIN. Both survive restarts (kept in the tracker state file).
function smcAllowed(type: string, dir: number, key: string, t: number): boolean {
  const s = trackState.smcSent;
  return !s.some((x) => x.type === type && x.key === key) && !s.some((x) => x.type === type && x.dir === dir && t - x.t < SMC_COOLDOWN_MS);
}
function smcRemember(type: string, dir: number, key: string, t: number) {
  const s = trackState.smcSent;
  s.push({ type, dir, t, key });
  while (s.length && (t - s[0].t > 2 * DAY_MS || s.length > 300)) s.shift();
}

// Plan: stop given, TP = nearest opposite liquidity pool or 2R, whichever is NEARER; skipped when R:R < SMC_MIN_RR or the risk is too big
function smcPlan(ctx: SmcCtx, side: "BUY" | "SELL", entry: number, sl: number, trend: number | null): Plan | null {
  const buy = side === "BUY";
  const risk = buy ? entry - sl : sl - entry;
  if (!(risk > 0) || risk > SMC_MAX_RISK) return null;
  const twoR = buy ? entry + 2 * risk : entry - 2 * risk;
  const pools = ctx.pools.filter((p) => (buy ? p.high && p.level > entry : !p.high && p.level < entry)).map((p) => p.level);
  let tp = twoR;
  if (pools.length) {
    const near = buy ? Math.min(...pools) : Math.max(...pools);
    if (Math.abs(near - entry) < Math.abs(twoR - entry)) tp = near;
  }
  const rr = Math.abs(tp - entry) / risk;
  if (rr < SMC_MIN_RR) return null;
  const px = ctx.px;
  return { entry, sl, tp, risk, rr, trend: trend === null ? "na" : (buy ? px >= trend : px <= trend) ? "with" : "against" };
}

type SmcCand = { type: "sweep_choch" | "qml_retest" | "silver_bullet"; label: string; side: "BUY" | "SELL"; pattern: string; desc: string; level: number; plan: Plan; key: string; limit?: boolean };

function smcText(c: Candle, x: SmcCand, trend: number | null, tag: string): string {
  const p = x.plan;
  const buy = x.side === "BUY";
  return (
    `${sideHead(x.side)} setup ${SYMBOL} 5m, candle ${local(c.t)}\n` +
    `${x.pattern}\n` +
    `Entry ~${f1(p.entry)}${x.limit ? " (limit)" : ""} | SL ${f1(p.sl)} (${f1(p.risk)} pts) | TP ${f1(p.tp)} | R:R ${f1(p.rr)}` +
    (trend === null
      ? ""
      : (buy ? c.c >= trend : c.c <= trend)
        ? `\nTrend: ${buy ? "above" : "below"} EMA${EMA_PERIOD} ${f1(trend)} ✅ with trend`
        : `\n⚠ Against trend: ${buy ? "below" : "above"} EMA${EMA_PERIOD} ${f1(trend)}`) +
    (tag ? `\n${tag}` : "")
  );
}

// A. SWEEP_CHOCH: sweep inside a kill zone, CHoCH the other way within SMC_CHOCH_WIN candles, entry on the first retest of the FVG / OB that move created
// (an FVG belongs to the move when its middle candle is at or before the CHoCH candle, so its 3rd candle may close one candle later).
function smcDetectA(ctx: SmcCtx, trend: number | null): SmcCand | null {
  if (!det("liq") || !det("struct") || !det("kz")) return null;
  const { cs, n } = ctx;
  const k = n - 1, c = cs[k];
  for (const s of [...ctx.sweeps].sort((a, b) => b.k - a.k)) {
    const kz = kzOf(s.t);
    if (kz === "none") continue;
    const d = s.dir;
    const ch = ctx.events.filter((e) => e.kind === "CHOCH" && e.dir === d && e.k >= s.k && e.k <= s.k + SMC_CHOCH_WIN).sort((a, b) => a.k - b.k)[0];
    if (!ch || k <= ch.k || k - ch.k > SMC_RETEST_WIN) continue;
    const zones: { name: string; lo: number; hi: number; from: number }[] = [];
    for (const g of ctx.fvgAll) if (g.dir === d && !g.filled && g.k3 >= s.k && g.k3 - 1 <= ch.k && g.k3 < k) zones.push({ name: "FVG", lo: g.lo, hi: g.hi, from: Math.max(g.k3, ch.k) });
    for (const o of ctx.obs) if (o.dir === d && o.k === ch.k) zones.push({ name: "OB", lo: o.lo, hi: o.hi, from: ch.k });
    const hit = zones
      .filter((z) => {
        for (let q = z.from + 1; q < k; q++) if (d > 0 ? cs[q].l <= z.hi : cs[q].h >= z.lo) return false; // first retest only
        return d > 0 ? c.l <= z.hi && c.c >= z.lo : c.h >= z.lo && c.c <= z.hi;
      })
      .sort((a, b) => (d > 0 ? b.hi - a.hi : a.lo - b.lo))[0];
    if (!hit) continue;
    const side = d > 0 ? "BUY" : "SELL";
    const entry = d > 0 ? hit.hi : hit.lo;
    const sl = d > 0 ? s.wick - SMC_BUF * ctx.atr : s.wick + SMC_BUF * ctx.atr;
    const plan = smcPlan(ctx, side, entry, sl, trend);
    if (!plan) continue;
    const label = `${kz === "ny" ? "NY" : "London"} KZ`;
    return {
      type: "sweep_choch", label: "SWEEP+CHoCH", side, plan, level: (hit.lo + hit.hi) / 2, key: `A|${d}|${hit.name}|${hit.lo.toFixed(2)}-${hit.hi.toFixed(2)}`,
      pattern: `Sweep + CHoCH: ${POOL_NAME[s.kind]} ${f1(s.level)} swept (${label}), CHoCH ${d > 0 ? "up" : "down"} through ${f1(ch.level)}\nRetest of ${hit.name} ${f1(hit.lo)}-${f1(hit.hi)}`,
      desc: `Sweep+CHoCH ${POOL_NAME[s.kind]}, ${hit.name} retest ${f1(hit.lo)}-${f1(hit.hi)} | 1h ${ctx.bias1h || "na"}`,
    };
  }
  return null;
}

// B. QML_RETEST: price comes back to the left-shoulder zone of an active QML (first retest only), stop beyond the head.
function smcDetectB(ctx: SmcCtx, trend: number | null): SmcCand | null {
  if (!det("qml")) return null;
  const { cs, n } = ctx;
  const k = n - 1, c = cs[k];
  for (const q of [...ctx.qmls].sort((a, b) => b.kb - a.kb)) {
    const d = q.dir;
    if (k <= q.kb) continue;
    if (cs.slice(q.kb + 1, k).some((x) => (d < 0 ? x.h >= q.lo : x.l <= q.hi))) continue; // already retested
    const touch = d < 0 ? c.h >= q.lo && c.c <= q.hi && c.c < q.head : c.l <= q.hi && c.c >= q.lo && c.c > q.head;
    if (!touch) continue;
    const side = d < 0 ? "SELL" : "BUY";
    const entry = d < 0 ? q.lo : q.hi;
    const sl = d < 0 ? q.head + SMC_BUF * ctx.atr : q.head - SMC_BUF * ctx.atr;
    const plan = smcPlan(ctx, side, entry, sl, trend);
    if (!plan) continue;
    return {
      type: "qml_retest", label: "QML", side, plan, level: q.shoulder, key: `B|${d}|${cs[q.ia].t}`,
      pattern: `QML retest (${d < 0 ? "bearish" : "bullish"}): left shoulder ${f1(q.shoulder)}, head ${f1(q.head)}, structure broke ${f1(q.neck)}`,
      desc: `QML ${d < 0 ? "bearish" : "bullish"} retest ${f1(q.shoulder)} head ${f1(q.head)} | 1h ${ctx.bias1h || "na"}`,
    };
  }
  return null;
}

// C. SILVER_BULLET: inside the 08:00-09:00 / 13:00-14:00 UTC windows, the FIRST fair value gap after a liquidity sweep (gap direction = sweep direction).
// Entry = the gap's near edge (a resting limit order), stop beyond the gap.
function smcDetectC(ctx: SmcCtx, trend: number | null): SmcCand | null {
  if (!det("fvg") || !det("liq") || !det("kz")) return null;
  const { cs, n } = ctx;
  const k = n - 1, c = cs[k];
  const w = inWin(c.t, SB_WIN);
  if (!w) return null;
  const winStart = Math.floor(c.t / DAY_MS) * DAY_MS + w[0] * 60_000;
  for (const g of ctx.fvgAll.filter((x) => x.k3 === k)) {
    const d = g.dir;
    const sw = ctx.sweeps.filter((s) => s.dir === d && s.k <= k && (s.t >= winStart || k - s.k <= SMC_SB_LOOK)).sort((a, b) => b.k - a.k)[0];
    if (!sw) continue;
    if (ctx.fvgAll.some((x) => x.dir === d && x.k3 >= sw.k && x.k3 < k)) continue; // not the first gap after the sweep
    const side = d > 0 ? "BUY" : "SELL";
    const entry = d > 0 ? g.hi : g.lo;
    const sl = d > 0 ? g.lo - SMC_BUF * ctx.atr : g.hi + SMC_BUF * ctx.atr;
    const plan = smcPlan(ctx, side, entry, sl, trend);
    if (!plan) continue;
    const kz = kzOf(c.t);
    return {
      type: "silver_bullet", label: "SILVER BULLET", side, plan, level: (g.lo + g.hi) / 2, limit: true, key: `C|${d}|${g.lo.toFixed(2)}-${g.hi.toFixed(2)}`,
      pattern: `Silver Bullet (${kz === "ny" ? "NY" : "London"} KZ): ${POOL_NAME[sw.kind]} ${f1(sw.level)} swept, first FVG ${f1(g.lo)}-${f1(g.hi)}`,
      desc: `Silver Bullet ${POOL_NAME[sw.kind]} swept, FVG ${f1(g.lo)}-${f1(g.hi)} | 1h ${ctx.bias1h || "na"}`,
    };
  }
  return null;
}

function smcNewAlerts(ctx: SmcCtx, c: Candle, trend: number | null): { text: string; item: TrackItem }[] {
  const out: { text: string; item: TrackItem }[] = [];
  const fns: [string, () => SmcCand | null][] = [];
  if (SMC_TYPES.has("A")) fns.push(["A", () => smcDetectA(ctx, trend)]);
  if (SMC_TYPES.has("B")) fns.push(["B", () => smcDetectB(ctx, trend)]);
  if (SMC_TYPES.has("C")) fns.push(["C", () => smcDetectC(ctx, trend)]);
  for (const [name, fn] of fns) {
    const x = safe("type " + name, fn, null);
    if (!x) continue;
    const dir = x.side === "BUY" ? 1 : -1;
    if (!smcAllowed(x.type, dir, x.key, c.t)) continue;
    smcRemember(x.type, dir, x.key, c.t);
    const flags = SMC_FLAGS_ON ? safe("flags", () => smcFlagsOf(ctx, x.side, c.t, c.l, c.h, c.c), undefined) : undefined;
    const text = smcText(c, x, trend, smcTag(flags, x.label));
    out.push({ text, item: { type: x.type, side: x.side, desc: x.desc, level: x.level, plan: x.plan, t: c.t, flags, limit: x.limit } });
  }
  return out;
}

// ---- rolling candle store + the one hook called from handleCandle ------------
let smcStore: Candle[] = [];
function smcMerge(add: Candle[]) {
  const m = new Map<number, Candle>(smcStore.map((x) => [x.t, x]));
  for (const x of add) m.set(x.t, x);
  smcStore = [...m.values()].sort((a, b) => a.t - b.t).slice(-1500);
}
async function smcInit() {
  if (!SMC_ON) return;
  try {
    smcMerge(await fetchClosed(SMC_HIST));
    console.log(`SMC history: ${smcStore.length} candles`);
  } catch (e) {
    console.log("SMC history fetch failed, building it from live candles:", scrub(e));
  }
}
function smcStatusText(): string {
  if (!SMC_ON) return "SMC: off";
  return `SMC: on (flags ${SMC_FLAGS_ON ? "on" : "off"}, types ${[...SMC_TYPES].join(",") || "none"})`;
}

function smcMsgSide(m: string): "BUY" | "SELL" | null {
  const h = stripTags(m); // v9.5: the headline now has bold full-width BUY / SELL
  return /^🟢+ (BUY|ＢＵＹ)/u.test(h) || h.startsWith("⬆") ? "BUY" : /^🔴+ (SELL|ＳＥＬＬ)/u.test(h) || h.startsWith("⬇") ? "SELL" : null;
}

// Called once per new closed 5m candle with the messages evaluate() produced. Returns the same messages (a tag line appended to each) plus any new-type alerts;
// pushes the matching tracker items into `track`. On any error the original messages come back untouched.
function smcOnCandle(candles: Candle[], i: number, msgs: string[], track: TrackItem[], blocked?: TrackItem[]): string[] {
  if (!SMC_ON) return msgs;
  try {
    const c = candles[i];
    smcMerge(candles.slice(0, i + 1));
    const cs = smcStore.filter((x) => x.t <= c.t);
    if (!cs.length || cs[cs.length - 1].t !== c.t || cs.length < 20) return msgs;
    const ctx = smcBuild(cs);
    smcLast = ctx;
    const trend = ema(candles.slice(0, i + 1), EMA_PERIOD);
    let out = msgs;
    if (SMC_FLAGS_ON) {
      for (const it of track) it.flags = safe("flags", () => smcFlagsOf(ctx, it.side, c.t, c.l, c.h, c.c), undefined);
      out = msgs.map((m) => {
        const side = smcMsgSide(m);
        if (!side) return m;
        const tag = smcTag(safe("flags", () => smcFlagsOf(ctx, side, c.t, c.l, c.h, c.c), undefined));
        return tag ? `${m}\n${tag}` : m;
      });
    }
    const extra = smcNewAlerts(ctx, c, trend);
    for (const x of extra) {
      let text = x.text;
      if (blocked) {
        const g = gateCheck(x.item, track); // v9.2 trade gate (new SMC types are never a 5m break, so no "confirm" here)
        if (g.verdict === "block") {
          gateBlock(x.item, g, blocked);
          continue;
        }
        text = withNote(text, g, x.item);
        const nv = newsGate(x.item);
        if (nv) {
          newsShadow(x.item, blocked);
          out = [...out, `${nv}\n\n${x.text}`];
          continue;
        }
      }
      out = [...out, text];
      track.push(x.item);
    }
    console.log(`SMC ${local(c.t)} kz=${kzOf(c.t)} atr=${f1(ctx.atr)} zone=${smcZone(ctx.range, c.c) || "-"} bias15=${ctx.bias15 || "-"} bias1h=${ctx.bias1h || "-"} fvg=${ctx.fvgs.length} ob=${ctx.obs.length} pools=${ctx.pools.length} sweeps=${ctx.sweeps.length} qml=${ctx.qmls.length} new=${extra.length}`);
    return out;
  } catch (e) {
    smcLog("onCandle", e);
    return msgs;
  }
}

// ---- scorecard additions (appended below the v8.2 scorecard, which is unchanged) ----
const smcAcc = (rows: string[][]) => {
  const s = stat(rows);
  return s.n ? `${s.n} | ${Math.round((100 * s.w) / s.n)}% | ${sg(s.r / s.n)}R | ${sg(s.r)}R` : "0";
};
function smcSummaryText(all: string[][], rows: string[][]): string {
  if (!SMC_ON) return "";
  try {
    const types: [string, string][] = [["sweep_choch", "SWEEP_CHOCH"], ["qml_retest", "QML_RETEST"], ["silver_bullet", "SILVER_BULLET"]];
    const hasFlags = all.some((r) => r.slice(22).some((x) => x !== undefined && x !== ""));
    const hasTypes = all.some((r) => types.some(([k]) => r[2] === k));
    if (!hasFlags && !hasTypes) return "";
    const out: string[] = ["", "🧠 SMC scorecard (n | win | avg net R | total R)"];
    out.push(`New types today: ${types.map(([k, l]) => `${l} ${fmtStat(stat(rows.filter((r) => r[2] === k)))}`).join(" | ")}`);
    out.push("New types, all time:");
    for (const [k, l] of types) out.push(`  ${l}: ${smcAcc(all.filter((r) => r[2] === k))}`);
    if (hasFlags) {
      out.push("Flags, all time (alerts with flags only):");
      const col = (i: number, v: string) => all.filter((r) => r[i] === v);
      for (const [i, name] of [[23, "swept_liq"], [24, "at_ob"], [25, "in_fvg"], [27, "choch_recent"], [28, "qml"]] as [number, string][])
        out.push(`  ${name}: with ${smcAcc(col(i, "1"))} || without ${smcAcc(col(i, "0"))}`);
      out.push(`  in_killzone: london ${smcAcc(col(22, "london"))} || ny ${smcAcc(col(22, "ny"))} || none ${smcAcc(col(22, "none"))}`);
      out.push(`  zone: discount ${smcAcc(col(26, "discount"))} || premium ${smcAcc(col(26, "premium"))} || mid ${smcAcc(col(26, "mid"))}`);
    }
    return out.join("\n");
  } catch (e) {
    smcLog("scorecard", e);
    return "";
  }
}

// One new closed candle: follow earlier alerts with it first, then look for new alerts and start following them. Returns the alert texts.
// ---- v9.6 news bias: ForexFactory weekly calendar (high-impact USD only). The feed has time, forecast and previous, not the actual
// figure, so the market's own 15-minute reaction is used as the outcome.
const NEWS_ON = (Bun.env.NEWS_BIAS ?? "1") !== "0";
const NEWS_URL = Bun.env.NEWS_URL ?? "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const NEWS_PRE_MIN = 15; // heads-up this many minutes before the release
const NEWS_SET_MIN = 15; // the bias is read from the move this many minutes after the release
const NEWS_HOLD_MIN = Math.max(NEWS_SET_MIN + 5, Number(Bun.env.NEWS_HOLD_MIN ?? "120") || 120); // bias window, minutes after the release
const NEWS_MIN_MOVE = Number(Bun.env.NEWS_MIN_MOVE ?? "5") || 5; // pts the reaction must move to set a bias
const NEWS_REFRESH_MS = 3600_000;
type NewsEv = { t: number; name: string; lines: string[]; warned?: boolean; set?: boolean; bias?: number; pre?: number; cleared?: boolean; ended?: boolean };
const newsEvents = new Map<number, NewsEv>();
let newsFetched = 0;

async function newsRefresh() {
  if (!NEWS_ON || Date.now() - newsFetched < NEWS_REFRESH_MS) return;
  newsFetched = Date.now();
  try {
    const r = await fetch(NEWS_URL, { headers: { "User-Agent": "Mozilla/5.0 (gold-alert-bot)" }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rows = (await r.json()) as { title?: string; country?: string; date?: string; impact?: string; forecast?: string; previous?: string }[];
    const fresh = new Map<number, { titles: string[]; lines: string[] }>();
    for (const x of Array.isArray(rows) ? rows : []) {
      if (x.country !== "USD" || x.impact !== "High" || !x.date || !x.title) continue;
      const t = Date.parse(x.date);
      if (!Number.isFinite(t)) continue;
      const fc = [x.forecast ? `forecast ${x.forecast}` : "", x.previous ? `previous ${x.previous}` : ""].filter(Boolean).join(", ");
      const g = fresh.get(t) ?? { titles: [], lines: [] };
      g.titles.push(x.title);
      g.lines.push(`${x.title}${fc ? ` (${fc})` : ""}`);
      fresh.set(t, g);
    }
    for (const [t, g] of fresh) {
      const name = g.titles.length > 1 ? `${g.titles[0]} +${g.titles.length - 1} more` : g.titles[0];
      const e = newsEvents.get(t);
      if (e) Object.assign(e, { name, lines: g.lines });
      else newsEvents.set(t, { t, name, lines: g.lines });
    }
    for (const t of [...newsEvents.keys()]) if (t < Date.now() - 86400_000) newsEvents.delete(t);
    console.log(`NEWS high-impact USD this week: ${[...fresh].map(([t, g]) => `${local(t)} ${new Date(t).toISOString().slice(5, 10)} ${g.titles[0]}`).join(" | ") || "none"}`);
  } catch (e) {
    console.log("NEWS calendar fetch failed (retry in 10 min):", scrub(e));
    newsFetched = Date.now() - NEWS_REFRESH_MS + 600_000;
  }
}

type NewsState = { kind: "spike"; name: string; setAt: number } | { kind: "bias"; name: string; bias: number; until: number };
// t = candle start; the candle's close time decides
function newsState(t: number): NewsState | null {
  if (!NEWS_ON) return null;
  const close = t + CANDLE_MIN * 60_000;
  for (const e of newsEvents.values()) {
    const setAt = e.t + NEWS_SET_MIN * 60_000;
    const until = e.t + NEWS_HOLD_MIN * 60_000;
    if (close >= e.t && close < setAt) return { kind: "spike", name: e.name, setAt };
    if (e.set && e.bias && !e.cleared && close >= setAt && close < until) return { kind: "bias", name: e.name, bias: e.bias, until };
  }
  return null;
}
function newsBonus(side: "BUY" | "SELL", t: number): number {
  const st = newsState(t);
  return st && st.kind === "bias" && st.bias === (side === "BUY" ? 1 : -1) ? 1 : 0;
}
// null = trade as normal; otherwise the "note only" line that goes on top of the alert
function newsGate(it: TrackItem): string | null {
  const st = newsState(it.t);
  if (!st) return null;
  if (st.kind === "spike") return `📰 ${B("NOTE ONLY, NOT A TRADE")}: big USD news (${st.name}) just came out. The news bias is set at ${B(local(st.setAt))} Dubai.`;
  if (st.bias !== (it.side === "BUY" ? 1 : -1)) return `📰 ${B("NOTE ONLY, NOT A TRADE")}: this ${it.side} is against the news bias (${st.bias > 0 ? "BUY" : "SELL"} until ${B(local(st.until))} Dubai).`;
  return null;
}
function newsShadow(it: TrackItem, blocked: TrackItem[]) {
  console.log(`NEWS NOTE ${it.type} ${it.side} ${f1(it.level)} entry ${f1(it.plan.entry)}`);
  it.shadow = true;
  it.desc = `[news] ${it.desc}`;
  blocked.push(it);
}
// heads-up, bias set / cancelled / over: runs on every closed 5m candle, before the alerts of that candle
function newsOnCandle(candles: Candle[], i: number): string[] {
  if (!NEWS_ON) return [];
  const c = candles[i];
  const close = c.t + CANDLE_MIN * 60_000;
  const msgs: string[] = [];
  for (const e of newsEvents.values()) {
    const mins = Math.round((e.t - close) / 60_000);
    const setAt = e.t + NEWS_SET_MIN * 60_000;
    const until = e.t + NEWS_HOLD_MIN * 60_000;
    if (!e.warned && mins > 0 && mins <= NEWS_PRE_MIN) {
      e.warned = true;
      msgs.push(
        [
          `📰 ${B("HIGH-IMPACT USD NEWS")} in ${B(`${mins} min`)} (${B(local(e.t))} Dubai)`,
          ...e.lines.map((l) => `• ${l}`),
          "",
          "Expect sharp spikes both ways. Alerts in the first 15 min after the release are notes only; then the bot sets a news bias from how gold reacts.",
        ].join("\n"),
      );
    }
    if (!e.set && close >= setAt && close < until) {
      e.set = true;
      let before: Candle | undefined;
      for (let k = i; k >= 0; k--) if (candles[k].t + CANDLE_MIN * 60_000 <= e.t) { before = candles[k]; break; }
      if (!before) { e.bias = 0; continue; }
      e.pre = before.c;
      const move = c.c - before.c;
      const after = Math.round((close - e.t) / 60_000);
      e.bias = Math.abs(move) >= NEWS_MIN_MOVE ? (move > 0 ? 1 : -1) : 0;
      console.log(`NEWS BIAS ${e.name}: ${f1(before.c)} -> ${f1(c.c)} (${f1(move)}) = ${e.bias}`);
      if (e.bias)
        msgs.push(
          [
            `📰 ${B(`NEWS BIAS: ${e.bias > 0 ? "BUY" : "SELL"}`)} — GOLD (${SYMBOL})`,
            `After ${e.name}, gold ${e.bias > 0 ? "rose" : "fell"} ${B(f1(Math.abs(move)))} pts in ${after} min (${B(f1(before.c))} → ${B(f1(c.c))}).`,
            "",
            `Until ${B(local(until))} Dubai: ${e.bias > 0 ? "BUY" : "SELL"} setups come as trades, ${e.bias > 0 ? "SELL" : "BUY"} setups as notes only.`,
            `Cancelled if gold closes back ${e.bias > 0 ? "below" : "above"} ${B(f1(before.c))}.`,
          ].join("\n"),
        );
      else msgs.push(`📰 No clear reaction to ${e.name}: gold moved ${B(f1(move))} pts in ${after} min. No news bias, alerts are back to normal.`);
    } else if (e.set && e.bias && !e.cleared && !e.ended && e.pre !== undefined && close < until && (e.bias > 0 ? c.c < e.pre : c.c > e.pre)) {
      e.cleared = true;
      msgs.push(`📰 News bias ${B("CANCELLED")}: gold closed back ${e.bias > 0 ? "below" : "above"} ${B(f1(e.pre))}, the pre-news price. Alerts are back to normal.`);
    } else if (e.set && e.bias && !e.cleared && !e.ended && close >= until) {
      e.ended = true;
      msgs.push(`📰 News window over (${e.name}). Alerts are back to normal.`);
    }
  }
  return msgs;
}

// v9.7 shadow tags, written to the CSV description column only (never shown in Telegram):
//   ext = how far price is from the 5m EMA50, mv4h = move over the last 4 hours, both signed so + means "already stretched in the trade's direction";
//   atr / stp = 5m ATR14 and the stop size in ATR; rr0 = reward:risk before the 1.5R cap; fl = stop was widened to the floor; cb = circuit breaker would have muted it
function cbActive(t: number): boolean {
  const s = trackState.stops ?? [];
  if (s.length < CB_N) return false;
  const step = CANDLE_MIN * 60_000;
  const last = s[s.length - 1];
  const first = s[s.length - CB_N];
  const now = t + step;
  return last - first <= CB_WIN * step && now >= last && now - last < CB_MUTE * step;
}
function shadowTags(it: TrackItem, candles: Candle[], i: number): string {
  try {
    const c = candles[i];
    const dir = it.side === "BUY" ? 1 : -1;
    const sg = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(1);
    const parts: string[] = [];
    const e = ema(candles.slice(0, i + 1), EMA_PERIOD);
    if (e !== null) parts.push(`ext=${sg((c.c - e) * dir)}`);
    if (i >= 48) parts.push(`mv4h=${sg((c.c - candles[i - 48].c) * dir)}`);
    const atrS = smcAtrSeries(candles.slice(Math.max(0, i - 29), i + 1), 14);
    const atr = atrS[atrS.length - 1];
    if (Number.isFinite(atr) && atr > 0) parts.push(`atr=${atr.toFixed(1)}`, `stp=${(it.plan.risk / atr).toFixed(2)}`);
    if (it.plan.rr0 !== undefined) parts.push(`rr0=${it.plan.rr0.toFixed(1)}`);
    if (it.plan.floored) parts.push("fl");
    if (cbActive(it.t)) parts.push("cb");
    return `{${parts.join(" ")}}`;
  } catch {
    return "";
  }
}

async function handleCandle(candles: Candle[], i: number, levels: number[], manual: number[]): Promise<string[]> {
  const c = candles[i];
  console.log(`CANDLE ${local(c.t)} o=${c.o} h=${c.h} l=${c.l} c=${c.c}`); // reference only, never sent to Telegram
  await newsRefresh(); // v9.6 (hourly, never throws)
  for (const m of newsOnCandle(candles, i)) await notify(m);
  const done = trackResolve(c);
  biasFeed(candles.slice(0, i + 1)); // v9.11 day bias source
  const track: TrackItem[] = [];
  const blocked: TrackItem[] = []; // v9.2: alerts the trade gate stopped (followed silently for alert_log_blocked.csv)
  const gate = GATE_ON ? blocked : undefined;
  let msgs = evaluate(candles.slice(0, i + 1), levels, manual, sentState, track, gate);
  msgs = smcOnCandle(candles, i, msgs, track, gate); // v8.3: flags + tag line on existing alerts, new alert types. Never throws.
  for (const it of [...track, ...blocked]) if (!it.tags) it.tags = shadowTags(it, candles, i); // v9.7 shadow tags (CSV only)
  const nOpen = trackOpen.length;
  trackAdd(track, c.t + CANDLE_MIN * 60_000);
  for (const a of trackOpen.slice(nOpen)) if (!a.shadow && a.plan) void tradeOffer({ id: a.id, type: a.type, side: a.side, desc: a.desc, level: a.level, t: a.t, limit: a.limit, plan: { entry: a.plan.entry, sl: a.plan.sl, tp: a.plan.tp, risk: a.plan.risk, rr: a.plan.rr, score: a.plan.score } }); // v9.8: private one-tap trade offer (demo), never blocks alerts
  trackAdd(blocked, c.t + CANDLE_MIN * 60_000);
  for (const e of takeTrackEvents()) await notify(eventText(e)); // v9.3: +1R reached / back at breakeven
  if (RESULT_ALERTS || TRACK_NOTIFY) for (const d of done) if (!d.a.shadow) await notify(resultText(d), RESULT_ALERTS); // v9.3: TP / SL hit to the group
  return msgs;
}

let allLevels: number[] = []; // manual + auto levels from the last 5m poll (targets for early alerts)
let last5Trend: number | null = null;
let last5Close = 0; // latest price seen by either loop (gates the 1m polling)
let earlyStarted = false;
let earlyUsed = 0;
let earlyDay = "";
let earlyCapNotified = false;
const earlySent = new Map<string, number>();

// Every minute while price is near one of your levels (and the feed is Exness): check the last closed 1m candle for a level break
async function earlyLoop() {
  if (!EARLY_ON || !MA_TOKEN || !MA_ACCOUNT || earlyStarted) return;
  earlyStarted = true;
  for (;;) {
    await sleep((60 - ((Date.now() / 1000) % 60) + 15) * 1000);
    try {
      if (source !== "Exness (MetaApi)" || !last5Close) continue;
      if (marketClosedAt(Date.now() - 60_000)) continue; // gold is shut: no 1-minute polling (saves MetaApi credits)
      const manual = activeManual();
      if (!manual.some((L) => Math.abs(last5Close - L) <= EARLY_NEAR)) continue;
      const day = new Date().toISOString().slice(0, 10);
      if (day !== earlyDay) {
        earlyDay = day;
        earlyUsed = 0;
        earlyCapNotified = false;
      }
      if (earlyUsed >= EARLY_MAX_PER_DAY) {
        if (!earlyCapNotified) {
          earlyCapNotified = true;
          await notify(`⏸ Early 1m alerts paused for today: the daily cap of ${EARLY_MAX_PER_DAY} 1-minute checks is reached. 5m alerts continue. Resets at 00:00 UTC (04:00 Dubai). Raise EARLY_MAX_PER_DAY on Railway to allow more.`, false);
        }
        continue;
      }
      earlyUsed++;
      const rows = (await fetchMetaApi(60, "1m")).filter((x) => x.t + 60_000 <= Date.now());
      if (rows.length < 3) continue;
      last5Close = rows[rows.length - 1].c;
      for (const e of earlyBreaks(rows, manual)) {
        const key = `${e.L}|${e.dir}`;
        if (Date.now() - (earlySent.get(key) ?? 0) < EARLY_COOLDOWN_MIN * 60_000) continue;
        earlySent.set(key, Date.now());
        const card = breakCard("1m", e.dir, e.L, e.c, allLevels.length ? allLevels : manual, last5Trend);
        const ep = card.plan;
        let text = card.text;
        if (ep) {
          const step = CANDLE_MIN * 60_000;
          const it: TrackItem = { type: "early1m", side: e.dir > 0 ? "BUY" : "SELL", desc: `1m close ${e.dir > 0 ? "above" : "below"} ${f1(e.L)}`, level: e.L, plan: ep, t: e.c.t };
          const from = Math.ceil((e.c.t + 60_000) / step) * step;
          const g = gateCheck(it); // v9.2 trade gate, decided before the message goes out
          if (g.verdict === "block") {
            const b: TrackItem[] = [];
            gateBlock(it, g, b);
            trackAdd(b, from);
            continue;
          }
          trackAdd([it], from);
          text = withNote(text, g, it);
        }
        await notify(text);
      }
    } catch (e) {
      console.log("Early check failed:", scrub(e));
      await sleep(120_000);
    }
  }
}

async function main() {
  const missing = ["TWELVEDATA_API_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"].filter((k) => !Bun.env[k]);
  if (missing.length) {
    console.log(`Waiting: set these variables on the service, then it redeploys: ${missing.join(", ")}`);
    await sleep(24 * 3600_000);
    return;
  }
  let candles: Candle[] = [];
  for (;;) {
    try {
      candles = await fetchClosed();
      if (!candles.length) throw new Error("no open-market candles returned");
      break;
    } catch (e) {
      console.log("Start fetch failed, retrying in 60s:", scrub(e));
      await sleep(60_000);
    }
  }
  let lastT = candles[candles.length - 1].t;
  last5Close = candles[candles.length - 1].c;
  last5Trend = ema(candles, EMA_PERIOD);
  const manual0 = loadLevels();
  sentState.length = 0;
  sentState.push(...replaySent(candles, [...manual0, ...autoLevels(candles, manual0)].sort((a, b) => a - b), manual0)); // seed the cooldown memory
  trackLoad();
  await smcInit(); // v8.3: one larger history fetch for the SMC store (previous-day / Asia levels need > 1 day)
  biasFeed(candles); // v9.11 day bias source (SMC history + the fetched candles)
  for (const c of candles) trackResolve(c); // alerts left open by a restart are followed with the candles fetched now
  takeTrackEvents(); // v9.3: what happened while the bot was down is logged, not announced
  for (const c of candles.slice(-36)) console.log(`CANDLE ${local(c.t)} o=${c.o} h=${c.h} l=${c.l} c=${c.c}`);
  await newsRefresh();
  await notify(`Bot v9.14 started on Railway: ${SYMBOL} ${INTERVAL}. Data: ${source}. Market-hours guard: ${MKT_GUARD ? "on" : "off"}${MKT_GUARD && holidayAt(Date.now()) ? ` (market closed: ${holidayAt(Date.now())!.name}; alerts resume ${dubai(holidayAt(Date.now())!.to)} Dubai)` : ""}. Trade gate: ${GATE_ON ? `on (5m confirms merged, no opposite side while a trade is open, level lock ${GATE_LOCK_N} candles, same side ${GATE_SAME_SIDE ? "blocked" : "add-on note"})` : "off"}. Your levels ${activeManual().join(", ")} (${DYN_LEVELS ? "incl. daily high/low" : "daily levels off"}) + auto levels. Early 1m alerts: ${EARLY_ON ? "on" : "off"}. Alert tracker: ${TRACK_ON ? "on" : "off"}. Result alerts: ${RESULT_ALERTS ? "on" : "off"}. +${BE_R}R breakeven alert: ${BE_ALERT ? "on" : "off"}. ${smcStatusText()}. Candle-close alerts: ${HTF_ON ? HTF_USE.map((f) => f.tf).join("/") : "off"}. 5m breaks: ${BREAK_TRADES ? "trades" : "notes only"}. Setup stop: ATR x${ATR_SL_K}, floor ${STOP_FLOOR_K}xATR; target cap ${TP_CAP_R ? TP_CAP_R + "R" : "off"}. Fib/liquidity targets: ${FIB_ON ? "watch only" : "off"}. Day bias: ${DAY_BIAS_ON ? `watch only (band max(${DAY_BIAS_MIN} pts, ${DAY_BIAS_K}x 1h ATR))` : "off"}. News bias: ${NEWS_ON ? `on (${newsEvents.size} high-impact USD slots this week)` : "off"}. Last close ${f1(candles[candles.length - 1].c)}`);
  const hol = MKT_GUARD ? holidayAt(Date.now()) : undefined;
  if (hol) console.log(`HOLIDAY ${hol.name}: gold is shut, alerts resume ${dubai(hol.to)} Dubai`);
  void tradeInit().catch((e) => console.log("tradeInit:", scrub(e)));
  // v9.8.1: copy the CSV logs and the demo account's broker deals into the Neon archive (off unless ARCHIVE_DB_URL is set)
  archiveStart([{ kind: "gold_alert", path: TRACK_FILE, idCols: [0], tsCol: 1 }, { kind: "gold_alert_blocked", path: TRACK_BLOCKED_FILE, idCols: [0], tsCol: 1 }, { kind: "gold_fib", path: FIB_FILE, idCols: [0], tsCol: 5 }, { kind: "gold_button", path: (existsSync("/data") ? "/data/" : "") + "trade_log.csv", idCols: [0, 1], tsCol: 0 }]);
  void earlyLoop();
  liveStart({ tgToken: TG_TOKEN, chat: Bun.env.LIVE_CHAT_ID || TG_GROUP || TG_CHAT, maToken: MA_TOKEN, account: MA_ACCOUNT, region: MA_REGION, symbol: () => maSymbol || MA_SYMBOLS[0], closed: marketClosedAt, holiday: (t) => holidayAt(t)?.name, scrub });
  void swingFeed(candles, marketClosedAt, privateSend);
  let fails = 0;
  let quiet = 0;
  let dayFired = 0;
  const step = CANDLE_MIN * 60_000;
  for (;;) {
    await sleepToNextClose();
    // v9.1: market shut (the 5m candle that just closed opened in the weekend break) -> no fetching, no status, no alerts.
    // The one exception is Friday's DAILY candle-close message at 00:00 UTC Saturday, which is real data.
    const justClosedOpen = Math.floor(Date.now() / step) * step - step;
    if (marketClosedAt(justClosedOpen)) {
      const dayT = Math.floor(Date.now() / 86_400_000) * 86_400_000;
      if (dayT > dayFired) {
        dayFired = dayT;
        if (!marketClosedAt(dayT - 86_400_000 + 1)) {
          const m = await htfAlert(dayT, Date.now(), "1d").catch(() => null);
          if (m) await notify(m);
        }
      }
      await trackSummary();
      continue;
    }
    try {
      candles = await fetchClosed();
      if (!candles.length) continue;
      fails = 0;
    } catch (e) {
      fails++;
      console.log("Data error:", scrub(e));
      if (fails === 3) await notify("⚠ Bot can't fetch data (3 failures in a row). Check the Twelve Data key/limits.", false);
      continue;
    }
    void swingFeed(candles, marketClosedAt, privateSend);
    last5Close = candles[candles.length - 1].c;
    last5Trend = ema(candles, EMA_PERIOD);
    const manual = activeManual();
    const levels = [...manual, ...autoLevels(candles, manual)].sort((a, b) => a - b);
    allLevels = levels;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      if (c.t > lastT) {
        const msgs = await handleCandle(candles, i, levels, manual);
        if (msgs.length) {
          await notify(msgs.join("\n\n──────────\n\n"));
          quiet = 0;
        } else if (STATUS_EVERY && i === candles.length - 1) { // v9.1: status line only for the newest candle (no flood after an outage)
          quiet++;
          if (quiet >= STATUS_EVERY) {
            await notify(statusText(c, levels), false);
            quiet = 0;
          }
        }
        const htf = await htfAlert(c.t + CANDLE_MIN * 60_000);
        if (htf) await notify(htf);
        lastT = c.t;
      }
    }
    await trackSummary();
  }
}

export { notify, sendTo, activeManual, dynLevels, shadowTags, cbActive, loadLevels, newsEvents, newsOnCandle, newsGate, newsState, planScore, sideHead, sideBig, smcMsgSide, setupText, smcText, levelLines, takeTrackEvents, eventText, resultText, beResult, bePlanText, V90_HEAD, V93_HEAD, V911_HEAD, fibInfo, fibStep, fibCols, fibFollowStep, FIB_FILE, fibSummaryText, dayBiasAt, dayBiasLine, dayStartOf, biasFeed, gateCheck, gateBlock, confirmText, isReversal, realOpen, gateSummaryText, TRACK_BLOCKED_FILE, marketClosedAt, holidayAt, parseClosures, slotsFor, openOnly, htfAlert, htfText, toHtml, stripTags, handleCandle, trackAdd, trackResolve, trackLoad, trackSave, trackSummary, stepAlert, csvRow, summaryText, trackOpen, trackState, TRACK_FILE, breakPlanData, replaySent, onCooldown, findDouble, breakCard, evaluate, patterns, statusText, findRetest, findFvg, ema, fetchClosed, breakAt, earlyBreaks, autoLevels, smcAtrSeries, smcSwings, smcStructure, smcFvgs, smcObs, smcPoolsAsOf, smcSweeps, smcRange, smcZone, smcQml, smcBias, smcBuild, smcFlagsOf, smcTag, smcOnCandle, smcNewAlerts, smcSummaryText, smcMerge, smcStatusText, kzOf, inWin, parseWins, migrateCsv, pendStep, TRACK_HEAD, OLD_HEAD, OLD_HEAD21, smcLast, smcDetectA, smcDetectB, smcDetectC, smcPlan, smcAllowed, smcRemember };

if (import.meta.main) {
  for (;;) {
    try {
      await main();
    } catch (e) {
      console.log("Crash, restarting in 30s:", scrub(e));
      await sleep(30_000);
    }
  }
}
