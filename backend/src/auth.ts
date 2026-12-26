import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { DB } from "./db.ts";
import { AppError } from "./errors.ts";
import { DIETS, normalizeAllergens, type Diet } from "./safety.ts";

export interface User {
  id: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  address: string;
  city: string;
  lat: number;
  lng: number;
}

export interface ProfileInput {
  name?: unknown; diet?: unknown; allergens?: unknown; budget?: unknown;
  address?: unknown; city?: unknown; lat?: unknown; lng?: unknown;
}

const TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function sanitizeText(raw: unknown, fallback: string, maxLen: number): string {
  const cleaned = String(raw ?? fallback)
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || fallback).slice(0, maxLen);
}

function validateEmail(raw: unknown): string {
  const mail = String(raw ?? "").replace(/[\u0000-\u001F\u007F]/g, "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || mail.length > 120) {
    throw new AppError("INVALID_EMAIL", "enter a valid email");
  }
  return mail;
}

function validatePassword(raw: unknown): string {
  if (typeof raw !== "string" || raw.length < 8 || raw.length > 200) {
    throw new AppError("WEAK_PASSWORD", "password must be 8 to 200 characters");
  }
  return raw;
}

export function cities(db: DB): { city: string; lat: number; lng: number }[] {
  return db.prepare("SELECT city, AVG(lat) AS lat, AVG(lng) AS lng FROM restaurants GROUP BY city ORDER BY city").all() as any;
}

function parseProfile(db: DB, input: ProfileInput, current?: User): Omit<User, "id" | "email"> {
  const fail = (message: string) => { throw new AppError("INVALID_PROFILE", message); };
  const diet = (input.diet ?? current?.diet) as Diet;
  if (!DIETS.includes(diet)) fail(`diet must be one of ${DIETS.join(", ")}`);

  const allergens = input.allergens ?? current?.allergens ?? [];
  if (!Array.isArray(allergens) || allergens.length > 20 || allergens.some((a) => typeof a !== "string" || a.length > 30))
    fail("allergens must be a list of short strings");

  const wanted = String(input.city ?? current?.city ?? "").trim().toLowerCase();
  const city = cities(db).find((c) => c.city.toLowerCase() === wanted || (wanted === "bangalore" && c.city === "Bengaluru"));
  if (!city) fail(`city must be one of ${cities(db).map((c) => c.city).join(", ")}`);

  const rawBudget = input.budget === undefined ? current?.budget ?? null : input.budget;
  const budget = rawBudget === null || rawBudget === "" ? null : Number(rawBudget);
  if (budget !== null && !(budget > 0 && budget <= 100_000)) fail("budget must be between 1 and 100000");

  // Keep saved coordinates unless the city changes or new ones are supplied.
  const sameCity = current?.city === city!.city;
  const lat = input.lat != null && input.lat !== "" ? Number(input.lat) : sameCity ? current!.lat : city!.lat;
  const lng = input.lng != null && input.lng !== "" ? Number(input.lng) : sameCity ? current!.lng : city!.lng;
  if (!(Math.abs(lat - city!.lat) < 0.6 && Math.abs(lng - city!.lng) < 0.6)) fail(`the location must be inside ${city!.city}`);

  return {
    name: sanitizeText(input.name, current?.name ?? "Guest", 60),
    diet,
    allergens: normalizeAllergens(allergens as string[]),
    budget: budget === null ? null : Math.round(budget),
    address: sanitizeText(input.address, current?.address ?? "City centre", 200),
    city: city!.city,
    lat,
    lng,
  };
}

function hashPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

function insertUser(db: DB, p: Omit<User, "id" | "email">, email: string | null, passwordHash: string | null): string {
  const id = randomUUID();
  db.prepare("INSERT INTO users VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
    id, email, passwordHash, p.name, p.diet, JSON.stringify(p.allergens), p.budget, p.address, p.city, p.lat, p.lng, Date.now());
  return id;
}

export function issueToken(db: DB, userId: string): string {
  const token = `twg_${randomBytes(32).toString("base64url")}`;
  db.prepare("INSERT INTO tokens VALUES (?,?,?)").run(sha256(token), userId, Date.now() + TOKEN_TTL_MS);
  return token;
}

export function revokeToken(db: DB, token: string): void {
  db.prepare("DELETE FROM tokens WHERE token_hash = ?").run(sha256(token));
}

export function signup(db: DB, email: unknown, password: unknown, profile: ProfileInput): string {
  const mail = validateEmail(email);
  const pass = validatePassword(password);
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(mail)) throw new AppError("EMAIL_TAKEN", "email already registered", 409);
  return issueToken(db, insertUser(db, parseProfile(db, profile), mail, hashPassword(pass)));
}

export function login(db: DB, email: unknown, password: unknown): string {
  const mail = validateEmail(email);
  const pass = validatePassword(password);
  const row = db.prepare("SELECT id, password_hash FROM users WHERE email = ?").get(mail) as any;
  // Hash even for unknown emails so response time does not reveal which emails exist.
  const stored: string = row?.password_hash ?? hashPassword("unused");
  const [salt, hash] = stored.split(":");
  const attempt = scryptSync(pass, salt, 64);
  if (!row || !timingSafeEqual(attempt, Buffer.from(hash, "hex"))) throw new AppError("BAD_CREDENTIALS", "wrong email or password", 401);
  return issueToken(db, row.id);
}

/** Creates a throwaway user for automated tests (POST /api/eval/token). */
export function createEvalUser(db: DB, profile: ProfileInput): string {
  return issueToken(db, insertUser(db, parseProfile(db, { name: "Eval user", ...profile }), null, null));
}

export function userForToken(db: DB, token: string): User | null {
  const row = db.prepare(
    "SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.expires_at > ?",
  ).get(sha256(token), Date.now()) as any;
  return row ? toUser(row) : null;
}

export function getUser(db: DB, id: string): User {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as any;
  if (!row) throw new AppError("NOT_FOUND", "user not found", 404);
  return toUser(row);
}

export function updateProfile(db: DB, user: User, input: ProfileInput): User {
  const p = parseProfile(db, input, user);
  db.prepare("UPDATE users SET name=?, diet=?, allergens=?, budget=?, address=?, city=?, lat=?, lng=? WHERE id=?").run(
    p.name, p.diet, JSON.stringify(p.allergens), p.budget, p.address, p.city, p.lat, p.lng, user.id);
  return getUser(db, user.id);
}

function toUser(row: any): User {
  const { password_hash, created_at, ...user } = row;
  return { ...user, allergens: JSON.parse(row.allergens) };
}
