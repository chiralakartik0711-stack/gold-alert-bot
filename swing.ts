// v9.14: SWING PLANS. Four long-hold gold plans (set 27 Dec 2026) watched on the bot's own 5m candles (no extra MetaApi calls).
// Messages go ONLY to the private Place-trade chat, never to the alerts group. Alerts only: no order is sent and no other alert changes.
// Each plan: "setup" note when its condition starts, "TRIGGER" when it completes, "cancelled" when the idea fails. Each fires once.
// Env: SWING_PLANS=0 (off). State: /data/swing_plans.json. Plans expire at EXPIRES.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

type C = { t: number; o: number; h: number; l: number; c: number };
type Side = "BUY" | "SELL";
type Plan = { id: string; name: string; side: Side; entry: number; sl: number; tps: number[]; kind: "zone4h" | "breakRetest"; at: number; back: number; cancel: number; setup: string; trig: string };
// zone4h:      price touches `at`, then a 4H candle closes back through `back`; cancelled by a 4H close beyond `cancel` (the stop)
// breakRetest: a daily candle closes beyond `at`, then price comes back to `back`; cancelled by a daily close beyond `cancel` (the stop)
export const PLANS: Plan[] = [
  { id: "A", name: "Sell the rally", side: "SELL", entry: 3690, sl: 3732, tps: [3650, 3605, 3570], kind: "zone4h", at: 3685, back: 3690, cancel: 3732, setup: "Price reached the 3685-3712 sell zone. Wait for a 4H candle to close below 3690.", trig: "4H candle closed back below 3690 after reaching the sell zone" },
  { id: "B", name: "Sell the breakdown", side: "SELL", entry: 3565, sl: 3607, tps: [3518, 3430], kind: "breakRetest", at: 3567, back: 3563, cancel: 3607, setup: "Daily candle closed below 3567. Wait for a retest of about 3565.", trig: "price came back to retest 3565 after the daily close below 3567" },
  { id: "C", name: "Buy support (against the trend)", side: "BUY", entry: 3585, sl: 3546, tps: [3625, 3663, 3685], kind: "zone4h", at: 3583, back: 3583, cancel: 3546, setup: "Price reached the 3568-3583 support zone. Wait for a 4H candle to close above 3583.", trig: "4H candle closed back above 3583 after reaching support" },
  { id: "D", name: "Buy the trend change", side: "BUY", entry: 3722, sl: 3680, tps: [3762, 3793, 3850], kind: "breakRetest", at: 3728, back: 3724, cancel: 3680, setup: "Daily candle closed above 3728. Wait for a pullback to about 3722.", trig: "price pulled back to about 3722 after the daily close above 3728" },
];
export const EXPIRES = Date.parse("2027-01-09T00:00Z");
const M5 = 300_000, H4 = 4 * 3600_000, D1 = 24 * 3600_000;
const B = (x: string | number) => `<b>${x}</b>`;

export type SwingState = { last: number; st: Record<string, "wait" | "setup" | "done">; h4: number; d1: number; prevC: number; out: string[]; expired?: boolean };
export const freshState = (last: number, c: number): SwingState => ({ last, st: Object.fromEntries(PLANS.map((p) => [p.id, "wait"])), h4: 0, d1: 0, prevC: c, out: [] });

export function trigText(p: Plan, price: number): string {
  const dir = p.side === "BUY" ? 1 : -1, risk = (price - p.sl) * dir, last = p.tps[p.tps.length - 1];
  const off = (price - p.entry) * dir; // + = already moved our way
  const rr = risk > 0 ? ((last - price) * dir) / risk : 0;
  const L = [`🎯 ${B(`SWING PLAN ${p.id}: ${p.side} TRIGGERED`)}`, `${p.name}: ${p.trig}.`, `Price now ${B(price.toFixed(1))} | planned entry ~${B(p.entry)}`, `Stop ${B(p.sl)} | Targets ${p.tps.map((x) => B(x)).join(" / ")}`];
  if (risk <= 0 || (p.tps[0] - price) * dir <= 0) L.push("⚠️ Price is already past the stop or first target: skip it, or wait for price to come back to the entry.");
  else {
    L.push(`From here: risk ${risk.toFixed(0)} pts ($${risk.toFixed(0)} per 0.01 lot), R:R to final target 1:${rr.toFixed(1)}`);
    if (off > 12) L.push(`⚠️ Price has already moved ${off.toFixed(0)} pts from the entry. A limit order near ${p.entry} gives a better R:R.`);
  }
  L.push("Long hold: place it by hand in Exness and trail behind 4H swings. Not a guaranteed outcome.");
  return L.join("\n");
}

// Pure step for one closed 5m candle. closedAt tells whether the market is shut at a time (so the last candle before a closure ends its 4H and daily candle).
export function swingStep(s: SwingState, c: C, closedAt: (t: number) => boolean): string[] {
  if (c.t <= s.last) return [];
  const out: string[] = [], end = c.t + M5, shut = closedAt(end);
  // 4H / daily closes: this candle ends the bucket, or a gap skipped the end and the previous close was it
  const closes = (step: number, done: number): { px: number[]; done: number } => {
    const px: number[] = [], b = Math.floor(c.t / step), pb = Math.floor(s.last / step);
    if (b > pb && done < pb) { px.push(s.prevC); done = pb; }
    if ((Math.floor(end / step) > b || shut) && done < b) { px.push(c.c); done = b; }
    return { px, done };
  };
  const h = closes(H4, s.h4), d = closes(D1, s.d1);
  s.h4 = h.done; s.d1 = d.done;
  for (const p of PLANS) {
    if (s.st[p.id] === "done") continue;
    const up = p.side === "BUY" ? 1 : -1;
    const cancel = (px: number, tf: string) => { s.st[p.id] = "done"; out.push(`❌ ${B(`Swing plan ${p.id} cancelled`)} (${p.name})\n${tf} candle closed at ${px.toFixed(1)}, beyond ${p.cancel}. No trade on this plan.`); };
    if (p.kind === "zone4h") {
      if (s.st[p.id] === "wait" && (p.side === "SELL" ? c.h >= p.at : c.l <= p.at)) { s.st[p.id] = "setup"; out.push(`👀 ${B(`Swing plan ${p.id}: get ready`)} (${p.name})\n${p.setup}\nPrice ${B(c.c.toFixed(1))}. No entry yet.`); }
      if (s.st[p.id] !== "setup") continue;
      for (const px of h.px) {
        if ((px - p.cancel) * up < 0) { cancel(px, "4H"); break; }
        if ((px - p.back) * up > 0) { s.st[p.id] = "done"; out.push(trigText(p, c.c)); break; }
      }
    } else {
      if (s.st[p.id] === "setup") {
        const bad = d.px.find((px) => (px - p.cancel) * up < 0);
        if (bad !== undefined) { cancel(bad, "Daily"); continue; }
        if (p.side === "SELL" ? c.h >= p.back : c.l <= p.back) { s.st[p.id] = "done"; out.push(trigText(p, c.c)); }
      } else {
        const px = d.px.find((x) => (x - p.at) * up > 0);
        if (px !== undefined) { s.st[p.id] = "setup"; out.push(`👀 ${B(`Swing plan ${p.id}: get ready`)} (${p.name})\n${p.setup}\nDaily close ${B(px.toFixed(1))}. No entry yet.`); }
      }
    }
  }
  s.last = c.t; s.prevC = c.c;
  return out;
}

const FILE = Bun.env.SWING_FILE ?? (existsSync("/data") ? "/data/" : "") + "swing_plans.json";
let S: SwingState | null = null, on = false, busy = false;
type Send = (html: string) => Promise<boolean>;
const save = () => { try { writeFileSync(FILE, JSON.stringify(S)); } catch (e) { console.log("SWING state not saved:", String((e as any)?.message ?? e)); } };

export async function swingFeed(cs: C[], closedAt: (t: number) => boolean, send: Send | null, now = Date.now()): Promise<void> {
  if (Bun.env.SWING_PLANS === "0" || !cs.length || busy) return;
  if (!send) { if (!on) { on = true; console.log("SWING plans: off (no private trade chat set)"); } return; }
  busy = true;
  try {
    const newest = cs[cs.length - 1];
    if (!S) {
      try { S = JSON.parse(readFileSync(FILE, "utf8")); } catch { S = null; }
      if (!S) {
        S = freshState(newest.t, newest.c);
        S.out.push(`📌 ${B("Swing plans are being watched")} (private, not in the group)\n${PLANS.map((p) => `${B(p.id)} ${p.side}: ${p.name} | entry ~${p.entry} | SL ${p.sl} | final target ${p.tps[p.tps.length - 1]}`).join("\n")}\nYou get a message when a setup starts, triggers or is cancelled. Valid until 9 Jan 2027.`);
      }
      console.log(`SWING plans: on, ${JSON.stringify(S.st)}`);
    }
    if (now >= EXPIRES) { if (!S.expired) { S.expired = true; if (Object.values(S.st).some((x) => x !== "done")) S.out.push("⌛ The swing plans from 27 Dec have expired. Ask Claude for fresh levels."); } }
    else for (const c of cs) for (const m of swingStep(S, c, closedAt)) { S.out.push(m); console.log("SWING", m.replace(/<\/?b>/g, "").replace(/\n/g, " | ")); }
    save();
    while (S.out.length) { if (!(await send(S.out[0]))) break; S.out.shift(); save(); console.log("SWING message sent (private chat)"); } // unsent messages are kept and retried on the next candle
  } catch (e) { console.log("SWING error:", String((e as any)?.message ?? e)); }
  finally { busy = false; }
}
