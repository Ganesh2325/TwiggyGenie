import { Pool } from "pg";
import type { DB } from "./db.ts";

const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL, description TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, rating DOUBLE PRECISION NOT NULL,
  open_hours TEXT NOT NULL, is_open INTEGER NOT NULL, price_band INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  veg_type TEXT NOT NULL, jain_friendly INTEGER NOT NULL, spice_level INTEGER NOT NULL, allergens TEXT NOT NULL,
  price INTEGER NOT NULL, prep_minutes INTEGER NOT NULL, rating DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_by_restaurant ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT, name TEXT NOT NULL, diet TEXT NOT NULL,
  allergens TEXT NOT NULL, budget INTEGER, address TEXT NOT NULL, city TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id), restaurant_id TEXT NOT NULL REFERENCES restaurants(id)
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL, added_by TEXT, PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), cart_hash TEXT NOT NULL,
  constraints TEXT NOT NULL, acknowledged INTEGER NOT NULL, expires_at BIGINT NOT NULL, used_at BIGINT
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), restaurant_id TEXT NOT NULL,
  restaurant_name TEXT NOT NULL, items TEXT NOT NULL, total INTEGER NOT NULL, address TEXT NOT NULL,
  status TEXT NOT NULL, eta_minutes INTEGER NOT NULL, created_at BIGINT NOT NULL, next_step_at BIGINT
);
CREATE INDEX IF NOT EXISTS orders_by_user ON orders(user_id, created_at);
CREATE TABLE IF NOT EXISTS group_links (
  code TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_logs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), conversation_id TEXT NOT NULL,
  message TEXT NOT NULL, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_logs_by_time ON chat_logs(created_at DESC);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS chats_by_user ON chats(user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL, content TEXT NOT NULL, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_by_chat ON chat_messages(chat_id, created_at ASC);
`;

const SYNC_TABLES = [
  "users",
  "tokens",
  "carts",
  "cart_items",
  "confirmations",
  "orders",
  "group_links",
  "chat_logs",
  "chats",
  "chat_messages",
] as const;

function toPgSql(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function isWriteQuery(sql: string): boolean {
  return /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql);
}

export interface NeonHandle {
  close: () => Promise<void>;
}

/**
 * Connects to Neon PostgreSQL, ensures schema & seed data exist, hydrates local state,
 * and mirrors all subsequent write queries to Neon in order.
 */
export async function connectNeon(db: DB, connectionString: string): Promise<NeonHandle> {
  const pool = new Pool({ connectionString, idleTimeoutMillis: 30_000, keepAlive: true });
  pool.on("error", (err) => {
    console.error("Neon pool idle client error:", err.message);
  });
  await pool.query(PG_SCHEMA);

  // Seed restaurants & dishes into Neon if empty
  const { rows: countRows } = await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM restaurants");
  if (countRows[0].n === 0) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const restaurants = db.prepare("SELECT * FROM restaurants").all() as any[];
      if (restaurants.length) {
        await client.query(
          `INSERT INTO restaurants
           SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
           FROM json_to_recordset($1::json) AS x(
             id text, name text, city text, cuisine text, description text,
             lat double precision, lng double precision, rating double precision,
             open_hours text, is_open integer, price_band integer
           ) ON CONFLICT (id) DO NOTHING`,
          [JSON.stringify(restaurants)],
        );
      }
      const dishes = db.prepare("SELECT * FROM dishes").all() as any[];
      if (dishes.length) {
        await client.query(
          `INSERT INTO dishes
           SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
           FROM json_to_recordset($1::json) AS x(
             id text, restaurant_id text, name text, veg_type text, jain_friendly integer,
             spice_level integer, allergens text, price integer, prep_minutes integer, rating double precision
           ) ON CONFLICT (id) DO NOTHING`,
          [JSON.stringify(dishes)],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  // Hydrate user/runtime tables from Neon into local DB so restarts preserve state
  for (const table of SYNC_TABLES) {
    const { rows } = await pool.query(`SELECT * FROM ${table}`);
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    const placeholders = cols.map(() => "?").join(",");
    const stmt = db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(",")}) VALUES (${placeholders})`);
    for (const row of rows) {
      stmt.run(...cols.map((c) => row[c]));
    }
  }

  // Push any existing local rows (e.g. guest users created before Neon was wired) up to Neon
  for (const table of SYNC_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all() as any[];
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(",");
    const pgInsert = `INSERT INTO ${table} (${cols.join(",")}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
    for (const row of rows) {
      await pool.query(pgInsert, cols.map((c) => row[c]));
    }
  }

  // Mirror all subsequent SQLite write operations to Neon in serialized order
  let queue: Promise<void> = Promise.resolve();
  const origPrepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const stmt = origPrepare(sql);
    if (!isWriteQuery(sql)) return stmt;
    const pgSql = toPgSql(sql);
    const origRun = stmt.run.bind(stmt);
    stmt.run = (...args: any[]) => {
      const res = origRun(...args);
      queue = queue
        .then(() => pool.query(pgSql, args).then(() => undefined))
        .catch((err) => {
          console.error("Neon sync error:", err.message);
        });
      return res;
    };
    return stmt;
  }) as typeof db.prepare;

  const { rows: chatCount } = await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM chat_logs");
  console.log(`Neon PostgreSQL: connected (${countRows[0].n || "seeded"} restaurants, ${chatCount[0].n} chat logs)`);

  return {
    close: async () => {
      await queue;
      await pool.end();
    },
  };
}
