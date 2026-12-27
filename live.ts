// v9.13: LIVE GOLD PRICE. One pinned message in the alerts chat, edited every LIVE_EVERY_SEC seconds with the Exness bid/ask (read-only MetaApi call on the price-feed account).
// It is edited in place, so it never notifies or fills the chat. While gold is shut it shows the reopening time and makes no MetaApi calls.
// Kept apart from trading: a 429 here only pauses this loop, and it also stays quiet while maguard has trade calls paused.
// Env: LIVE_PRICE=0 (off), LIVE_EVERY_SEC (30, min 15), LIVE_CHAT_ID (default: the alerts chat)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { maPausedUntil } from "./maguard";

export type LiveCfg = {
  tgToken: string; chat: string; maToken: string; account: string; region: string;
  symbol: () => string; closed: (t: number) => boolean; holiday: (t: number) => string | undefined; scrub: (e: unknown) => string;
};
type State = { chat: string; id: number; pinned: boolean };
type Quote = { bid: number; ask: number; t: number };

const EVERY = Math.max(15, Number(Bun.env.LIVE_EVERY_SEC ?? "30") || 30) * 1000;
const FILE = Bun.env.LIVE_FILE ?? (existsSync("/data") ? "/data/" : "") + "live_price.json";
const STALE_MS = 3 * 60_000; // no new quote for this long = daily break or feed trouble
const MIN = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dxb = (ms: number, a = 11, b = 19) => new Date(ms + 4 * 3600_000).toISOString().slice(a, b);

// First open minute after t (looks up to 10 days ahead), for "reopens ..."
export function nextOpen(t: number, closed: (t: number) => boolean): number | null {
  const step = 5 * MIN;
  for (let x = Math.ceil(t / step) * step, k = 0; k < 2880; k++, x += step) if (!closed(x)) return x;
  return null;
}
export function liveText(q: Quote, prev: number | null, now: number): string {
  if (now - q.t > STALE_MS) return `⏸ <b>GOLD (XAUUSD)</b>\nLast price <b>${q.bid.toFixed(2)}</b>\nNo new quotes since ${dxb(q.t, 11, 16)} Dubai (daily break or feed delay)`;
  const arrow = prev === null || q.bid === prev ? "▪️" : q.bid > prev ? "🔼" : "🔽";
  return `🟡 <b>GOLD LIVE (XAUUSD)</b>\n${arrow} <b>${q.bid.toFixed(2)}</b>\nBid ${q.bid.toFixed(2)} | Ask ${q.ask.toFixed(2)}\nUpdated ${dxb(now)} Dubai`;
}
export function closedText(now: number, closed: (t: number) => boolean, holiday?: string): string {
  const o = nextOpen(now, closed);
  return `🔒 <b>GOLD (XAUUSD)</b>\nMarket closed${holiday ? ` (${holiday})` : ""}${o ? `\nReopens ${dxb(o, 0, 16).replace("T", " ")} Dubai` : ""}`;
}

let started = false;
export function liveStart(c: LiveCfg): void {
  if (started) return;
  if (Bun.env.LIVE_PRICE === "0" || !c.tgToken || !c.chat || !c.maToken || !c.account) { console.log("LIVE price: off"); return; }
  started = true;
  let st: State | null = null;
  try { const s = JSON.parse(readFileSync(FILE, "utf8")); if (s.chat === c.chat && s.id) st = s; } catch { /* first run */ }
  const save = () => { try { writeFileSync(FILE, JSON.stringify(st)); } catch (e) { console.log("LIVE state not saved:", c.scrub(e)); } };
  let shown = "", prev: number | null = null, last: Quote | null = null, fails = 0, tgWait = 0, newAfter = 0, logged = false;

  const tg = async (method: string, body: Record<string, unknown>): Promise<any> => {
    const r = await fetch(`https://api.telegram.org/bot${c.tgToken}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: c.chat, ...body }), signal: AbortSignal.timeout(15000) });
    const j: any = await r.json();
    if (j.error_code === 429) tgWait = Date.now() + ((j.parameters?.retry_after ?? 60) + 5) * 1000;
    return j;
  };
  const show = async (text: string) => {
    if (text === shown || Date.now() < tgWait) return;
    if (st) {
      const j = await tg("editMessageText", { message_id: st.id, text, parse_mode: "HTML" });
      const d = String(j.description ?? "");
      if (j.ok || /not modified/i.test(d)) { shown = text; return; }
      console.log("LIVE edit failed:", c.scrub(d));
      if (!/not found|can't be edited|MESSAGE_ID_INVALID/i.test(d)) return;
      st = null; // the message was deleted: send a new one below
    }
    if (Date.now() < newAfter) return; // never more than one new message per 10 min
    newAfter = Date.now() + 10 * MIN;
    const j = await tg("sendMessage", { text, parse_mode: "HTML", disable_notification: true });
    if (!j.ok) { console.log("LIVE send failed:", c.scrub(j.description)); return; }
    st = { chat: c.chat, id: j.result.message_id, pinned: false };
    shown = text;
    save();
    const p = await tg("pinChatMessage", { message_id: st.id, disable_notification: true });
    st.pinned = !!p.ok;
    save();
    console.log(p.ok ? `LIVE message ${st.id} sent and pinned` : `LIVE message ${st.id} sent, pin failed: ${c.scrub(p.description)}`);
  };
  const quote = async (): Promise<Quote> => {
    const r = await fetch(`https://mt-client-api-v1.${c.region}.agiliumtrade.ai/users/current/accounts/${c.account}/symbols/${encodeURIComponent(c.symbol())}/current-price?keepSubscription=true`, { headers: { "auth-token": c.maToken, Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 140)}`), { status: r.status });
    const j: any = await r.json(), t = Date.parse(j.time);
    if (!(j.bid > 0) || !(j.ask > 0) || !Number.isFinite(t)) throw new Error("bad quote");
    return { bid: +j.bid, ask: +j.ask, t };
  };

  console.log(`LIVE price: on, every ${EVERY / 1000}s${st ? `, reusing message ${st.id}` : ""}`);
  void (async () => {
    for (;;) {
      let wait = EVERY;
      try {
        const now = Date.now();
        if (c.closed(now)) { await show(closedText(now, c.closed, c.holiday(now))); wait = MIN; }
        else if (maPausedUntil()) wait = MIN;
        else {
          try {
            const q = await quote();
            if (!logged || fails) { logged = true; console.log(`LIVE quote ok: ${c.symbol()} bid=${q.bid} ask=${q.ask} age=${Math.round((now - q.t) / 1000)}s`); }
            fails = 0;
            last = q;
            await show(liveText(q, prev, Date.now()));
            prev = q.bid;
            if (now - q.t > STALE_MS) wait = MIN;
          } catch (e: any) {
            fails++;
            if (fails <= 3 || fails % 20 === 0) console.log(`LIVE quote failed (${fails}):`, c.scrub(e));
            wait = e?.status === 429 || e?.status === 404 ? 10 * MIN : Math.min(EVERY * fails, 5 * MIN);
            // never leave an old price looking live
            if (fails >= 3 || wait >= 5 * MIN) await show(`⚠️ <b>GOLD (XAUUSD)</b>\nLive price paused: feed problem${last ? `\nLast price ${last.bid.toFixed(2)} at ${dxb(last.t, 11, 16)} Dubai` : ""}`);
          }
        }
      } catch (e) { console.log("LIVE error:", c.scrub(e)); }
      await sleep(Math.max(wait, tgWait - Date.now()));
    }
  })();
}
