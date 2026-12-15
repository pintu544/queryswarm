/**
 * The 12 slow packs. `referenceSql` is a hand-written oracle used by tests and
 * by the benchmark script — it is never shown to a model and is not a fallback.
 * Four packs are held out of the UI rotation so the demo sweep cannot be tuned
 * against every pack.
 */
export const SCHEMA_HINT = `SQLite, no indexes beyond INTEGER PRIMARY KEY.
customers(id, name, email, state, segment, created_at, credit_limit)
orders(id, customer_id, status, channel, created_at, total_cents, note)
items(id, order_id, sku, qty, unit_price_cents, discount)
Dates are TEXT 'YYYY-MM-DD'. Money is integer cents. NULLs and duplicate values exist.`;

const packs = [
  {
    id: 'correlated-scalar',
    title: 'Correlated scalar subqueries',
    tag: 'correlated',
    description: 'Two correlated subqueries rescan orders for every enterprise customer in Texas.',
    slowSql: `SELECT c.id, c.name,
  (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS order_count,
  (SELECT COALESCE(SUM(o.total_cents), 0) FROM orders o WHERE o.customer_id = c.id) AS order_total_cents
FROM customers c
WHERE c.segment = 'enterprise' AND c.state = 'TX'`,
    referenceSql: `SELECT c.id, c.name, COUNT(o.id) AS order_count,
  COALESCE(SUM(o.total_cents), 0) AS order_total_cents
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE c.segment = 'enterprise' AND c.state = 'TX'
GROUP BY c.id, c.name`,
    ordered: false,
  },
  {
    id: 'anti-join-rescan',
    title: 'Anti-join rescan',
    tag: 'anti-join',
    description: 'NOT EXISTS rescans all orders for every enterprise customer; NULL email and segment filters must survive.',
    slowSql: `SELECT c.id, c.email
FROM customers c
WHERE c.email IS NOT NULL
  AND c.segment = 'enterprise'
  AND c.state IN ('CA', 'NY')
  AND NOT EXISTS (
    SELECT 1 FROM orders o
    WHERE o.customer_id = c.id
      AND o.status = 'cancelled' AND o.total_cents > 200000
  )`,
    referenceSql: `SELECT c.id, c.email
FROM customers c
LEFT JOIN (SELECT DISTINCT customer_id FROM orders WHERE status = 'cancelled' AND total_cents > 200000) x
  ON x.customer_id = c.id
WHERE c.email IS NOT NULL
  AND c.segment = 'enterprise'
  AND c.state IN ('CA', 'NY')
  AND x.customer_id IS NULL`,
    ordered: false,
  },
  {
    id: 'function-where',
    title: 'Function in WHERE',
    tag: 'function',
    description: 'strftime is evaluated on every order row instead of using a date range.',
    slowSql: `SELECT COUNT(*) AS n, SUM(o.total_cents) AS revenue_cents
FROM orders o
WHERE strftime('%Y', o.created_at) = '2025'`,
    referenceSql: `SELECT COUNT(*) AS n, SUM(o.total_cents) AS revenue_cents
FROM orders o
WHERE o.created_at >= '2025-01-01' AND o.created_at < '2026-01-01'`,
    ordered: false,
  },
  {
    id: 'above-avg-correlated',
    title: 'Above-average, recomputed per row',
    tag: 'correlated',
    description: 'The customer average is recomputed for every paid order in the month slice.',
    slowSql: `SELECT o.id, o.total_cents
FROM orders o
WHERE o.status = 'paid'
  AND o.created_at BETWEEN '2025-06-01' AND '2025-06-30'
  AND o.total_cents > (SELECT AVG(o2.total_cents) FROM orders o2 WHERE o2.customer_id = o.customer_id)`,
    referenceSql: `SELECT o.id, o.total_cents
FROM orders o
JOIN (SELECT customer_id, AVG(total_cents) AS a FROM orders GROUP BY customer_id) x
  ON x.customer_id = o.customer_id
WHERE o.status = 'paid'
  AND o.created_at BETWEEN '2025-06-01' AND '2025-06-30'
  AND o.total_cents > x.a`,
    ordered: false,
  },
  {
    id: 'scalar-per-row',
    title: 'Scalar subquery per row',
    tag: 'correlated',
    description: 'Item counts are recomputed per order row inside a one-month slice.',
    slowSql: `SELECT o.id, o.total_cents,
  (SELECT COUNT(*) FROM items i WHERE i.order_id = o.id) AS item_count
FROM orders o
WHERE o.status = 'paid'
  AND o.created_at BETWEEN '2025-03-01' AND '2025-03-31'`,
    referenceSql: `SELECT o.id, o.total_cents, COUNT(i.id) AS item_count
FROM orders o
LEFT JOIN items i ON i.order_id = o.id
WHERE o.status = 'paid'
  AND o.created_at BETWEEN '2025-03-01' AND '2025-03-31'
GROUP BY o.id, o.total_cents`,
    ordered: false,
  },
  {
    id: 'latest-order-correlated',
    title: 'Latest order per customer',
    tag: 'correlated',
    description: 'MAX(created_at) rescans orders per customer; customers with no orders must keep NULL.',
    slowSql: `SELECT c.id,
  (SELECT MAX(o.created_at) FROM orders o WHERE o.customer_id = c.id) AS last_order
FROM customers c
WHERE c.segment = 'midmarket' AND c.state = 'CA'`,
    referenceSql: `SELECT c.id, MAX(o.created_at) AS last_order
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE c.segment = 'midmarket' AND c.state = 'CA'
GROUP BY c.id`,
    ordered: false,
  },
  {
    id: 'count-threshold-correlated',
    title: 'Count threshold per customer',
    tag: 'held-out',
    description: 'A correlated COUNT runs per enterprise customer in Texas. Held out of the UI rotation.',
    slowSql: `SELECT c.id
FROM customers c
WHERE c.segment = 'enterprise' AND c.state = 'TX'
  AND (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id AND o.status IN ('paid', 'shipped')) > 2`,
    referenceSql: `SELECT c.id
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE c.segment = 'enterprise' AND c.state = 'TX'
  AND o.status IN ('paid', 'shipped')
GROUP BY c.id
HAVING COUNT(*) > 2`,
    ordered: false,
    heldOut: true,
  },
  {
    id: 'channels-per-state',
    title: 'Channels per state, recomputed',
    tag: 'held-out',
    description: 'COUNT(DISTINCT channel) is recomputed per state over a full join. Held out of the UI rotation.',
    slowSql: `SELECT c.state,
  (SELECT COUNT(DISTINCT o.channel) FROM orders o JOIN customers c2 ON c2.id = o.customer_id WHERE c2.state = c.state) AS channels
FROM (SELECT DISTINCT state FROM customers) c`,
    referenceSql: `SELECT c.state, COUNT(DISTINCT o.channel) AS channels
FROM customers c
JOIN orders o ON o.customer_id = c.id
GROUP BY c.state`,
    ordered: false,
    heldOut: true,
  },
  {
    id: 'left-join-having',
    title: 'LEFT JOIN where INNER is enough',
    tag: 'join',
    description: 'HAVING drops empty groups, so the outer join only adds NULL checks.',
    slowSql: `SELECT c.state, COUNT(o.id) AS n, SUM(o.total_cents) AS spend_cents
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE c.segment != 'enterprise'
GROUP BY c.state
HAVING COUNT(o.id) > 10`,
    referenceSql: `SELECT c.state, COUNT(*) AS n, SUM(o.total_cents) AS spend_cents
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE c.segment != 'enterprise'
GROUP BY c.state
HAVING COUNT(*) > 10`,
    ordered: false,
  },
  {
    id: 'double-aggregate',
    title: 'Double aggregation',
    tag: 'aggregate',
    description: 'A joined row set is grouped twice: once per customer, then averaged.',
    slowSql: `SELECT ROUND(AVG(t.cnt), 2) AS avg_orders
FROM (
  SELECT o.customer_id, COUNT(*) AS cnt
  FROM orders o
  JOIN items i ON i.order_id = o.id
  WHERE o.created_at < '2025-01-01'
  GROUP BY o.customer_id
) t`,
    referenceSql: `SELECT ROUND(AVG(t.cnt), 2) AS avg_orders
FROM (
  SELECT o.customer_id, SUM(iq.c) AS cnt
  FROM orders o
  JOIN (SELECT i.order_id, COUNT(*) AS c FROM items i GROUP BY i.order_id) iq
    ON iq.order_id = o.id
  WHERE o.created_at < '2025-01-01'
  GROUP BY o.customer_id
) t`,
    ordered: false,
  },
  {
    id: 'above-channel-avg',
    title: 'Above channel average',
    tag: 'held-out',
    description: 'Channel average recomputed per shipped order; NULL channel rows must stay excluded. Held out of the UI rotation.',
    slowSql: `SELECT o.id, o.total_cents
FROM orders o
WHERE o.status = 'shipped'
  AND o.created_at BETWEEN '2025-09-01' AND '2025-09-30'
  AND o.total_cents > (SELECT AVG(o2.total_cents) FROM orders o2 WHERE o2.channel = o.channel)`,
    referenceSql: `SELECT o.id, o.total_cents
FROM orders o
JOIN (SELECT channel, AVG(total_cents) AS a FROM orders GROUP BY channel) x
  ON x.channel = o.channel
WHERE o.status = 'shipped'
  AND o.created_at BETWEEN '2025-09-01' AND '2025-09-30'
  AND o.total_cents > x.a`,
    ordered: false,
    heldOut: true,
  },
  {
    id: 'topn-ordered',
    title: 'Top-N after a function filter',
    tag: 'held-out',
    description: 'A year-long function filter feeds a sorted top 50. Held out of the UI rotation.',
    slowSql: `SELECT o.id, o.total_cents
FROM orders o
WHERE strftime('%Y', o.created_at) = '2025'
  AND o.status IN ('paid', 'shipped')
ORDER BY o.total_cents DESC, o.id ASC
LIMIT 50`,
    referenceSql: `SELECT o.id, o.total_cents
FROM orders o
WHERE o.created_at >= '2025-01-01' AND o.created_at < '2026-01-01'
  AND o.status IN ('paid', 'shipped')
ORDER BY o.total_cents DESC, o.id ASC
LIMIT 50`,
    ordered: true,
    heldOut: true,
  },
];

export const QUERY_PACKS = Object.freeze(
  packs.map((pack) =>
    Object.freeze({
      ...pack,
      heldOut: Boolean(pack.heldOut),
      schemaHint: SCHEMA_HINT,
    }),
  ),
);

export const HELD_OUT_IDS = Object.freeze(
  QUERY_PACKS.filter((pack) => pack.heldOut).map((pack) => pack.id),
);

export const VISIBLE_PACKS = Object.freeze(QUERY_PACKS.filter((pack) => !pack.heldOut));

export function getPack(id) {
  return QUERY_PACKS.find((pack) => pack.id === id) ?? null;
}

export function publicPack(pack) {
  return {
    id: pack.id,
    title: pack.title,
    tag: pack.tag,
    description: pack.description,
    ordered: pack.ordered,
    heldOut: pack.heldOut,
    slowSql: pack.heldOut ? undefined : pack.slowSql,
  };
}
