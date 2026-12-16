// Log archive: copies this bot's CSV logs (and the demo account's broker deals) into a Neon Postgres table (log_rows) so they are kept long term and can be queried any time.
// Off unless ARCHIVE_DB_URL is set. Read-only on the bot side: it never touches trading, and every error is caught and logged ("ARCHIVE ...").
// Env: ARCHIVE_DB_URL (postgres URI), ARCHIVE_EVERY_MIN (20), and for deals: TRADE_ACCOUNT_ID, METAAPI_TOKEN, TRADE_REGION / METAAPI_REGION.
// Rows are upserted by (kind, row_id): re-sending is harmless, and a row that changes later (e.g. a trade result) is updated.
import { existsSync, readFileSync } from "node:fs";
import { maNote, maPausedUntil } from "./maguard";

export type ArchiveSrc = { kind: string; path: string; idCols: number[]; tsCol: number };

const env = (k: string, d = "") => (Bun.env[k] ?? d).trim();
const DB = env("ARCHIVE_DB_URL"), EVERY = Math.max(5, Number(env("ARCHIVE_EVERY_MIN", "20")) || 20) * 60_000;
const ACC = env("TRADE_ACCOUNT_ID"), MA_TOKEN = env("METAAPI_TOKEN"), REGION = env("TRADE_REGION") || env("METAAPI_REGION", "london");
const scrub = (e: unknown) => String((e as any)?.message ?? e).replaceAll(DB || "\u0000", "***").replaceAll(MA_TOKEN || "\u0000", "***");
const sent = new Map<string, string>(); // kind|row_id -> raw already stored

async function sql(query: string, params: unknown[]): Promise<any> {
  const host = new URL(DB.replace(/^postgres(ql)?:/, "http:")).host;
  const r = await fetch(`https://${host}/sql`, { method: "POST", headers: { "Neon-Connection-String": DB, "content-type": "application/json" }, body: JSON.stringify({ query, params }), signal: AbortSignal.timeout(30000) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`neon HTTP ${r.status} ${String(j.message ?? "").slice(0, 160)}`);
  return j;
}

type Row = { kind: string; row_id: string; ts: string | null; data: Record<string, unknown>; raw: string };
const UP = `INSERT INTO log_rows (kind, row_id, ts, data, raw) SELECT x.kind, x.row_id, x.ts, x.data, x.raw FROM jsonb_to_recordset($1::jsonb) AS x(kind text, row_id text, ts timestamptz, data jsonb, raw text) ON CONFLICT (kind, row_id) DO UPDATE SET data = EXCLUDED.data, raw = EXCLUDED.raw, ts = EXCLUDED.ts, updated_at = now() WHERE log_rows.raw IS DISTINCT FROM EXCLUDED.raw`;

async function push(rows: Row[]): Promise<number> {
  const fresh = rows.filter((r) => sent.get(`${r.kind}|${r.row_id}`) !== r.raw);
  for (let i = 0; i < fresh.length; i += 200) {
    const chunk = fresh.slice(i, i + 200);
    await sql(UP, [JSON.stringify(chunk)]);
    for (const r of chunk) sent.set(`${r.kind}|${r.row_id}`, r.raw);
  }
  return fresh.length;
}

// A bare "2026-12-11T19:20" is UTC in all our logs.
export function isoOf(s: string | undefined): string | null {
  if (!s) return null;
  const t = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(s) ? s + (s.length === 16 ? ":00Z" : "Z") : s;
  const ms = Date.parse(t);
  return isFinite(ms) ? new Date(ms).toISOString() : null;
}
export function csvRows(kind: string, text: string, idCols: number[], tsCol: number): Row[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = lines[0].split(",");
  return lines.slice(1).map((l) => {
    const c = l.split(","), data: Record<string, unknown> = {};
    c.forEach((v, i) => { data[head[i] || `c${i}`] = v; });
    return { kind, row_id: idCols.map((i) => c[i] ?? "").join("|"), ts: isoOf(c[tsCol]), data, raw: l };
  }).filter((r) => r.row_id.replace(/\|/g, ""));
}

async function deals(): Promise<Row[]> {
  if (!ACC || !MA_TOKEN) return [];
  if (maPausedUntil()) return []; // v9.10/v0.4: skip while MetaApi is cooling down
  const a = new Date(Date.now() - 14 * 86400_000).toISOString(), b = new Date(Date.now() + 3600_000).toISOString();
  const r = await fetch(`https://mt-client-api-v1.${REGION}.agiliumtrade.ai/users/current/accounts/${ACC}/history-deals/time/${a}/${b}`, { headers: { "auth-token": MA_TOKEN, Accept: "application/json" }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) { maNote(r.status, "/history-deals", ACC, REGION, await r.text().catch(() => ""), r.headers.get("retry-after")); throw new Error(`deals HTTP ${r.status}`); }
  const j: any = await r.json();
  return (Array.isArray(j) ? j : j.deals ?? []).map((d: any) => ({ kind: "deal", row_id: String(d.id ?? `${d.time}|${d.positionId}|${d.type}`), ts: isoOf(d.time), data: d, raw: JSON.stringify(d) }));
}

async function syncOnce(srcs: ArchiveSrc[]) {
  for (const s of srcs) {
    try {
      if (!existsSync(s.path)) continue;
      const n = await push(csvRows(s.kind, readFileSync(s.path, "utf8"), s.idCols, s.tsCol));
      if (n) console.log(`ARCHIVE ${s.kind}: ${n} new/changed rows saved`);
    } catch (e) { console.log(`ARCHIVE ${s.kind} failed:`, scrub(e)); }
  }
  try { const n = await push(await deals()); if (n) console.log(`ARCHIVE deal: ${n} new/changed rows saved`); } catch (e) { console.log("ARCHIVE deal failed:", scrub(e)); }
}

export function archiveStart(srcs: ArchiveSrc[]): void {
  if (!DB) { console.log("Archive: off (set ARCHIVE_DB_URL)"); return; }
  console.log(`Archive: on, every ${EVERY / 60000} min (${srcs.map((s) => s.kind).join(", ")}, deal)`);
  void (async () => {
    await new Promise((r) => setTimeout(r, 20_000));
    for (;;) { try { await syncOnce(srcs); } catch (e) { console.log("ARCHIVE error:", scrub(e)); } await new Promise((r) => setTimeout(r, EVERY)); }
  })();
}
