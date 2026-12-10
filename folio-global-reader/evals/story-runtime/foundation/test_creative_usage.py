import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from creative_usage import pi_id, summarize


class CreativeUsageTest(unittest.TestCase):
    def test_turn_keys_are_scoped_to_evidence_and_branch(self):
        receipt={"work":"w","ids":{"session":"s","source":"t","first":"f","branch":"a","fork":"b"},
                 "observations":{"source":{"cards":[{"id":"w/12/a"}]}}}
        key = pi_id("reader",receipt,"branch",0,"first","场景")
        self.assertNotEqual(key,pi_id("other",receipt,"branch",0,"first","场景"))
        self.assertNotEqual(key,pi_id("reader",receipt,"fork",0,"first","场景"))

    def test_reports_finished_usage_and_explicit_verdict_only(self):
        with tempfile.TemporaryDirectory() as temp:
            state=Path(temp)
            with sqlite3.connect(state/"model-usage.sqlite") as db:
                db.execute("CREATE TABLE outbox(payload TEXT)")
                call={"id":"one","subject":"story:t","model":"fixture","started":"2026-12-01T00:00:00Z"}
                db.execute("INSERT INTO outbox VALUES(?)",(json.dumps(call),))
                call.update(finished="2026-12-01T00:00:01Z",usage={"prompt_tokens":5,"completion_tokens":2})
                db.execute("INSERT INTO outbox VALUES(?)",(json.dumps(call),))
            with sqlite3.connect(state/"scene-t.sqlite") as db:
                db.execute("CREATE TABLE submissions(id INTEGER,request_id TEXT,status TEXT,record TEXT)")
                db.execute("CREATE TABLE entries(id INTEGER,record TEXT)")
                verdict={"checks":{"identity":True},"issues":[]}
                entry={"model":[{"content":[{"type":"thinking","thinking":"private"},
                                             {"type":"text","text":json.dumps(verdict)}]}]}
                db.execute("INSERT INTO submissions VALUES(1,?,'done',?)",
                           (json.dumps("t/story/final/original-canon-review"),json.dumps({"answer":5})))
                db.execute("INSERT INTO entries VALUES(5,?)",(json.dumps(entry),))
            result=summarize(state,"t")
            self.assertEqual((len(result["calls"]),result["inputTokens"],result["outputTokens"]),(1,5,2))
            self.assertEqual(result["firstToLastModelSeconds"],1)
            self.assertEqual(result["reviews"][0]["checks"],verdict["checks"])
            self.assertIsNone(result["currencyCost"])
            self.assertNotIn("private",json.dumps(result))


if __name__ == "__main__":
    unittest.main()
