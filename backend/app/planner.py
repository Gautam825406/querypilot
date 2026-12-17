"""Deterministic planner + REAL LangGraph StateGraph.

Pipeline (every /api/ask call runs this graph, no stubs):
  classify -> resolve -> plan -> draft -> validate -> execute -> correct -> explain
LLM is optional and only ever polishes the explanation (see explainer.llm_explain);
with no API key the deterministic planner below answers the demo questions.
"""
from __future__ import annotations

import difflib
import hashlib
import re
import time
import uuid
from pathlib import Path
from typing import TypedDict

from langgraph.graph import END, StateGraph

from .cache import cache_get, cache_key, cache_put
from .charts import select_chart
from .config import settings
from .explainer import explain, explain_upload, llm_explain
from .executor import execute_sql
from .seed import seed
from .semantic import SCHEMA, layer
from .store import save_run
from .validator import ValidationError, validate_sql

MONTHS = {"january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
          "july": 7, "august": 8, "september": 9, "october": 10, "november": 11, "december": 12}
REGIONS = ["North", "South", "East", "West"]
CHANNELS = ["online", "retail", "partner"]
CATEGORIES = ["Electronics", "Apparel", "Home", "Beauty", "Sports"]
UNMODELLED = ["profit", "margin", "refund", "inventory", "stock", "discount", "tax",
              "shipping", "salary", "employee", "nps", "satisfaction", "retention",
              "lifetime value", "ltv", "cac", "acquisition cost", "conversion rate"]
NEAREST = {"profit": "total_revenue", "margin": "total_revenue", "refund": "total_orders",
           "retention": "monthly_churn_rate", "lifetime value": "total_revenue",
           "ltv": "total_revenue", "conversion rate": "total_orders"}

# ---- Uploaded CSV datasets (generic question path) ----
UPLOAD_WORDS = {"upload", "uploaded", "csv", "file", "dataset", "data"}


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", (text or "").lower())


def _dataset_display(ds: dict) -> str:
    """'upl_ab12cd34_sample_sales' -> 'sample sales' (for questions/answers)."""
    return ds["table_name"].split("_", 2)[-1].replace("_", " ")


def match_dataset(question: str, workspace: str):
    """Best matching uploaded dataset for a question, or None.

    A dataset matches when the question names it (dataset/filename tokens,
    e.g. 'sample sales' for sample_sales.csv — score >= 3), or when the
    workspace has exactly one dataset and the question uses upload words
    ('my uploaded file', 'the csv', ...). A single stray token (e.g. 'sales'
    alone) never hijacks a normal demo-metric question.
    """
    from .store import list_datasets
    datasets = list_datasets(workspace)
    if not datasets:
        return None
    qtok = set(_tokens(question))
    best, best_score = None, 0
    for ds in datasets:
        name_tokens = set(ds["table_name"].split("_", 2)[-1].split("_"))
        stem_tokens = set(_tokens(Path(ds["filename"]).stem))
        score = sum(2 for t in (name_tokens | stem_tokens) if t in qtok)
        if score > best_score:
            best, best_score = ds, score
    if best and best_score >= 3:
        return best
    if len(datasets) == 1 and qtok & UPLOAD_WORDS:
        return datasets[0]
    return None


def _match_columns(question: str, columns: list[dict], want_types: set[str] | None = None):
    """Score columns against a question: [(score, col)] sorted best-first.

    Exact sanitised-name substring scores 3; each shared token scores 1.
    """
    qtok = set(_tokens(question))
    low = question.lower()
    scored = []
    for col in columns:
        if want_types and col["type"] not in want_types:
            continue
        name = col["name"]
        name_toks = set(name.split("_")) | set(_tokens(col["original"]))
        score = (3 if name in low else 0) + len(name_toks & qtok)
        if score:
            scored.append((score, col))
    scored.sort(key=lambda s: -s[0])
    return scored


def parse_upload_question(q: str, workspace: str):
    """Generic question path over an uploaded CSV dataset.

    Returns a parse_question-shaped dict (with force_sql / clarifying /
    refused as needed), or None when no uploaded dataset clearly matches
    the question — in which case the normal semantic-layer path runs.
    The generated SQL always goes through the same validator + read-only
    executor + correction loop as everything else.
    """
    ds = match_dataset(q, workspace)
    if not ds:
        return None
    table = ds["table_name"]
    display = _dataset_display(ds)
    cols = ds["columns"]
    numeric = [c for c in cols if c["type"] in ("integer", "float")]
    categorical = [c for c in cols if c["type"] == "text"]
    dates = [c for c in cols if c["type"] == "date"]
    low = (q or "").lower()
    col_list = ", ".join(f"{c['name']} ({c['type']})" for c in cols)
    base = {"question": q, "intent": "metric_lookup", "metrics": ["uploaded_data"],
            "dimension": None, "period": None, "filters": {}, "status": "ok",
            "clarifying_question": None, "clarifying_options": [], "refusal": None,
            "upload": {"dataset_id": ds["id"], "dataset_name": display, "table": table,
                       "columns": cols, "filename": ds["filename"],
                       "row_count": ds["row_count"]}}

    def refuse(msg: str):
        out = dict(base)
        out.update(status="refused",
                   refusal=f"{msg} Available columns in '{display}': {col_list}.")
        return out

    def clarify(question_text: str, options: list[str]):
        out = dict(base)
        out.update(status="clarifying", clarifying_question=question_text,
                   clarifying_options=options)
        return out

    def pick_numeric(exclude: set[str] | None = None):
        """The numeric column a sum/avg question means, or None if ambiguous."""
        exclude = exclude or set()
        cands = [(s, c) for s, c in _match_columns(q, cols, {"integer", "float"})
                 if c["name"] not in exclude]
        if cands and cands[0][0] >= 3 and (len(cands) == 1 or cands[0][0] > cands[1][0]):
            return cands[0][1]
        pool = [c for c in numeric if c["name"] not in exclude]
        return pool[0] if len(pool) == 1 else None

    # "<metric> by <categorical>" -> GROUP BY (checked before plain count
    # so "how many rows by region" groups instead of totalling).
    if " by " in low:
        after_by = low.split(" by ", 1)[1]
        g_cands = _match_columns(after_by, cols, {"text"})
        group_col, group_expr, group_label = None, None, None
        if g_cands and g_cands[0][0] >= 2:
            group_col = g_cands[0][1]["name"]
            group_expr, group_label = f'"{group_col}"', group_col
        elif "month" in after_by and dates:
            group_col = dates[0]["name"]
            group_expr = f'DATE_TRUNC(\'month\', "{group_col}")'
            group_label = "month"
        if group_col:
            if re.search(r"\b(count|how many)\b", low):
                base["force_sql"] = (f'SELECT {group_expr} AS "{group_label}", COUNT(*) AS row_count '
                                     f'FROM "{table}" GROUP BY 1 ORDER BY 2 DESC')
                base["dimension"] = group_label
                return base
            is_avg = "average" in low or "avg" in low
            col = pick_numeric()
            if col is None:
                if len(numeric) > 1:
                    return clarify(
                        f"Which column should I {'average' if is_avg else 'total'} by {group_label} in '{display}'?",
                        [f"{'Average' if is_avg else 'Total'} {c['name']} by {group_label} in {display}"
                         for c in numeric])
                return refuse(f"There is no numeric column to {'average' if is_avg else 'total'} in '{display}'.")
            fn = "AVG" if is_avg else "SUM"
            alias = f"{'average' if is_avg else 'total'}_{col['name']}"
            base["force_sql"] = (f'SELECT {group_expr} AS "{group_label}", {fn}("{col["name"]}") AS "{alias}" '
                                 f'FROM "{table}" GROUP BY 1 ORDER BY 2 DESC')
            base["dimension"] = group_label
            return base
    # "how many rows / records" -> COUNT(*)
    if re.search(r"how many (rows|records)|row count|number of (rows|records)", low):
        base["force_sql"] = f'SELECT COUNT(*) AS row_count FROM "{table}"'
        return base
    # "show / list rows" -> SELECT * LIMIT 20
    if re.search(r"^(show|list|display)\b", low.strip()) and ("row" in low or "data" in low or "all" in low):
        base["force_sql"] = f'SELECT * FROM "{table}" LIMIT 20'
        return base
    # "top N [by <col>]" / "highest <col>" -> ORDER BY + LIMIT
    m = re.search(r"\btop\s+(\d+)\b", low)
    if m or re.search(r"\bhighest\b", low):
        n = int(m.group(1)) if m else 5
        n = max(1, min(n, 100))
        cands = _match_columns(q, cols, {"integer", "float"})
        if cands and cands[0][0] >= 3:
            col = cands[0][1]["name"]
        elif numeric:
            col = numeric[0]["name"]
        else:
            col = None
        if col:
            base["force_sql"] = f'SELECT * FROM "{table}" ORDER BY "{col}" DESC LIMIT {n}'
        else:
            base["force_sql"] = f'SELECT * FROM "{table}" LIMIT {n}'
        return base
    # "total / sum / average of <numeric column>"
    if re.search(r"\b(total|sum|average|avg)\b", low):
        is_avg = "average" in low or "avg" in low
        col = pick_numeric()
        if col is None:
            if len(numeric) > 1:
                return clarify(
                    f"Which column should I {'average' if is_avg else 'total'} in '{display}'?",
                    [f"{'Average' if is_avg else 'Total'} {c['name']} in {display}" for c in numeric])
            return refuse(f"There is no numeric column to {'average' if is_avg else 'total'} in '{display}'.")
        fn = "AVG" if is_avg else "SUM"
        alias = f"{'average' if is_avg else 'total'}_{col['name']}"
        base["force_sql"] = f'SELECT {fn}("{col["name"]}") AS "{alias}" FROM "{table}"'
        return base
    return refuse(f"I couldn't match that question to the columns of '{display}'.")


class QPState(TypedDict, total=False):
    question: str
    workspace: str
    prior: dict
    force_sql: str
    intent: str
    metrics: list
    dimension: str
    period: dict
    filters: dict
    plan_steps: list
    sql: str
    validation: dict
    attempts: list
    error: str
    columns: list
    rows: list
    duration_ms: int
    explanation: str
    chart_spec: dict
    status: str
    clarifying_question: str
    clarifying_options: list
    refusal: str
    lineage: dict
    cache_hit: bool
    use_cache: bool
    upload: dict  # uploaded CSV dataset this question is over (generic path only)


def _month_period(name: str):
    m = MONTHS[name]
    return {"label": f"{name.capitalize()} 2025", "start": f"2025-{m:02d}-01",
            "end": f"2025-{m:02d}-28", "month": m}


def _quarter_period(q: int):
    start_m = (q - 1) * 3 + 1
    return {"label": f"Q{q} 2025", "start": f"2025-{start_m:02d}-01",
            "end": f"2025-{start_m + 2:02d}-28"}


def parse_question(q: str, prior: dict | None = None) -> dict:
    text = (q or "").strip()
    low = text.lower()
    out = {"question": text, "intent": "metric_lookup", "metrics": [], "dimension": None,
           "period": None, "filters": {}, "status": "ok", "clarifying_question": None,
           "clarifying_options": [], "refusal": None}
    if not text:
        out.update(status="refused", refusal="No question was asked. Ask a business question, for example 'What is total revenue by month?'")
        return out
    if re.search(r"\b(delete|drop|update|insert|truncate|alter)\b", low):
        out.update(status="blocked", refusal="That action is blocked: QueryPilot is read-only. Only SELECT queries are allowed — no INSERT, UPDATE, DELETE or DDL, ever.")
        return out
    if "email" in low or "phone" in low:
        out.update(status="blocked", refusal="That column is blocked: customers.email and customers.phone contain personal data (PII) and can never be returned.")
        return out
    # Follow-up: inherit prior run's metric/dimension when the follow-up only adds a slice.
    if prior and prior.get("metric"):
        out["metrics"] = [prior["metric"]]
        if prior.get("dimension"):
            out["dimension"] = prior["dimension"]
    # Unmodelled metric -> honest refusal.
    for kw in UNMODELLED:
        if kw in low:
            out.update(status="refused",
                       refusal=f"'{kw}' is not modelled in the semantic layer, so QueryPilot cannot answer it instead of guessing. "
                               f"Nearest modelled metric: {NEAREST.get(kw, 'total_revenue')}. "
                               f"Ask an analyst to model '{kw}' in semantic/models.yaml.")
            return out
    # Periods.
    named_months = [m for m in MONTHS if m in low]
    quarters = re.findall(r"\bq([1-4])\b", low)
    if len(named_months) >= 2 or len(set(quarters)) >= 2:
        opts = [f"{m.capitalize()} 2025" for m in named_months] or [f"Q{q} 2025" for q in sorted(set(quarters))]
        out.update(status="clarifying", clarifying_question="Which period do you mean? I found more than one in your question.",
                   clarifying_options=opts)
        return out
    if named_months:
        out["period"] = _month_period(named_months[0])
    elif quarters:
        out["period"] = _quarter_period(int(quarters[0]))
    elif "last month" in low:
        out["period"] = _month_period("december")
    elif "last 3 months" in low or "last three months" in low:
        out["period"] = {"label": "Oct–Dec 2025", "start": "2025-10-01", "end": "2025-12-28"}
    # Filters.
    for r in REGIONS:
        if r.lower() in low:
            out["filters"]["region"] = r
    for c in CHANNELS:
        if c in low:
            out["filters"]["channel"] = c
    for cat in CATEGORIES:
        if cat.lower() in low:
            out["filters"]["category"] = cat
    # Metrics (combinable ones share the orders model).
    if "churn" in low:
        out["metrics"] = ["monthly_churn_rate"]
    if "average order value" in low or "aov" in low:
        out["metrics"].append("average_order_value")
    if "active customer" in low or "how many customers" in low or "number of customers" in low:
        out["metrics"] = ["active_customers"]
    if re.search(r"how many orders|number of orders|order count|total orders", low):
        out["metrics"].append("total_orders")
    if "revenue" in low or "sales" in low or "total revenue" in low:
        if "total_revenue" not in out["metrics"]:
            out["metrics"].append("total_revenue")
    if not out["metrics"] and "orders" in low:
        out["metrics"] = ["total_orders"]
    if not out["metrics"] and "customers" in low:
        out["metrics"] = ["active_customers"]
    # Ambiguity: churn with no period qualifier at all.
    if out["metrics"] == ["monthly_churn_rate"] and "monthly" not in low and "by month" not in low \
            and not out["period"] and "trend" not in low and "over time" not in low:
        out.update(status="clarifying",
                   clarifying_question="Which churn period do you mean? Monthly churn rate needs a period.",
                   clarifying_options=["Last month (Dec 2025)", "Last 3 months (Oct–Dec 2025)", "All months (2024–2025)"])
        return out
    # Ambiguity: vague performance question with no breakdown.
    if re.search(r"how (did|is)|performance|how .* do(ing)?", low) and "how many" not in low \
            and "number of" not in low and out["metrics"] \
            and not out["dimension"] and not out["period"] and not out["filters"] \
            and "by " not in low and "trend" not in low:
        out.update(status="clarifying",
                   clarifying_question=f"How would you like to see {out['metrics'][0].replace('_', ' ')} broken down?",
                   clarifying_options=["Total (all time)", "By month", "By region"])
        return out
    # Ambiguity: two non-combinable metrics joined by 'and'.
    non_comb = {"monthly_churn_rate", "active_customers"}
    if len(out["metrics"]) >= 2 and any(m in non_comb for m in out["metrics"]):
        out.update(status="clarifying",
                   clarifying_question="Your question mentions two different metrics from different tables. Which one should I answer first?",
                   clarifying_options=[m.replace("_", " ") for m in out["metrics"]])
        return out
    if not out["metrics"]:
        out.update(status="refused",
                   refusal="I could not match your question to a modelled metric. Modelled metrics are: "
                          "total_revenue, total_orders, average_order_value, active_customers, monthly_churn_rate. "
                          "Try 'What is total revenue by month?'")
        return out
    # Dimension.
    if "categor" in low and "top" in low:
        out["dimension"] = "product_category"
    elif "top product" in low or "best-selling product" in low or "top 5 product" in low:
        out["dimension"] = "product"
    elif "top region" in low:
        out["dimension"] = "region"
    elif "by month" in low or "monthly" in low or "trend" in low or "over time" in low:
        out["dimension"] = "month"
    elif "by region" in low:
        out["dimension"] = "region"
    elif "categor" in low:
        out["dimension"] = "product_category"
    elif "by channel" in low:
        out["dimension"] = "channel"
    if "top" in low or "best" in low or "highest" in low or "rank" in low:
        out["intent"] = "ranking"
    elif out["dimension"] == "month":
        out["intent"] = "trend"
    elif " vs " in low or "compare" in low or "versus" in low:
        out["intent"] = "comparison"
    elif len(out["metrics"]) >= 2:
        out["intent"] = "multi_step"
    return out


def _where(filters: dict, period: dict | None, date_col: str = "orders.order_date") -> str:
    conds = ["orders.status = 'completed'"]
    if period:
        conds.append(f"{date_col} >= DATE '{period['start']}' AND {date_col} <= DATE '{period['end']}'")
    if filters.get("region"):
        conds.append(f"orders.region = '{filters['region']}'")
    if filters.get("channel"):
        conds.append(f"orders.channel = '{filters['channel']}'")
    return "WHERE " + " AND ".join(conds)


def build_sql(p: dict) -> str:
    metrics, dim, period, filters = p["metrics"], p.get("dimension"), p.get("period"), p.get("filters", {})
    agg = {"total_revenue": "SUM(orders.amount) AS total_revenue",
           "total_orders": "COUNT(*) AS total_orders",
           "average_order_value": "AVG(orders.amount) AS average_order_value"}
    if metrics == ["monthly_churn_rate"]:
        if dim == "month" or not period:
            return ("WITH monthly AS (SELECT DATE_TRUNC('month', subscriptions.started_at) AS month, "
                    "COUNT(*) AS started FROM subscriptions GROUP BY 1), "
                    "churned AS (SELECT DATE_TRUNC('month', subscriptions.ended_at) AS month, COUNT(*) AS churned "
                    "FROM subscriptions WHERE subscriptions.status = 'churned' GROUP BY 1), "
                    "monthly_cum AS (SELECT month, SUM(started) OVER (ORDER BY month) AS cum_started FROM monthly) "
                    "SELECT monthly_cum.month AS month, COALESCE(churned.churned, 0) AS churned, "
                    "ROUND(100.0 * COALESCE(churned.churned, 0) / NULLIF(monthly_cum.cum_started, 0), 2) AS monthly_churn_rate "
                    "FROM monthly_cum JOIN churned ON monthly_cum.month = churned.month ORDER BY 1")
        # Single-period churn.
        cond = ""
        if period:
            cond = (f" AND subscriptions.ended_at >= DATE '{period['start']}' "
                    f"AND subscriptions.ended_at <= DATE '{period['end']}'")
        return ("SELECT ROUND(100.0 * COUNT(*) / NULLIF((SELECT COUNT(*) FROM subscriptions "
                "WHERE subscriptions.started_at <= DATE '2025-12-31'), 0), 2) AS monthly_churn_rate "
                f"FROM subscriptions WHERE subscriptions.status = 'churned'{cond}")
    if metrics == ["active_customers"]:
        if dim == "month":
            return ("SELECT DATE_TRUNC('month', subscriptions.started_at) AS month, "
                    "COUNT(DISTINCT subscriptions.customer_id) AS active_customers FROM subscriptions "
                    "WHERE subscriptions.status = 'active' GROUP BY 1 ORDER BY 1")
        return "SELECT COUNT(DISTINCT subscriptions.customer_id) AS active_customers FROM subscriptions WHERE subscriptions.status = 'active'"
    where = _where(filters, period)
    select_aggs = ", ".join(agg[m] for m in metrics if m in agg)
    if dim == "product":
        return (f"SELECT products.name AS product, {select_aggs} FROM orders "
                "JOIN products ON orders.product_id = products.id "
                f"{where} GROUP BY products.name ORDER BY 2 DESC LIMIT 5")
    if dim == "product_category":
        return (f"SELECT products.category AS product_category, {select_aggs} FROM orders "
                "JOIN products ON orders.product_id = products.id "
                f"{where} GROUP BY products.category ORDER BY 2 DESC")
    if dim == "month":
        return (f"SELECT DATE_TRUNC('month', orders.order_date) AS month, {select_aggs} FROM orders "
                f"{where} GROUP BY 1 ORDER BY 1")
    if dim == "region":
        return (f"SELECT orders.region AS region, {select_aggs} FROM orders {where} "
                "GROUP BY orders.region ORDER BY 2 DESC")
    if dim == "channel":
        return (f"SELECT orders.channel AS channel, {select_aggs} FROM orders {where} "
                "GROUP BY orders.channel ORDER BY 2 DESC")
    return f"SELECT {select_aggs} FROM orders {where}"


def _fix_sql(sql: str, error: str, extra_cols: list[str] | None = None) -> str:
    """Deterministic corrector: use the exact DB error to repair the draft."""
    # Invalid DATE literal (e.g. month 13): clamp the month/day to a valid date.
    # (sqlglot may rewrite DATE '...' as CAST('...' AS DATE), so match the quoted date.)
    if "date" in error.lower() or "out of range" in error.lower():
        def _clamp(m):
            y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
            return f"'{y}-{min(mo, 12):02d}-{min(d, 28):02d}'"
        fixed = re.sub(r"'(\d{4})-(\d{2})-(\d{2})'", _clamp, sql)
        if fixed != sql:
            return fixed
    mapping = {"total": "amount", "revenue": "amount", "sales": "amount", "price": "amount",
               "total_revenue": "amount", "order_total": "amount"}
    m = re.search(r"column ['\"]?(\w+)['\"]? not found|Referenced column ['\"]?(\w+)", error, re.I)
    bad = (m.group(1) or m.group(2)) if m else None
    fixed = sql
    if bad:
        repl = mapping.get(bad.lower())
        if not repl:
            # Uploaded-table columns first when correcting upload SQL, so a
            # near-miss like "amout" resolves to the dataset's own column.
            all_cols = list(extra_cols or []) + [c for cols in SCHEMA.values() for c in cols]
            close = difflib.get_close_matches(bad.lower(), all_cols, n=1)
            repl = close[0] if close else "amount"
        fixed = re.sub(rf"\b{re.escape(bad)}\b", repl, sql, flags=re.I)
    if "no such table" in error.lower() or "not found" in error.lower() and not bad:
        fixed = fixed.replace("order", "orders")
    return fixed


# ---- LangGraph nodes (each is a real step; the graph is invoked on every ask) ----
def node_classify(state: QPState) -> QPState:
    # Uploaded-data path first: a question naming an uploaded dataset (e.g.
    # "total amount in sample sales") also contains words like "sales" that
    # would otherwise match a demo metric — the dataset wins.
    up = parse_upload_question(state["question"], state.get("workspace", "demo"))
    if up is not None:
        return {**up, "attempts": [], "cache_hit": False, "error": ""}
    prior = state.get("prior") or {}
    if prior.get("metric") == "uploaded_data":
        # Follow-ups over uploaded data need the dataset named again — the
        # generic path only runs when the question names the dataset.
        return {"question": state["question"], "intent": "metric_lookup", "metrics": [],
                "dimension": None, "period": None, "filters": {}, "status": "refused",
                "clarifying_question": None, "clarifying_options": [],
                "refusal": "Follow-ups over uploaded data need the dataset named in the question. "
                           "Ask the full question again, for example 'Total amount by region in sample sales'.",
                "attempts": [], "cache_hit": False, "error": ""}
    parsed = parse_question(state["question"], prior)
    return {**parsed, "attempts": [], "cache_hit": False, "error": ""}


def node_resolve(state: QPState) -> QPState:
    if state.get("metrics") == ["uploaded_data"]:
        up = state.get("upload") or {}
        return {"lineage": {"metric": "uploaded_data",
                            "definition": f"Uploaded CSV '{up.get('filename', '')}' — {up.get('row_count', '?')} rows",
                            "model": up.get("table", ""),
                            "layer_version": layer.version,
                            "dimensions": [c["name"] for c in up.get("columns", [])],
                            "owner": "upload"}}
    metric = state["metrics"][0]
    m = layer.metric(metric) or {}
    return {"lineage": {"metric": metric, "definition": m.get("definition", ""),
                        "model": m.get("model", ""), "layer_version": layer.version,
                        "dimensions": m.get("dimensions", []), "owner": m.get("owner", "")}}


def node_plan(state: QPState) -> QPState:
    if state.get("metrics") == ["uploaded_data"]:
        up = state.get("upload") or {}
        steps = [{"step": 1, "action": f"Question is over the uploaded dataset '{up.get('dataset_name', '')}'"},
                 {"step": 2, "action": "Build SQL over its columns"},
                 {"step": 3, "action": "Validate SQL with sqlglot, then execute read-only with limits"}]
        return {"plan_steps": steps}
    steps = [{"step": 1, "action": f"Resolve metric {state['metrics'][0]} from the semantic layer"},
             {"step": 2, "action": f"Draft SQL (dimension: {state.get('dimension') or 'none'}, "
                                   f"period: {(state.get('period') or {}).get('label', 'all time')})"},
             {"step": 3, "action": "Validate SQL with sqlglot, then execute read-only with limits"}]
    if len(state["metrics"]) > 1:
        steps.insert(1, {"step": 2, "action": f"Combine metrics {', '.join(state['metrics'])} in one grouped query"})
    return {"plan_steps": steps}


def node_draft(state: QPState) -> QPState:
    sql = state.get("force_sql") or build_sql(state)
    return {"sql": sql}


def node_validate(state: QPState) -> QPState:
    try:
        v = validate_sql(state["sql"], workspace=state.get("workspace", "demo"))
        return {"validation": v, "sql": v["sql"], "status": "validated"}
    except ValidationError as e:
        return {"validation": {"ok": False, "rule": e.rule, "message": e.message},
                "status": "blocked", "refusal": f"Blocked by the validator ({e.rule}): {e.message}"}


def node_execute(state: QPState) -> QPState:
    if state.get("use_cache", True):
        key = cache_key(state["sql"], layer.version, scope=state.get("workspace", "demo"))
        hit = cache_get(key)
        if hit:
            return {"columns": hit["columns"], "rows": hit["rows"], "duration_ms": 0,
                    "cache_hit": True, "status": "executed", "error": ""}
    try:
        cols, rows, dur = execute_sql(state["sql"])
        if state.get("use_cache", True):
            cache_put(cache_key(state["sql"], layer.version, scope=state.get("workspace", "demo")),
                      {"columns": cols, "rows": rows})
        return {"columns": cols, "rows": rows, "duration_ms": dur, "status": "executed", "error": ""}
    except Exception as e:
        attempts = list(state.get("attempts", [])) + [{"attempt": len(state.get("attempts", [])) + 1,
                                                       "sql": state["sql"], "error": str(e)}]
        return {"attempts": attempts, "error": str(e), "status": "failed"}


def node_correct(state: QPState) -> QPState:
    extra = None
    if state.get("metrics") == ["uploaded_data"]:
        extra = [c["name"] for c in (state.get("upload") or {}).get("columns", [])]
    fixed = _fix_sql(state["sql"], state.get("error", ""), extra_cols=extra)
    if fixed == state["sql"]:
        return {"status": "failed", "error": state.get("error", "") + " (correction made no change; stopping)"}
    return {"sql": fixed, "status": "corrected"}


def node_explain(state: QPState) -> QPState:
    if state.get("status") == "failed":
        return {"explanation": f"The query could not be executed after {len(state.get('attempts', []))} attempt(s). "
                               f"Last error: {state.get('error', '')}. This looks like a modelling problem, not a wording problem.",
                "chart_spec": select_chart([], [])}
    if state.get("metrics") == ["uploaded_data"]:
        up = state.get("upload") or {}
        template = explain_upload(state["question"], up.get("dataset_name", "uploaded data"),
                                  state.get("columns", []), state.get("rows", []))
        return {"explanation": llm_explain(state["question"], template),
                "chart_spec": select_chart(state.get("columns", []), state.get("rows", []))}
    metric = state["metrics"][0]
    definition = (state.get("lineage") or {}).get("definition", "")
    template = explain(state["question"], metric, definition, state.get("columns", []),
                       state.get("rows", []), dimension=state.get("dimension"),
                       period=(state.get("period") or {}).get("label"),
                       filters=state.get("filters"))
    return {"explanation": llm_explain(state["question"], template),
            "chart_spec": select_chart(state.get("columns", []), state.get("rows", []))}


def _after_classify(state: QPState) -> str:
    return "end" if state.get("status") in ("clarifying", "refused", "blocked") else "resolve"


def _after_validate(state: QPState) -> str:
    return "execute" if state.get("status") == "validated" else "end"


def _after_execute(state: QPState) -> str:
    if state.get("status") == "executed":
        return "explain"
    if len(state.get("attempts", [])) >= settings.max_correction_attempts:
        return "explain"
    if state.get("error", "").endswith("stopping)"):
        return "explain"
    # Stop on a repeated identical error.
    errs = [a["error"] for a in state.get("attempts", [])]
    if len(errs) >= 2 and errs[-1] == errs[-2]:
        return "explain"
    return "correct"


def build_graph():
    g = StateGraph(QPState)
    g.add_node("classify", node_classify)
    g.add_node("resolve", node_resolve)
    g.add_node("plan", node_plan)
    g.add_node("draft", node_draft)
    g.add_node("validate", node_validate)
    g.add_node("execute", node_execute)
    g.add_node("correct", node_correct)
    g.add_node("explain", node_explain)
    g.set_entry_point("classify")
    g.add_conditional_edges("classify", _after_classify, {"end": END, "resolve": "resolve"})
    g.add_edge("resolve", "plan")
    g.add_edge("plan", "draft")
    g.add_edge("draft", "validate")
    g.add_conditional_edges("validate", _after_validate, {"execute": "execute", "end": END})
    g.add_conditional_edges("execute", _after_execute, {"explain": "explain", "correct": "correct"})
    g.add_edge("correct", "validate")
    g.add_edge("explain", END)
    return g.compile()


_GRAPH = None


def _jsonable(v):
    from datetime import date, datetime
    from decimal import Decimal
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, (date, datetime)):
        return v.isoformat()
    return v


def _norm_rows(rows):
    return [[_jsonable(v) for v in r] for r in rows]


def _ensure_demo_db():
    """Make sure the target database holds the demo dataset.

    DuckDB: create the file on first boot, and reseed whenever the stored
    seed version differs from the code's SEED_VERSION — otherwise a bigger
    dataset would silently keep serving the stale small file.
    Postgres (DATABASE_URL set): seed the empty database once — if the
    tables are missing or the seed version differs, seed them so a fresh
    managed Postgres (e.g. Neon) just works; if seeding fails, log and
    keep booting (asks will fail loudly with the real DB error instead).
    """
    import logging
    from .seed import SEED_VERSION, seed_version_duckdb, seed_version_postgres
    if settings.dialect == "postgres":
        try:
            from sqlalchemy import create_engine, text
            engine = create_engine(settings.database_url, pool_pre_ping=True)
            with engine.connect() as conn:
                exists = conn.execute(
                    text("SELECT to_regclass('public.orders')")).scalar()
            if not exists or seed_version_postgres(settings.database_url) != SEED_VERSION:
                from .seed import seed_postgres
                seed_postgres(settings.database_url)
                logging.getLogger("querypilot").info(
                    "Seeded demo dataset into Postgres (DATABASE_URL).")
        except Exception as e:
            logging.getLogger("querypilot").warning(
                "Postgres demo data not ensured (%s); asks may fail until the "
                "database is seeded with: python -m app.seed --postgres", e)
        return
    from .executor import DUCKDB_LOCK
    db = Path(settings.database_path)
    with DUCKDB_LOCK:
        if not db.exists() or seed_version_duckdb(db) != SEED_VERSION:
            seed(db)


def run_ask(question: str, workspace: str = "demo", prior: dict | None = None,
            force_sql: str | None = None, use_cache: bool = True) -> dict:
    _ensure_demo_db()
    global _GRAPH
    if _GRAPH is None:
        _GRAPH = build_graph()
    started = time.time()
    init: QPState = {"question": question, "workspace": workspace, "prior": prior or {},
                     "force_sql": force_sql or "", "use_cache": use_cache}
    result = _GRAPH.invoke(init)
    # Normalise Decimal/date values so rows and the chart spec are JSON-safe.
    result["rows"] = _norm_rows(result.get("rows", []))
    if result.get("columns"):
        result["chart_spec"] = select_chart(result["columns"], result["rows"])
    run = {
        "id": str(uuid.uuid4())[:8],
        "question": question,
        "workspace": workspace,
        "status": result.get("status", "failed"),
        "intent": result.get("intent"),
        "metric": (result.get("metrics") or [None])[0],
        "dataset": (result.get("upload") or {}).get("dataset_name"),
        "sql": result.get("sql"),
        "layer_version": layer.version,
        "validation": result.get("validation", {}),
        "attempts": result.get("attempts", []),
        "columns": result.get("columns", []),
        "rows": result.get("rows", []),
        "row_count": len(result.get("rows", [])),
        "duration_ms": int((time.time() - started) * 1000),
        "tokens": 0,
        "cost": 0.0,
        "explanation": result.get("explanation"),
        "chart_spec": result.get("chart_spec", {}),
        "plan_steps": result.get("plan_steps", []),
        "lineage": result.get("lineage", {}),
        "cache_hit": result.get("cache_hit", False),
        "clarifying_question": result.get("clarifying_question"),
        "clarifying_options": result.get("clarifying_options", []),
        "refusal": result.get("refusal"),
        "llm_mode": settings.llm_mode,
        "dimension": result.get("dimension"),
        "period": (result.get("period") or {}).get("label"),
        "filters": result.get("filters", {}),
    }
    # Cost/latency are honest: deterministic mode costs $0 and uses 0 tokens.
    save_run(run)
    return run
