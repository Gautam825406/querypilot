"""Overview dashboard data for the demo workspace.

Fixed, hand-written queries that follow the semantic-layer definitions
(completed orders for revenue/orders/AOV, active subscriptions for active
customers). They still go through validate_sql and the read-only executor,
so the dashboard never bypasses the generation/execution boundary. These
queries are not written to the run history: they are not user questions.
"""
from __future__ import annotations

import datetime as _dt
import time
from decimal import Decimal

from .executor import execute_sql
from .validator import validate_sql

COMPLETED = "orders.status = 'completed'"

QUERIES: dict[str, str] = {
    "monthly": (
        "SELECT DATE_TRUNC('month', orders.order_date) AS month, "
        "SUM(orders.amount) AS revenue, COUNT(*) AS orders "
        f"FROM orders WHERE {COMPLETED} GROUP BY 1 ORDER BY 1"
    ),
    "region": (
        "SELECT orders.region AS label, SUM(orders.amount) AS revenue, COUNT(*) AS orders "
        f"FROM orders WHERE {COMPLETED} GROUP BY 1 ORDER BY 2 DESC"
    ),
    "channel": (
        "SELECT orders.channel AS label, SUM(orders.amount) AS revenue, COUNT(*) AS orders "
        f"FROM orders WHERE {COMPLETED} GROUP BY 1 ORDER BY 2 DESC"
    ),
    "category": (
        "SELECT products.category AS label, SUM(orders.amount) AS revenue, COUNT(*) AS orders "
        "FROM orders JOIN products ON orders.product_id = products.id "
        f"WHERE {COMPLETED} GROUP BY 1 ORDER BY 2 DESC"
    ),
    "top_products": (
        "SELECT products.name AS label, products.category AS category, "
        "SUM(orders.amount) AS revenue, COUNT(*) AS orders "
        "FROM orders JOIN products ON orders.product_id = products.id "
        f"WHERE {COMPLETED} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 8"
    ),
    "status_mix": (
        "SELECT orders.status AS label, COUNT(*) AS orders FROM orders GROUP BY 1 ORDER BY 2 DESC"
    ),
    "active_customers": (
        "SELECT COUNT(DISTINCT subscriptions.customer_id) AS active_customers "
        "FROM subscriptions WHERE subscriptions.status = 'active'"
    ),
    "churn": (
        "WITH monthly AS (SELECT DATE_TRUNC('month', subscriptions.started_at) AS month, "
        "COUNT(*) AS started FROM subscriptions GROUP BY 1), "
        "churned AS (SELECT DATE_TRUNC('month', subscriptions.ended_at) AS month, COUNT(*) AS churned "
        "FROM subscriptions WHERE subscriptions.status = 'churned' GROUP BY 1), "
        "monthly_cum AS (SELECT month, SUM(started) OVER (ORDER BY month) AS cum_started FROM monthly) "
        "SELECT monthly_cum.month AS month, COALESCE(churned.churned, 0) AS churned, "
        "ROUND(100.0 * COALESCE(churned.churned, 0) / NULLIF(monthly_cum.cum_started, 0), 2) AS rate "
        "FROM monthly_cum JOIN churned ON monthly_cum.month = churned.month ORDER BY 1"
    ),
}


def _plain(v):
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, (_dt.date, _dt.datetime)):
        return v.isoformat()[:10]
    return v


def _records(sql: str) -> list[dict]:
    checked = validate_sql(sql, workspace="demo")
    cols, rows, _ = execute_sql(checked["sql"])
    return [{c: _plain(v) for c, v in zip(cols, row)} for row in rows]


YEAR_SCOPED = {"region", "channel", "category", "top_products", "status_mix"}


def _scoped(name: str, sql: str, year: int | None) -> str:
    """Restrict breakdown queries to one calendar year. `year` is an int
    (validated by FastAPI), so it is safe to inline as a date literal."""
    if year is None or name not in YEAR_SCOPED:
        return sql
    cond = (f"orders.order_date >= DATE '{year}-01-01' "
            f"AND orders.order_date < DATE '{year + 1}-01-01'")
    if " WHERE " in sql:
        return sql.replace(" WHERE ", f" WHERE {cond} AND ", 1)
    return sql.replace(" GROUP BY ", f" WHERE {cond} GROUP BY ", 1)


def build_overview(year: int | None = None) -> dict:
    start = time.time()
    queries = {name: _scoped(name, sql, year) for name, sql in QUERIES.items()}
    data = {name: _records(sql) for name, sql in queries.items()}
    active = data.pop("active_customers")
    return {
        "workspace": "demo",
        "year": year,
        "sample_data": True,
        **data,
        "active_customers": active[0]["active_customers"] if active else 0,
        "queries": queries,
        "duration_ms": int((time.time() - start) * 1000),
    }
