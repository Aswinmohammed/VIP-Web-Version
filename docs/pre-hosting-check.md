# Pre-hosting review

## Local result

The production frontend build passed. All 94 backend tests and 4 frontend tests passed. The backend integration tests use an isolated in-memory SQLite database. Alembic has one head, `0012_suggestion_catalogs`, and PostgreSQL SQL generation from revision 0008 through head succeeded. These checks do not establish live PostgreSQL behavior or production response times.

The review also protected attendance-generated pay from stale employee edit forms, preserved hourly rates when editing profiles, restricted the startup row policies to the current tenant, and restored transaction-local security context after commits. Tests cover hourly pay, suggestion permissions, separate order notes, pagination and existing order, inventory, payroll, invoice and reporting workflows.

## Before deploying

1. Take a database backup and verify that it can be restored. Test using a protected staging copy first.
2. Check `alembic current` against the deployed database. The backend container runs `alembic upgrade head` on startup. Confirm the migration account can alter tables and create indexes. Revision 0009 creates indexes concurrently. Check for invalid indexes after any failed build.
3. Verify row-level security using the actual application database role. A PostgreSQL superuser or table owner can bypass row policies. Test master and branch accounts across two tenants, including a production hub, and verify reads and writes after a commit. Startup policy updates require sufficient database privileges. Check startup logs for policy warnings.
4. Confirm production environment settings in Coolify, including the database URL, strong JWT secret and allowed frontend origins. Keep secrets out of logs and screenshots.
5. Check login, Add Order landing, internal and cut-sheet notes, status filtering, order editing, payments, invoices, employee check-in and checkout, hourly pay, and shared suggestions in a browser. Verify two branches concurrently.
6. Measure cold and warm Orders and Customers requests with representative data. Inspect query counts and timings with `VIP_PERFORMANCE_DIAGNOSTICS=true` in staging, then disable it. Compare with the under-one-second Orders target. Monitor CPU, memory and PostgreSQL connections. Pool limits apply per process.

## Remaining limitations

No production database, deployment, browser workflow or representative load test was exercised during this review. PostgreSQL migrations, row policies and concurrent behavior still require staging verification. Dashboard, Due Orders and Reports may still load complete datasets. The production build uses Vite transpilation and does not include a separate TypeScript type check. Existing browser-only suggestion customizations may need to be entered in the shared User settings.

See [the performance report](performance-optimization.md) for the original observations and measurement procedure.
