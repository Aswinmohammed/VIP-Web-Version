# VIP Tailors performance report

## Findings and scope

The supplied browser screenshots show a cached login load of about 0.9 s, order requests of 10.02–15.56 s (about 605 kB each), and customer requests of 1.28–2.77 s (about 136 kB each). They also show repeated requests. These are browser observations; they do not establish which SQL statement or server operation caused the delay.

The server has 4 CPU units, 7.8 GiB RAM (6.0 GiB available) and 134G available disk. These snapshots do not establish peak capacity. No hardware upgrade is justified by the evidence alone.

## Changes

- Orders and Customers request 50 records at a time, plus one to detect the next page. Filtering and sorting happen on the server across the accessible dataset. Order details and measurements are requested when needed. Customer selection searches the server.
- Page refreshes avoid overlapping requests, cancel stale searches, and pause while order dialogs are open. Orders refresh every 30 seconds; Customers and the shared page refresh use 60 seconds. Writes are protected from an older page response. Cross-branch changes are picked up at the next refresh, not pushed instantly.
- Order creation supports server assigned numbers and retry keys. PostgreSQL serializes allocation per tenant in the transaction. Existing API clients can continue sending order numbers.
- Chart and PDF libraries no longer preload with the login bundle. Nginx caches versioned assets and revalidates the HTML entry point.
- Optional API timing records SQL execution count and time and order dictionary construction time without recording SQL or customer data. Pool settings can be configured through environment variables.
- Existing lookup indexes previously created at startup are now managed by Alembic revision 0009. Existing constraint and trigram maintenance still runs at startup; moving it requires a separate review of deployed schema and permissions.

## Measurements

| Measure | Before | After |
| --- | --- | --- |
| Login browser load | ~0.9 s, cached screenshot | Not measured live |
| Orders API | 10.02–15.56 s, ~605 kB, screenshot | Not measured live |
| Customers API | 1.28–2.77 s, ~136 kB, screenshot | Not measured live |
| Initial built assets | ~1,088 KiB raw / ~311 KiB gzip, previous local build | ~314 KiB raw / ~83 KiB gzip, current local build |

Asset totals include the entry script, explicit module preloads and CSS, excluding HTML and later dynamic imports. Gzip sizes are local estimates, not browser transfer measurements. The target of an Orders API response under 1 s still needs a representative staging measurement. Live database query counts, request rate, rendering times, CPU and memory after the change remain unmeasured.

## Staging verification

1. Restore a protected copy of the database to staging. Back up before any production migration. Run `alembic current` and `alembic upgrade head` against staging. The new revision creates missing indexes concurrently; check for invalid indexes if a build fails before retrying. Review database permissions and available disk before rollout.
2. In the staging Coolify environment set `VIP_PERFORMANCE_DIAGNOSTICS=true`. Inspect an API response in browser Network for `Server-Timing` and `X-DB-Query-Count`. App time includes DB time; serialize measures order dictionary construction only. Disable diagnostics after measuring.
3. With the same account, branch, dataset and network, record cold and warm login, Orders and Customers response times and sizes, requests per minute, query counts, and browser rendering. Repeat at normal and concurrent branch load. Track server CPU, memory and PostgreSQL connections in Coolify and the database.
4. Check next/previous pages, searches, status/date filters, branch access, edits during refresh, deletion, retrying creation, measurements, payments, invoices, inventory and reports. Confirm totals against the complete dataset. Test two branches concurrently.
5. Review results before authorizing production deployment. Roll back application images if needed; revision 0009 retains existing indexes on downgrade.

## Read-only database inspection

Run with an authorized database account. These queries do not change data:

```sql
SHOW max_connections;
SELECT state, count(*) FROM pg_stat_activity
WHERE datname = current_database() GROUP BY state;
SELECT schemaname, indexname, indexdef FROM pg_indexes
WHERE tablename IN ('orders', 'customers', 'order_items', 'payments');
SELECT indexrelname, idx_scan FROM pg_stat_user_indexes
WHERE relname IN ('orders', 'customers', 'order_items', 'payments');
```

If `pg_stat_statements` is already enabled and accessible, inspect query IDs, calls and execution times there. Use `EXPLAIN` on representative scoped queries; run `EXPLAIN ANALYZE` on staging because it executes the query. Check indexes against actual plans before adding more.

The existing pool defaults are 30 connections plus up to 50 overflow **per process**. Compare the sum across workers and services with the PostgreSQL connection limit and reserved capacity. Set `VIP_DB_POOL_SIZE`, `VIP_DB_MAX_OVERFLOW` and `VIP_DB_POOL_TIMEOUT` only after measuring; defaults remain unchanged.

## Remaining risks

Dashboard, Due Orders and Reports still use complete datasets for existing calculations. Large histories can still slow those pages. Offset pagination can shift during concurrent inserts or deletes; stable ordering reduces ambiguity but does not provide a snapshot. PostgreSQL execution plans, allocation locking under concurrent load, migration behavior on the actual database and browser workflows require staging verification. No production deployment was performed.
