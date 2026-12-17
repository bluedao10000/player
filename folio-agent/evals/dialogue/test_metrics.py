import unittest
from decimal import Decimal

from metrics import price_per_million, summarize


class MetricsTest(unittest.TestCase):
    def test_reports_by_variant_and_mode_without_recounting_the_shared_turn(self):
        rows = {}
        for time in range(1, 21):
            rows["A", "R02", time] = {
                "mode": "roleplay", "model_calls": 1, "elapsed_ms": time * 10,
                "receipt": {"ttft_ms": time * 2, "input_tokens": 100, "output_tokens": 20},
            }
        rows["A", "R03", 1] = {**rows["A", "R02", 1], "model_calls": 0}
        rows["A", "Q01", 1] = {
            "mode": "companion", "model_calls": 1, "elapsed_ms": 42,
            "receipt": {"input_tokens": 0},
        }
        rows["B", "R01", 1] = {"mode": "roleplay", "model_calls": 1, "receipt": {}}
        report = summarize(rows, "pinned-model", (Decimal("1.5"), Decimal("4")))
        self.assertEqual(report["source"], "adapter")
        self.assertEqual(report["prices_usd_per_million_tokens"], {"input": "1.5", "output": "4"})
        role = report["by_variant"]["A"]["roleplay"]
        self.assertEqual(role["model_calls"], 20)
        self.assertEqual(role["elapsed_ms"], {"samples": 20, "p95": 190})
        self.assertEqual(role["ttft_ms"], {"samples": 20, "p95": 38})
        self.assertEqual(role["input_tokens"], {"samples": 20, "total": 2000})
        self.assertEqual(role["output_tokens"], {"samples": 20, "total": 400})
        self.assertEqual(Decimal(role["estimated_total_usd"]), Decimal("0.0046"))
        self.assertEqual(Decimal(role["estimated_mean_usd_per_call"]), Decimal("0.00023"))

        companion = report["by_variant"]["A"]["companion"]
        self.assertEqual(companion["model_calls"], 1)
        self.assertEqual(companion["elapsed_ms"], {"samples": 1, "p95": 42})
        self.assertEqual(companion["ttft_ms"], {"samples": 0, "p95": None})
        self.assertEqual(companion["input_tokens"], {"samples": 1, "total": 0})
        self.assertEqual(companion["output_tokens"], {"samples": 0, "total": None})
        self.assertIsNone(companion["estimated_total_usd"])
        self.assertEqual(report["by_variant"]["B"]["roleplay"]["model_calls"], 1)

    def test_simulation_has_no_model_measurements_or_cost_estimate(self):
        rows = {
            ("A", "Q01", 1): {
                "mode": "companion", "model_calls": 1, "elapsed_ms": 42,
                "receipt": {"ttft_ms": 20, "input_tokens": 100, "output_tokens": 20},
            },
        }
        report = summarize(rows, "offline-simulation", (Decimal(1), Decimal(1)))
        self.assertEqual(report["source"], "simulated")
        summary = report["by_variant"]["A"]["companion"]
        self.assertEqual(summary["recorded_calls"], 1)
        self.assertEqual(summary["model_calls"], 0)
        self.assertEqual(summary["elapsed_ms"]["samples"], 0)
        self.assertIsNone(summary["estimated_total_usd"])

    def test_rejects_invalid_prices(self):
        self.assertEqual(price_per_million("0"), Decimal(0))
        for value in ("-0.01", "free", "NaN", "Infinity"):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "单价"):
                price_per_million(value)
