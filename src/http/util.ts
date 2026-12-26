import { AppError } from "../errors.ts";
import { config } from "../config.ts";

export const COOKIE = "twiggy_session";

export async function readJson(req: any, limit = 64 * 1024): Promise<any> {
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json"))
    throw new AppError("UNSUPPORTED_MEDIA_TYPE", "send application/json", 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new AppError("PAYLOAD_TOO_LARGE", "request body too large", 413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (value === null || typeof value !== "object") throw new Error("not an object");
    return value;
  } catch {
    throw new AppError("BAD_JSON", "invalid JSON body");
  }
}

export function send(res: any, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

export function bearer(req: any): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
  return match ? match[1] : null;
}

/** Bearer header for API clients, HttpOnly cookie for the web app. */
export function requestToken(req: any): string | null {
  const cookie = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "");
  return bearer(req) ?? cookie?.[1] ?? null;
}

export function sessionCookie(req: any, token: string, maxAge = 30 * 24 * 3600): string {
  const secure = req.headers["x-forwarded-proto"] === "https" || config.publicUrl.startsWith("https:") ? "; Secure" : "";
  return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
}

/** Browsers send Origin; reject other sites (CSRF and DNS rebinding). Non-browser clients send none. */
export function originAllowed(req: any): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = new URL(origin).host;
    if (config.publicUrl && host === new URL(config.publicUrl).host) return true;
    return host === req.headers.host || /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host); // MCP Inspector runs on localhost
  } catch {
    return false;
  }
}

const hits = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(req: any, bucket: string, perMinute: number): void {
  const forwarded = !config.trustProxy ? "" : String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim();
  const key = `${bucket}:${forwarded || req.socket.remoteAddress}`;
  const now = Date.now();
  let entry = hits.get(key);
  if (!entry || entry.resetAt < now) {
    if (hits.size > 10_000) hits.clear();
    hits.set(key, (entry = { count: 0, resetAt: now + 60_000 }));
  }
  if (++entry.count > perMinute) throw new AppError("RATE_LIMITED", "too many requests, try again in a minute", 429);
}
