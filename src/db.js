import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SCHEMA_VERSION = 3;
export const VISIBLE_SEED = 0x5eed1234;
export const HIDDEN_SEED = 0x9e3779b9;
export const BASE_COUNTS = Object.freeze({ customers: 25_000, orders: 75_000, items: 150_000 });
export const TOTAL_ROWS = BASE_COUNTS.customers + BASE_COUNTS.orders + BASE_COUNTS.items;

const DAY_MS = 86_400_000;
const CUSTOMER_EPOCH = Date.UTC(2023, 0, 1);
const ORDER_EPOCH = Date.UTC(2024, 0, 1);

const STATES = ['CA', 'CA', 'CA', 'NY', 'NY', 'TX', 'TX', 'FL', 'WA', 'IL', 'CO', 'MA', 'OR', 'GA'];
const SEGMENTS = [
  ['enterprise', 6],
  ['midmarket', 18],
  ['smb', 46],
  ['consumer', 30],
];
const STATUSES = [
  ['paid', 34],
  ['shipped', 22],
  ['pending', 18],
  ['cancelled', 15],
  ['refunded', 11],
];
const CHANNELS = [
  ['web', 40],
  ['mobile', 25],
  ['phone', 15],
  ['partner', 10],
  [null, 10],
];
const CREDIT_LIMITS = [500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6500, 8000, 9500, 12000];
const DISCOUNTS = [0, 0.05, 0.1, 0.15, 0.2, 0.25];
const FIRST_NAMES = [
  'Ava', 'Liam', 'Mia', 'Noah', 'Zoe', 'Ethan', 'Iris', 'Owen', 'Nora', 'Kai',
  'Lena', 'Milo', 'Ada', 'Theo', 'Ruth', 'Finn', 'Cleo', 'Arlo', 'June', 'Remy',
  'Sana', 'Dev', 'Maya', 'Omar', 'Leah', 'Nico', 'Priya', 'Jonas', 'Tara', 'Emil',
  'Rosa', 'Hugo', 'Alma', 'Nael', 'Esme', 'Ivo', 'Lina', 'Mira', 'Pax', 'Sol',
];
const LAST_NAMES = [
  'Shah', 'Chen', 'Patel', 'Garcia', 'Kim', 'Okafor', 'Silva', 'Novak', 'Rahman', 'Ito',
  'Mensah', 'Costa', 'Haddad', 'Kaur', 'Lopez', 'Mbeki', 'Sato', 'Vargas', 'Yilmaz', 'Zhou',
];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function int(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick(rng, values) {
  return values[Math.floor(rng() * values.length)];
}

function pickWeighted(rng, values) {
  const total = values.reduce((sum, [, weight]) => sum + weight, 0);
  let ticket = rng() * total;
  for (const [value, weight] of values) {
    ticket -= weight;
    if (ticket <= 0) return value;
  }
  return values[values.length - 1][0];
}

function dateBetween(rng, epoch, minDay, maxDay) {
  const day = int(rng, minDay, maxDay);
  return new Date(epoch + day * DAY_MS).toISOString().slice(0, 10);
}

export function countsFor(scale = 1) {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    customers: Math.max(1, Math.round(BASE_COUNTS.customers * safeScale)),
    orders: Math.max(1, Math.round(BASE_COUNTS.orders * safeScale)),
    items: Math.max(1, Math.round(BASE_COUNTS.items * safeScale)),
  };
}

export function seedFingerprint(seed) {
  return createHash('sha256').update(`queryswarm:${seed >>> 0}`).digest('hex').slice(0, 16);
}

function tableHasExpectedMeta(db, { seed, scale }) {
  const exists = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  if (!exists) return false;
  const rows = db.prepare('SELECT key, value FROM meta').all();
  const meta = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  return (
    Number(meta.schemaVersion) === SCHEMA_VERSION &&
    Number(meta.seed) === (seed >>> 0) &&
    Number(meta.scale) === scale
  );
}

/**
 * Build (or reuse) a deterministic SQLite file. The same seed and scale always
 * produce the same rows, including NULLs, duplicate names/SKUs and value ties.
 */
export function buildDatabase({ file, seed, scale = 1, force = false }) {
  if (!file) throw new Error('buildDatabase requires a file path');
  mkdirSync(dirname(file), { recursive: true });
  if (force && existsSync(file)) {
    for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(`${file}${suffix}`, { force: true });
  }

  const db = new DatabaseSync(file);
  const counts = countsFor(scale);
  const reused = !force && tableHasExpectedMeta(db, { seed: seed >>> 0, scale });

  if (reused) {
    db.close();
    return { file, seed: seed >>> 0, seedFingerprint: seedFingerprint(seed), scale, counts, reused: true };
  }

  db.exec(`
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = OFF;
    DROP TABLE IF EXISTS items;
    DROP TABLE IF EXISTS orders;
    DROP TABLE IF EXISTS customers;
    DROP TABLE IF EXISTS meta;
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT,
      state TEXT NOT NULL,
      segment TEXT NOT NULL,
      created_at TEXT NOT NULL,
      credit_limit INTEGER
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      channel TEXT,
      created_at TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      note TEXT
    );
    CREATE TABLE items (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL,
      sku TEXT NOT NULL,
      qty INTEGER NOT NULL,
      unit_price_cents INTEGER NOT NULL,
      discount REAL
    );
    CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const rngCustomers = mulberry32((seed ^ 0xa5a5a5a5) >>> 0);
  const rngOrders = mulberry32((seed ^ 0x5a5a5a5a) >>> 0);
  const rngItems = mulberry32((seed ^ 0x3c3c3c3c) >>> 0);

  const insertCustomer = db.prepare(
    'INSERT INTO customers (id, name, email, state, segment, created_at, credit_limit) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insertOrder = db.prepare(
    'INSERT INTO orders (id, customer_id, status, channel, created_at, total_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insertItem = db.prepare(
    'INSERT INTO items (id, order_id, sku, qty, unit_price_cents, discount) VALUES (?, ?, ?, ?, ?, ?)',
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    for (let id = 1; id <= counts.customers; id += 1) {
      const first = pick(rngCustomers, FIRST_NAMES);
      const last = pick(rngCustomers, LAST_NAMES);
      const email = rngCustomers() < 0.08 ? null : `user${id % Math.max(10, Math.floor(counts.customers / 6))}@example.com`;
      insertCustomer.run(
        id,
        `${first} ${last}`,
        email,
        pick(rngCustomers, STATES),
        pickWeighted(rngCustomers, SEGMENTS),
        dateBetween(rngCustomers, CUSTOMER_EPOCH, 0, 1020),
        rngCustomers() < 0.18 ? null : pick(rngCustomers, CREDIT_LIMITS),
      );
    }

    for (let id = 1; id <= counts.orders; id += 1) {
      insertOrder.run(
        id,
        1 + int(rngOrders, 0, counts.customers - 1),
        pickWeighted(rngOrders, STATUSES),
        pickWeighted(rngOrders, CHANNELS),
        dateBetween(rngOrders, ORDER_EPOCH, 0, 715),
        100 + int(rngOrders, 0, 499_900),
        rngOrders() < 0.35 ? null : `note ${int(rngOrders, 1, 50)}`,
      );
    }

    for (let id = 1; id <= counts.items; id += 1) {
      insertItem.run(
        id,
        1 + int(rngItems, 0, counts.orders - 1),
        `SKU-${String(int(rngItems, 0, 349)).padStart(3, '0')}`,
        1 + int(rngItems, 0, 9),
        100 + int(rngItems, 0, 199_900),
        rngItems() < 0.45 ? null : pick(rngItems, DISCOUNTS),
      );
    }

    const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    insertMeta.run('schemaVersion', String(SCHEMA_VERSION));
    insertMeta.run('seed', String(seed >>> 0));
    insertMeta.run('seedFingerprint', seedFingerprint(seed));
    insertMeta.run('scale', String(scale));
    insertMeta.run('customers', String(counts.customers));
    insertMeta.run('orders', String(counts.orders));
    insertMeta.run('items', String(counts.items));
    insertMeta.run('builtAt', new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  db.close();
  return { file, seed: seed >>> 0, seedFingerprint: seedFingerprint(seed), scale, counts, reused: false };
}

export function authorizer(actionCode) {
  const ALLOWED = new Set([
    20, // SQLITE_READ
    21, // SQLITE_SELECT
    31, // SQLITE_FUNCTION
    33, // SQLITE_RECURSIVE
  ]);
  return ALLOWED.has(actionCode) ? 0 : 1;
}

export function openReadOnly(file, { authorize = true } = {}) {
  if (!existsSync(file)) throw new Error(`database file does not exist: ${file}`);
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA query_only = ON');
  if (authorize && typeof db.setAuthorizer === 'function') db.setAuthorizer(authorizer);
  return db;
}

export function ensureDatabases(dataDir, { scale = 1, force = false } = {}) {
  const visible = buildDatabase({
    file: join(dataDir, 'visible.db'),
    seed: VISIBLE_SEED,
    scale,
    force,
  });
  const hidden = buildDatabase({
    file: join(dataDir, 'hidden.db'),
    seed: HIDDEN_SEED,
    scale,
    force,
  });
  return { visible, hidden };
}

export function describeDatabase(db) {
  const counts = db.prepare(
    'SELECT (SELECT COUNT(*) FROM customers) AS customers, (SELECT COUNT(*) FROM orders) AS orders, (SELECT COUNT(*) FROM items) AS items',
  ).get();
  return { ...counts, total: counts.customers + counts.orders + counts.items };
}

export function closeDatabase(db) {
  try {
    db.close();
  } catch {
    // already closed
  }
}
