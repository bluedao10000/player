"""Summarize model calls for the private review key."""

from decimal import Decimal, InvalidOperation


RECEIPT_METRICS = ("ttft_ms", "input_tokens", "output_tokens")


def check_metric(record, field, where):
    if field in record and (type(record[field]) is not int or record[field] < 0):
        raise ValueError(f"{where} 的 {field} 须为非负整数")


def price_per_million(value):
    try:
        price = Decimal(value)
    except InvalidOperation as error:
        raise ValueError("单价须为有限的非负美元数") from error
    if not price.is_finite() or price < 0:
        raise ValueError("单价须为有限的非负美元数")
    return price


def _summary(values, aggregate, calculate):
    values = [value for value in values if value is not None]
    return {"samples": len(values), aggregate: calculate(values) if values else None}


def _p95(values):
    rank = (95 * len(values) + 99) // 100
    return sorted(values)[rank - 1]


def summarize(rows, model, prices=None):
    simulated = model == "offline-simulation"
    groups = {}
    for (variant, _, _), row in rows.items():
        calls = groups.setdefault(variant, {}).setdefault(row["mode"], [])
        if row["model_calls"]:
            calls.append(row)

    result = {"source": "simulated" if simulated else "adapter", "by_variant": {}}
    if prices is not None:
        result["prices_usd_per_million_tokens"] = {"input": str(prices[0]), "output": str(prices[1])}
    for variant, modes in groups.items():
        summaries = result["by_variant"].setdefault(variant, {})
        for mode, recorded in modes.items():
            calls = [] if simulated else recorded
            summary = {
                "recorded_calls": len(recorded),
                "model_calls": len(calls),
                "elapsed_ms": _summary((row.get("elapsed_ms") for row in calls), "p95", _p95),
                "ttft_ms": _summary((row["receipt"].get("ttft_ms") for row in calls), "p95", _p95),
                "input_tokens": _summary((row["receipt"].get("input_tokens") for row in calls), "total", sum),
                "output_tokens": _summary((row["receipt"].get("output_tokens") for row in calls), "total", sum),
                "estimated_total_usd": None,
                "estimated_mean_usd_per_call": None,
            }
            input_usage, output_usage = summary["input_tokens"], summary["output_tokens"]
            if prices is not None and calls and input_usage["samples"] == output_usage["samples"] == len(calls):
                total = (input_usage["total"] * prices[0] + output_usage["total"] * prices[1]) / 1_000_000
                summary["estimated_total_usd"] = str(total)
                summary["estimated_mean_usd_per_call"] = str(total / len(calls))
            summaries[mode] = summary
    return result
