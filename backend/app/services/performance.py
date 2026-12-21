"""Optional request timing without recording SQL text or user data."""

from contextlib import contextmanager
from contextvars import ContextVar
from time import perf_counter

request_metrics: ContextVar[dict | None] = ContextVar("request_metrics", default=None)


@contextmanager
def time_serialization():
    metrics = request_metrics.get()
    if metrics is None:
        yield
        return
    started = perf_counter()
    try:
        yield
    finally:
        metrics["serialize_ms"] += (perf_counter() - started) * 1000


def install_query_timing(engine):
    from sqlalchemy import event

    @event.listens_for(engine, "before_cursor_execute")
    def before_query(conn, cursor, statement, parameters, context, executemany):
        metrics = request_metrics.get()
        if metrics is not None:
            metrics["queries"] += 1
            context._vip_query_start = perf_counter()

    @event.listens_for(engine, "after_cursor_execute")
    def after_query(conn, cursor, statement, parameters, context, executemany):
        metrics = request_metrics.get()
        started = getattr(context, "_vip_query_start", None)
        if metrics is not None and started is not None:
            metrics["db_ms"] += (perf_counter() - started) * 1000
