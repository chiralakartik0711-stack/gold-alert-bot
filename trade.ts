// v9.8: "Place trade" button. Each accepted alert is also offered, as a private Telegram message with a button, through a SEPARATE Telegram bot.
// One tap sends the order (market, or limit for resting entries) to a MetaApi DEMO account with the plan's stop and target.
// Off unless all of TRADE_BOT_TOKEN, TRADE_CHAT_ID, TRADE_ACCOUNT_ID are set. Refuses any account that is not a demo (unless ALLOW_REAL=1, never set by default).
// Env: TRADE_BOT_TOKEN, TRADE_CHAT_ID (your private chat id; only taps from it are accepted), TRADE_ACCOUNT_ID (MetaApi id of the DEMO account),
//      TRADE_REGION (default METAAPI_REGION), TRADE_SYMBOLS (default XAUUSDm,XAUUSD), TRADE_RISK_PCT (0.5), TRADE_MAX_LOT (1), TRADE_OFFER_MIN (15),
//      TRADE_MAX_SLIP_R (0.4: refuse if price is already this many R away from the planned entry), TRADE_MAX_OPEN (5 positions from this button)
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { maNote, maPausedUntil, maPauseMsg } from "./maguard";

export type OfferItem = { id: string; type: string; side: "BUY" | "SELL"; desc: string; level: number; t: number; limit?: boolean; plan: { entry: number; sl: number; tp: number; risk: number; rr: number; score?: number } };

const env = (k: string, d = "") => (Bun.env[k] ?? d).trim();
const TOKEN = env("TRADE_BOT_TOKEN"), CHAT = env("TRADE_CHAT_ID"), ACC = env("TRADE_ACCOUNT_ID"), MA_TOKEN = env("METAAPI_TOKEN");
const REGION = env("TRADE_REGION") || env("METAAPI_REGION", "london");
const SYMS = env("TRADE_SYMBOLS", "XAUUSDm,XAUUSD").split(",").map((x) => x.trim()).filter(Boolean);
const RISK_PCT = Math.min(2, Math.max(0.05, Number(env("TRADE_RISK_PCT", "0.5")) || 0.5));
const MAX_LOT = Number(env("TRADE_MAX_LOT", "1")) || 1;
const OFFER_MIN = Number(env("TRADE_OFFER_MIN", "15")) || 15;
const MAX_SLIP_R = Number(env("TRADE_MAX_SLIP_R", "0.4")) || 0.4;
const MAX_OPEN = Number(env("TRADE_MAX_OPEN", "5")) || 5;
const ALLOW_REAL = env("ALLOW_REAL") === "1";
const LOG = (existsSync("/data") ? "/data/" : "") + "trade_log.csv";
export const tradeEnabled = !!(TOKEN && CHAT && ACC && MA_TOKEN);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const scrub = (e: unknown) => String((e as any)?.message ?? e).replaceAll(TOKEN || "\u0000", "***").replaceAll(MA_TOKEN || "\u0000", "***");
const B = (x: string | number) => `<b>${x}</b>`;
const f2 = (x: number) => x.toFixed(2);

async function tg(method: string, body: Record<string, unknown>): Promise<any> {
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(method === "getUpdates" ? 40000 : 15000) });
      return await r.json();
    } catch (e) { if (k === 2) throw e; await sleep(1000 * (k + 1)); }
  }
}
const base = () => `https://mt-client-api-v1.${REGION}.agiliumtrade.ai/users/current/accounts/${ACC}`;
async function ma(path: string, init?: RequestInit): Promise<any> {
  if (maPausedUntil()) throw new Error(maPauseMsg());
  const r = await fetch(base() + path, { ...init, headers: { "auth-token": MA_TOKEN, Accept: "application/json", "content-type": "application/json" }, signal: AbortSignal.timeout(25000) });
  const txt = await r.text();
  let j: any; try { j = JSON.parse(txt); } catch { j = { message: txt.slice(0, 160) }; }
  if (!r.ok) maNote(r.status, path, ACC, REGION, txt, r.headers.get("retry-after"), (t) => tg("sendMessage", { chat_id: CHAT, text: t }));
  if (!r.ok) throw new Error(`MetaApi ${path.split("?")[0]} HTTP ${r.status}: ${j.message ?? txt.slice(0, 160)}`);
  return j;
}

type Offer = { it: OfferItem; msgId: number; state: "open" | "busy" | "done"; at: number };
const offers = new Map<string, Offer>();
const SYM_FILE = (existsSync("/data") ? "/data/" : "") + "trade_symbol.txt"; // v9.10: remember the demo gold symbol so restarts don't probe (404s count toward MetaApi's 429 block)
let symbol = (() => { try { return readFileSync(SYM_FILE, "utf8").trim(); } catch { return ""; } })(), ready = false;
const setSymbol = (s: string) => { symbol = s; try { writeFileSync(SYM_FILE, s); } catch { /* ignore */ } };

function offerText(it: OfferItem, status = ""): string {
  const p = it.plan, buy = it.side === "BUY";
  return [
    `${buy ? "🟢🟢" : "🔴🔴"} ${B(it.side)} ${B("XAUUSD")} — one-tap trade (DEMO)`,
    `${it.limit ? "Limit entry" : "Entry"} ${B(f2(p.entry))} | Stop Loss ${B(f2(p.sl))} | Take Profit ${B(f2(p.tp))}`,
    `Planned R:R ${B("1:" + p.rr.toFixed(1))}${p.score ? ` | score ${p.score}/10` : ""} | risk ${RISK_PCT}% of balance`,
    `${it.type.replace(/_/g, " ")} — ${it.desc}`.slice(0, 160),
    status || `Valid ${OFFER_MIN} min. The lot size is worked out when you tap.`,
  ].join("\n");
}

export async function tradeOffer(it: OfferItem): Promise<void> {
  if (!tradeEnabled || !ready) return;
  try {
    if (Date.now() - it.t > 12 * 60_000) return; // only fresh alerts (not history replays)
    const r = await tg("sendMessage", { chat_id: CHAT, text: offerText(it), parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "✅ Place trade", callback_data: `T:${it.id}` }]] } });
    if (!r.ok) { console.log("Trade offer rejected:", JSON.stringify(r).slice(0, 200)); return; }
    offers.set(it.id, { it, msgId: r.result.message_id, state: "open", at: Date.now() });
    for (const [k, o] of offers) if (Date.now() - o.at > 6 * 3600_000) offers.delete(k);
  } catch (e) { console.log("Trade offer failed:", scrub(e)); }
}

// Pure helpers (tested)
export function lotsFor(balance: number, riskPct: number, dist: number, contractSize: number, usdPerAcct: number, spec: { minVolume: number; maxVolume: number; volumeStep: number }): { lots: number; riskAcct: number } {
  const riskAcct = balance * riskPct / 100;
  const lossPerLot = dist * contractSize / (usdPerAcct || 1); // account-currency loss of one lot at the stop (USD profit currency)
  let lots = Math.floor(riskAcct / lossPerLot / spec.volumeStep + 1e-9) * spec.volumeStep;
  lots = Math.min(lots, spec.maxVolume, MAX_LOT);
  lots = Math.round(lots * 1e6) / 1e6;
  return { lots: lots < spec.minVolume ? 0 : lots, riskAcct };
}
export function slipCheck(side: "BUY" | "SELL", price: number, p: { entry: number; sl: number; tp: number; risk: number }, maxSlipR = MAX_SLIP_R): string | null {
  const dir = side === "BUY" ? 1 : -1, off = (price - p.entry) * dir / p.risk; // + = already moved our way
  if ((price - p.sl) * dir <= 0) return "price is already beyond the stop";
  if ((p.tp - price) * dir <= 0) return "price is already beyond the target";
  if (off > maxSlipR) return `late: price already ${off.toFixed(2)}R in profit, the entry is gone`;
  if (off < -maxSlipR) return `price is ${(-off).toFixed(2)}R against the planned entry, wait for a new setup`;
  return null;
}

// v9.8.2: a resting limit only works while price is still on the far side of the entry. If price has already reached
// the entry zone, MT5 rejects the limit (TRADE_RETCODE_INVALID_PRICE), so take it at market when there is still room to the stop.
export function limitMode(side: "BUY" | "SELL", price: number, p: { entry: number; sl: number; tp: number; risk: number }, buf = 0): { mode: "limit" | "market" } | { skip: string } {
  const dir = side === "BUY" ? 1 : -1;
  if ((price - p.entry) * dir > buf) return { mode: "limit" }; // BUY: ask still above entry / SELL: bid still below entry
  if ((price - p.sl) * dir <= 0) return { skip: "price is already beyond the stop" };
  if ((p.tp - price) * dir <= 0) return { skip: "price is already beyond the target" };
  if ((price - p.sl) * dir < 0.3 * p.risk) return { skip: "price is too close to the stop, the setup is used up" };
  return { mode: "market" };
}

async function place(o: Offer): Promise<string> {
  const it = o.it, p = it.plan, buy = it.side === "BUY";
  const info = await ma("/account-information");
  const demo = String(info.type ?? "").toUpperCase().includes("DEMO");
  if (!demo && !ALLOW_REAL) return `🚫 Refused: the connected account is not a demo (${info.type ?? "unknown"}, ${info.server ?? ""}). No order sent.`;
  if (!symbol) { for (const s of SYMS) { try { await ma(`/symbols/${s}/specification`); setSymbol(s); break; } catch { /* next */ } } if (!symbol) throw new Error("gold symbol not found on the demo account"); }
  const spec = await ma(`/symbols/${symbol}/specification`);
  const px = await ma(`/symbols/${symbol}/current-price`);
  const price = buy ? +px.ask : +px.bid;
  if (!isFinite(price)) throw new Error("no current price");
  let useLimit = !!it.limit;
  if (useLimit) {
    const spread = Math.abs(+px.ask - +px.bid) || 0;
    const m = limitMode(it.side, price, p, spread);
    if ("skip" in m) return `⛔ Not placed: ${m.skip} (price ${f2(price)}).`;
    useLimit = m.mode === "limit";
  } else { const why = slipCheck(it.side, price, p); if (why) return `⛔ Not placed: ${why} (price ${f2(price)}).`; }
  const dist = useLimit ? Math.abs(p.entry - p.sl) : Math.abs(price - p.sl);
  const open = await ma("/positions").catch(() => []);
  if ((open as any[]).filter((x) => String(x.comment ?? "").startsWith("gb-")).length >= MAX_OPEN) return `⛔ Not placed: ${MAX_OPEN} button trades are already open.`;
  const rate = +info.accountCurrencyExchangeRate || (String(info.currency).toUpperCase() === "USC" ? 0.01 : 1);
  const { lots, riskAcct } = lotsFor(+info.balance, RISK_PCT, dist, +spec.contractSize || 100, rate, { minVolume: +spec.minVolume || 0.01, maxVolume: +spec.maxVolume || 100, volumeStep: +spec.volumeStep || 0.01 });
  if (!lots) return `⛔ Not placed: risk ${RISK_PCT}% (${f2(riskAcct)} ${info.currency}) is below the minimum lot at this stop distance (${f2(dist)}).`;
  const body: any = { actionType: useLimit ? (buy ? "ORDER_TYPE_BUY_LIMIT" : "ORDER_TYPE_SELL_LIMIT") : (buy ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL"), symbol, volume: lots, stopLoss: p.sl, takeProfit: p.tp, comment: `gb-${it.id}`.slice(0, 30) };
  if (useLimit) { body.openPrice = p.entry; body.expiration = { type: "ORDER_TIME_SPECIFIED", time: new Date(Date.now() + 60 * 60_000).toISOString() }; }
  const r = await ma("/trade", { method: "POST", body: JSON.stringify(body) });
  const okCode = /DONE|PLACED/.test(String(r.stringCode ?? ""));
  appendFileSync(LOG, [new Date().toISOString(), it.id, it.side, it.type, symbol, lots, price, p.sl, p.tp, r.stringCode, r.orderId ?? "", r.positionId ?? ""].join(",") + "\n");
  if (!okCode) return `⛔ Broker said no: ${r.stringCode ?? ""} ${r.message ?? ""}`.trim();
  return `✅ ${useLimit ? "LIMIT ORDER PLACED" : "TRADE PLACED"} (demo)${it.limit && !useLimit ? "\nPrice was already in the entry zone, so it was taken at market." : ""}\n${buy ? "BUY" : "SELL"} ${B(lots)} lots ${symbol} at ~${B(f2(price))}\nSL ${B(f2(p.sl))} | TP ${B(f2(p.tp))} | risk ≈ ${B(f2(riskAcct) + " " + info.currency)} (${RISK_PCT}%)\nTicket ${r.positionId ?? r.orderId ?? "?"}`;
}

async function onTap(cb: any) {
  const id = String(cb.data ?? "").slice(2), who = String(cb.from?.id ?? "");
  if (who !== CHAT) { await tg("answerCallbackQuery", { callback_query_id: cb.id, text: "Not allowed" }).catch(() => {}); return; }
  const o = offers.get(id);
  if (!o) { await tg("answerCallbackQuery", { callback_query_id: cb.id, text: "This offer is no longer available (expired or bot restarted)." }); return; }
  if (o.state !== "open") { await tg("answerCallbackQuery", { callback_query_id: cb.id, text: o.state === "busy" ? "Already placing…" : "Already handled." }); return; }
  if (Date.now() - o.at > OFFER_MIN * 60_000) { o.state = "done"; await tg("answerCallbackQuery", { callback_query_id: cb.id, text: `Expired (${OFFER_MIN} min).` }); await edit(o, `⌛ Expired after ${OFFER_MIN} min. Not placed.`); return; }
  o.state = "busy";
  await tg("answerCallbackQuery", { callback_query_id: cb.id, text: "Placing…" });
  let res: string;
  try { res = await place(o); } catch (e) { res = `⚠ Could not place the trade: ${scrub(e)}`; o.state = "open"; await edit(o, res, true); return; }
  o.state = "done";
  await edit(o, res);
}
async function edit(o: Offer, status: string, keepButton = false) {
  const r = await tg("editMessageText", { chat_id: CHAT, message_id: o.msgId, text: offerText(o.it, status), parse_mode: "HTML", ...(keepButton ? { reply_markup: { inline_keyboard: [[{ text: "🔁 Try again", callback_data: `T:${o.it.id}` }]] } } : { reply_markup: { inline_keyboard: [] } }) }).catch(() => null);
  if (!r?.ok) await tg("sendMessage", { chat_id: CHAT, text: status, parse_mode: "HTML" }).catch(() => {});
}

export async function tradeInit(): Promise<void> {
  if (!tradeEnabled) { console.log("Trade button: off (set TRADE_BOT_TOKEN, TRADE_CHAT_ID, TRADE_ACCOUNT_ID)"); return; }
  if (!existsSync(LOG)) writeFileSync(LOG, "utc,offer_id,side,type,symbol,lots,price,sl,tp,code,order_id,position_id\n");
  try {
    const info = await ma("/account-information");
    const demo = String(info.type ?? "").toUpperCase().includes("DEMO");
    if (!demo && !ALLOW_REAL) { await tg("sendMessage", { chat_id: CHAT, text: `🚫 Trade button stays OFF: the account behind TRADE_ACCOUNT_ID is not a demo (${info.type ?? "unknown"}, ${info.server ?? ""}). Point it at your demo account.` }); console.log("Trade button disabled: account is not demo"); return; }
    ready = true;
    await tg("sendMessage", { chat_id: CHAT, parse_mode: "HTML", text: `✅ Trade button ready (DEMO ${info.server ?? ""}). Balance ${B(f2(+info.balance) + " " + info.currency)}. Risk ${B(RISK_PCT + "%")} per trade, max ${MAX_LOT} lot, offers valid ${OFFER_MIN} min.` });
  } catch (e) { console.log("Trade button init failed:", scrub(e)); await tg("sendMessage", { chat_id: CHAT, text: `⚠ Trade button could not start: ${scrub(e)}` }).catch(() => {}); return; }
  trailStart();
  void (async () => {
    let offset = 0;
    for (;;) {
      try {
        const r = await tg("getUpdates", { offset, timeout: 25, allowed_updates: ["callback_query"] });
        if (!r?.ok) { await sleep(5000); continue; }
        for (const u of r.result) { offset = u.update_id + 1; if (u.callback_query) await onTap(u.callback_query).catch((e) => console.log("tap error:", scrub(e))); }
      } catch (e) { console.log("Trade poll error:", scrub(e)); await sleep(5000); }
    }
  })();
}

// ───────────────────────── v9.9: profit protection for button trades ─────────────────────────
// Watches every open position whose comment starts with "gb-" (placed by the button) on the DEMO account.
//  Stage 0 → 1: once price is TRAIL_BE_R (1.0) R in profit, close TRAIL_PARTIAL_PCT (50%) and move the stop to entry + spread (breakeven).
//  Stage 1:     trail the stop behind the last confirmed 5-minute swing low (BUY) / swing high (SELL), minus a small buffer.
// The stop only ever moves in the trade's favour; the target is left as it is. All moves are sent to the private trade chat.
// Env: TRAIL_ON (1), TRAIL_BE_R (1.0), TRAIL_PARTIAL_PCT (50), TRAIL_POLL_SEC (15), TRAIL_SWING_BARS (2), TRAIL_BUF (0.30 price units beyond the swing)
const TRAIL_ON = env("TRAIL_ON", "1") !== "0";
const BE_R = Number(env("TRAIL_BE_R", "1")) || 1;
const PART_PCT = Math.min(90, Math.max(0, Number(env("TRAIL_PARTIAL_PCT", "50")) || 0));
const POLL_SEC = Math.max(5, Number(env("TRAIL_POLL_SEC", "15")) || 15);
const SWING_N = Math.max(1, Number(env("TRAIL_SWING_BARS", "2")) || 2);
const TRAIL_BUF = Number(env("TRAIL_BUF", "0.3")) || 0.3;
const STATE = (existsSync("/data") ? "/data/" : "") + "trail_state.json";
const SL_LOG = (existsSync("/data") ? "/data/" : "") + "sl_log.csv";

type Bar = { t: number; o: number; h: number; l: number; c: number };
type TState = { risk: number; stage: number; vol0: number; sl0: number };

// Pure helpers (tested)
// Most recent confirmed fractal swing (n bars each side) among closed bars that opened at/after `since`.
export function lastSwing(bars: Bar[], side: "BUY" | "SELL", n = SWING_N, since = 0): number | null {
  for (let i = bars.length - 1 - n; i >= n; i--) {
    if (bars[i].t < since) break;
    let ok = true;
    for (let k = 1; k <= n && ok; k++) {
      if (side === "BUY") ok = bars[i].l < bars[i - k].l && bars[i].l <= bars[i + k].l;
      else ok = bars[i].h > bars[i - k].h && bars[i].h >= bars[i + k].h;
    }
    if (ok) return side === "BUY" ? bars[i].l : bars[i].h;
  }
  return null;
}
// Decide what to do with one position. Returns null when nothing should change.
export function trailDecision(a: { side: "BUY" | "SELL"; open: number; price: number; sl: number; st: TState; swing: number | null; spread: number; minDist: number; buf?: number }):
  | { kind: "be"; sl: number }
  | { kind: "trail"; sl: number }
  | null {
  const dir = a.side === "BUY" ? 1 : -1, buf = a.buf ?? TRAIL_BUF;
  const r = a.st.risk > 0 ? (a.price - a.open) * dir / a.st.risk : 0;
  const better = (x: number) => !a.sl || (x - a.sl) * dir > Math.max(0.05, a.spread * 0.25); // only forward, ignore tiny nudges
  const room = (x: number) => (a.price - x) * dir >= a.minDist; // broker minimum distance from current price
  if (a.st.stage === 0) {
    if (r < BE_R) return null;
    const be = +(a.open + dir * Math.max(a.spread, 0.05)).toFixed(3);
    return better(be) && room(be) ? { kind: "be", sl: be } : null;
  }
  if (a.swing == null) return null;
  const cand = +(a.swing - dir * (buf + a.spread)).toFixed(3);
  if ((cand - a.open) * dir <= 0) return null; // never trail back below breakeven
  return better(cand) && room(cand) ? { kind: "trail", sl: cand } : null;
}

function loadState(): Record<string, TState> { try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return {}; } }
function saveState(s: Record<string, TState>) { try { writeFileSync(STATE, JSON.stringify(s)); } catch (e) { console.log("trail state save failed:", scrub(e)); } }

let barsCache: { at: number; bars: Bar[] } = { at: 0, bars: [] };
async function bars5m(): Promise<Bar[]> {
  if (Date.now() - barsCache.at < 60_000 && barsCache.bars.length) return barsCache.bars;
  const url = `https://mt-market-data-client-api-v1.${REGION}.agiliumtrade.ai/users/current/accounts/${ACC}/historical-market-data/symbols/${encodeURIComponent(symbol)}/timeframes/5m/candles?limit=60`;
  const r = await fetch(url, { headers: { "auth-token": MA_TOKEN, Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`candles HTTP ${r.status}`);
  const arr: any[] = await r.json();
  const now = Date.now();
  const rows = arr.map((v) => ({ t: Date.parse(v.time), o: +v.open, h: +v.high, l: +v.low, c: +v.close }))
    .filter((x) => isFinite(x.t) && isFinite(x.l) && x.t + 5 * 60_000 <= now) // closed bars only
    .sort((a, b) => a.t - b.t);
  barsCache = { at: now, bars: rows };
  return rows;
}

async function trailTick(state: Record<string, TState>) {
  const pos = ((await ma("/positions")) as any[]).filter((p) => String(p.comment ?? "").startsWith("gb-"));
  const live = new Set(pos.map((p) => String(p.id)));
  let dirty = false;
  for (const k of Object.keys(state)) if (!live.has(k)) { delete state[k]; dirty = true; }
  if (!pos.length) { if (dirty) saveState(state); return; }
  if (!symbol) { for (const s of SYMS) { try { await ma(`/symbols/${s}/specification`); setSymbol(s); break; } catch { /* next */ } } if (!symbol) return; }
  const spec = await ma(`/symbols/${symbol}/specification`);
  const px = await ma(`/symbols/${symbol}/current-price`);
  const spread = Math.abs(+px.ask - +px.bid) || 0;
  const point = +spec.point || Math.pow(10, -(+spec.digits || 3));
  const minDist = Math.max((+spec.stopsLevel || 0) * point, spread * 1.5);
  let bars: Bar[] = [];
  for (const p of pos) {
    const id = String(p.id), side: "BUY" | "SELL" = String(p.type).includes("BUY") ? "BUY" : "SELL", dir = side === "BUY" ? 1 : -1;
    const open = +p.openPrice, sl = +p.stopLoss || 0, tp = +p.takeProfit || 0, vol = +p.volume;
    const price = side === "BUY" ? +px.bid : +px.ask; // price the position would close at
    let st = state[id];
    if (!st) {
      const risk = sl ? (open - sl) * dir : 0;
      // If the stop is already at/past entry (e.g. after a restart without the state file), treat it as stage 1.
      st = state[id] = { risk: risk > 0 ? risk : Math.abs(tp - open) / 2 || 5, stage: risk > 0 ? 0 : 1, vol0: vol, sl0: sl };
      dirty = true;
    }
    let swing: number | null = null;
    if (st.stage >= 1) { if (!bars.length) bars = await bars5m().catch(() => []); swing = lastSwing(bars, side, SWING_N, Date.parse(p.time ?? "") - 5 * 60_000 || 0); }
    const d = trailDecision({ side, open, price, sl, st, swing, spread, minDist });
    if (!d) continue;
    const lines: string[] = [];
    if (d.kind === "be") {
      const step = +spec.volumeStep || 0.01, minV = +spec.minVolume || 0.01;
      let part = Math.floor(vol * PART_PCT / 100 / step + 1e-9) * step; part = Math.round(part * 1e6) / 1e6;
      if (PART_PCT > 0 && part >= minV && vol - part >= minV - 1e-9) {
        const r = await ma("/trade", { method: "POST", body: JSON.stringify({ actionType: "POSITION_PARTIAL", positionId: id, volume: part }) }).catch((e) => ({ stringCode: "ERR", message: scrub(e) }));
        const ok = /DONE/.test(String(r.stringCode ?? ""));
        lines.push(ok ? `💰 Booked ${B(part)} lots (${PART_PCT}%) at ~${B(f2(price))}` : `⚠ Partial close failed: ${r.stringCode ?? ""} ${r.message ?? ""}`.trim());
        appendFileSync(SL_LOG, [new Date().toISOString(), id, side, "partial", part, price, sl, "", r.stringCode].join(",") + "\n");
      } else if (PART_PCT > 0) lines.push(`ℹ Lot ${vol} is too small to split, whole position kept.`);
    }
    const r = await ma("/trade", { method: "POST", body: JSON.stringify({ actionType: "POSITION_MODIFY", positionId: id, stopLoss: d.sl, ...(tp ? { takeProfit: tp } : {}) }) }).catch((e) => ({ stringCode: "ERR", message: scrub(e) }));
    const ok = /DONE/.test(String(r.stringCode ?? ""));
    appendFileSync(SL_LOG, [new Date().toISOString(), id, side, d.kind, vol, price, sl, d.sl, r.stringCode].join(",") + "\n");
    if (ok) {
      if (d.kind === "be") st.stage = 1;
      dirty = true;
      const locked = (d.sl - open) * dir;
      lines.push(d.kind === "be"
        ? `🛡 Stop moved to ${B("breakeven")} ${B(f2(d.sl))} — this trade can no longer lose.`
        : `📈 Trailing stop ${B(f2(sl))} → ${B(f2(d.sl))} (behind last 5m swing). Locked ${B("+" + f2(locked))} pts.`);
    } else lines.push(`⚠ Stop move to ${f2(d.sl)} failed: ${r.stringCode ?? ""} ${r.message ?? ""}`.trim());
    await tg("sendMessage", { chat_id: CHAT, parse_mode: "HTML", text: `${side === "BUY" ? "🟢" : "🔴"} ${B(side)} ${symbol} #${id} (entry ${f2(open)}, price ${f2(price)}, TP ${tp ? f2(tp) : "-"})\n${lines.join("\n")}` }).catch(() => {});
  }
  if (dirty) saveState(state);
}

export function trailStart() {
  if (!TRAIL_ON || !ready) { console.log(`Trailing stop: off (${!TRAIL_ON ? "TRAIL_ON=0" : "trade button not ready"})`); return; }
  if (!existsSync(SL_LOG)) writeFileSync(SL_LOG, "utc,position_id,side,action,volume,price,old_sl,new_sl,code\n");
  const state = loadState();
  console.log(`Trailing stop: on (BE at ${BE_R}R, close ${PART_PCT}%, swing trail ${SWING_N} bars, poll ${POLL_SEC}s)`);
  void tg("sendMessage", { chat_id: CHAT, parse_mode: "HTML", text: `🛡 Profit protection ON for button trades: at ${B("+" + BE_R + "R")} close ${B(PART_PCT + "%")} and move SL to breakeven, then trail SL behind each new 5-minute swing.` }).catch(() => {});
  void (async () => {
    let errs = 0;
    for (;;) {
      if (maPausedUntil()) { await sleep(POLL_SEC * 1000); continue; }
      try { await trailTick(state); errs = 0; } catch (e) { if (++errs <= 3 || errs % 20 === 0) console.log("trail error:", scrub(e)); }
      await sleep(POLL_SEC * 1000);
    }
  })();
}

// v9.14: plain message to the private Place-trade chat (used by swing.ts). Null when the chat is not set or is a group / channel (negative id).
export const privateSend: ((html: string) => Promise<boolean>) | null = TOKEN && /^\d+$/.test(CHAT)
  ? async (html) => {
      try {
        const r = await tg("sendMessage", { chat_id: CHAT, text: html, parse_mode: "HTML" });
        if (!r.ok) console.log("Private message rejected:", scrub(JSON.stringify(r).slice(0, 200)));
        return !!r.ok;
      } catch (e) { console.log("Private message failed:", scrub(e)); return false; }
    }
  : null;
