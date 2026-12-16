// MetaApi guard (gold v9.10 / FX v0.4). MetaApi blocks the whole token with HTTP 429 when too many calls hit
// "not found" (unknown account, symbol or region). After a 429 every trade-account call pauses (no requests sent)
// so the block can clear, instead of retrying into it. Every 404 is logged with account, region and path so the
// cause shows up in the Railway log.
let pausedUntil = 0, lastWarn = 0;
const dxb = (ms: number) => new Date(ms + 4 * 3600_000).toISOString().slice(11, 16);
export const maPausedUntil = () => (pausedUntil > Date.now() ? pausedUntil : 0);
export function maPauseMsg(): string { return `MetaApi is cooling down after a rate-limit block (until ~${dxb(pausedUntil)} Dubai). Tap Try again after that.`; }
export function maNote(status: number, path: string, acc: string, region: string, body: string, retryAfter: string | null, notify?: (t: string) => unknown): void {
  const where = `account ${acc.slice(0, 8)}… region ${region} ${path.split("?")[0]}`;
  if (status === 404) console.log(`MAGUARD 404 NotFound: ${where} — ${body.slice(0, 140)}`);
  if (status === 429) {
    const ra = Number(retryAfter);
    pausedUntil = Date.now() + Math.max(isFinite(ra) && ra > 0 ? ra * 1000 : 0, 10 * 60_000);
    console.log(`MAGUARD 429: ${where} — pausing MetaApi trade calls until ${dxb(pausedUntil)} Dubai`);
    if (notify && Date.now() - lastWarn > 3600_000) { lastWarn = Date.now(); void Promise.resolve(notify(`⏸ MetaApi rate-limit block (429). Trade calls paused until ~${dxb(pausedUntil)} Dubai so it can clear. Alerts keep coming; Place-trade will work again after that.`)).catch(() => {}); }
  }
}
