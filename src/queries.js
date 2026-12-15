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
    id: 'not-in-null',
    title: 'NOT IN anti-join',
    tag: 'anti-join',
    description: 'A NULL-sensitive NOT IN over cancelled high-value orders.',
    slowSql: `SELECT c.id, c.email
FROM customers c
WHERE c.email IS NOT NULL
  AND c.state IN ('CA', 'NY')
  AND c.id NOT IN (
    SELECT o.customer_id FROM orders o
    WHERE o.status = 'cancelled' AND o.total_cents > 200000
  )`,
    referenceSql: `SELECT c.id, c.email
FROM customers c
WHERE c.email IS NOT NULL
  AND c.state IN ('CA', 'NY')
  AND NOT EXISTS (
    SELECT 1 FROM orders o
    WHERE o.customer_id = c.id
      AND o.status = 'cancelled' AND o.total_cents > 200000
  )`,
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
    id: 'redundant-distinct',
    title: 'Redundant DISTINCT join',
    tag: 'distinct',
    description: 'DISTINCT spends a temp tree on a join whose groups are already known.',
    slowSql: `SELECT DISTINCT c.state, c.segment, o.status
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE o.created_at >= '2025-01-01'`,
    referenceSql: `SELECT c.state, c.segment, o.status
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE o.created_at >= '2025-01-01'
GROUP BY c.state, c.segment, o.status`,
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
    id: 'prefix-function',
    title: 'Function on every SKU',
    tag: 'function',
    description: 'substr runs on all 150k item rows where a prefix match will do.',
    slowSql: `SELECT i.id, i.sku, i.qty
FROM items i
WHERE substr(i.sku, 1, 3) = 'SKU'
  AND i.qty >= 8
  AND (i.discount IS NULL OR i.discount < 0.2)`,
    referenceSql: `SELECT i.id, i.sku, i.qty
FROM items i
WHERE i.sku LIKE 'SKU%'
  AND i.qty >= 8
  AND (i.discount IS NULL OR i.discount < 0.2)`,
    ordered: false,
  },
  {
    id: 'nested-in',
    title: 'Nested IN membership',
    tag: 'held-out',
    description: 'A membership test materializes a customer set before scanning orders. Held out of the UI rotation.',
    slowSql: `SELECT o.id, o.total_cents
FROM orders o
WHERE o.customer_id IN (
  SELECT c.id FROM customers c
  WHERE c.state IN ('CA', 'NY') AND c.credit_limit > 7000
)
AND o.total_cents > 50000`,
    referenceSql: `SELECT o.id, o.total_cents
FROM orders o
WHERE EXISTS (
  SELECT 1 FROM customers c
  WHERE c.id = o.customer_id
    AND c.state IN ('CA', 'NY') AND c.credit_limit > 7000
)
AND o.total_cents > 50000`,
    ordered: false,
    heldOut: true,
  },
  {
    id: 'union-dedupe',
    title: 'UNION where one scan works',
    tag: 'held-out',
    description: 'Two scans are merged and deduplicated for a single customer set. Held out of the UI rotation.',
    slowSql: `SELECT o.customer_id FROM orders o WHERE o.status = 'paid'
UNION
SELECT o.customer_id FROM orders o WHERE o.status = 'shipped'`,
    referenceSql: `SELECT DISTINCT o.customer_id
FROM orders o
WHERE o.status IN ('paid', 'shipped')`,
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
    id: 'date-diff',
    title: 'julianday per joined row',
    tag: 'held-out',
    description: 'Date arithmetic runs on every customer/order pair. Held out of the UI rotation.',
    slowSql: `SELECT COUNT(*) AS n
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE CAST(julianday(o.created_at) - julianday(c.created_at) AS INTEGER) > 400`,
    referenceSql: `SELECT COUNT(*) AS n
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.created_at > date(c.created_at, '+400 days')`,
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
