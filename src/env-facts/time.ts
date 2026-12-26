/**
 * Offset-aware ISO8601 at second precision (e.g. `2026-08-06T16:47:44+09:00`).
 * Deliberately NOT `Date.toISOString()` (always UTC `Z`, the wrong canonical form for the
 * env preamble's datetime rule).
 */
export function nowIsoOffset(now: Date = new Date()): string {
  const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  const y = now.getFullYear();
  const mo = pad2(now.getMonth() + 1);
  const d = pad2(now.getDate());
  const h = pad2(now.getHours());
  const mi = pad2(now.getMinutes());
  const s = pad2(now.getSeconds());
  const offsetTotal = -now.getTimezoneOffset();
  const sign = offsetTotal >= 0 ? "+" : "-";
  const abs = Math.abs(offsetTotal);
  const offH = pad2(Math.floor(abs / 60));
  const offM = pad2(abs % 60);
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${sign}${offH}:${offM}`;
}
