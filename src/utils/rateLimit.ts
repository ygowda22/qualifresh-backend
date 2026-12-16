// A small in-memory rate limiter (one server process; it resets when the server restarts).
// hit(key) → true while the key is under `max` calls in the last `windowMs`.
import type { Request } from "express";

export function makeLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  let lastSweep = Date.now();
  return function hit(key: string, now: number = Date.now()): boolean {
    if (now - lastSweep > windowMs) { // forget old keys now and then, so memory stays small
      for (const [k, list] of hits) if (!list.length || now - list[list.length - 1] > windowMs) hits.delete(k);
      lastSweep = now;
    }
    const list = (hits.get(key) || []).filter(t => now - t < windowMs);
    if (list.length >= max) { hits.set(key, list); return false; }
    list.push(now); hits.set(key, list);
    return true;
  };
}

/** The caller's IP: the first X-Forwarded-For entry (Render's proxy), else the socket address. */
export function clientIp(req: Request): string {
  const fwd = req.headers["x-forwarded-for"];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || "").split(",")[0].trim();
  return (first || req.socket?.remoteAddress || "unknown").slice(0, 64);
}
