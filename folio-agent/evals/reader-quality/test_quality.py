import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest

import quality as q
import recount


class QualityTest(unittest.TestCase):
    def test_saved_live_results_match_blind_ballots(self):
        saved = q.HERE / "live-20261211"
        self.assertEqual(recount.report(saved), q.read(saved / "results.json"))

    def test_archive_vote_reproduces_from_real_answers(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / "blind"
            tasks = q.tasks()
            q.blind(tasks, [q.archived(batch, tasks) for batch in q.BATCHES],
                    q.BATCHES, directory, random.Random("37"))
            ballot = q.read(q.HERE / "archive-ballot.json")
            result = q.tally(directory, ballot)["byMode"]
            self.assertEqual(result["structure"]["pass"], [2, 1])
            self.assertEqual(result["plot"]["preferred"], [0, 1])
            self.assertEqual(result["roleplay"]["missing"], 3)
            self.assertEqual(result["conversation"]["paired"], 0)
            reader = q.read(directory / "reader.json")
            pub = json.dumps(reader)
            for batch in q.BATCHES:
                self.assertNotIn(batch, pub)
            # A vote belongs to the exact answers, source excerpts and rubric read.
            reader["items"][0]["answers"]["A"]["answer"] += "!"
            q.write(directory / "reader.json", reader)
            with self.assertRaises(ValueError):
                q.tally(directory, ballot)

    def test_orchestrator_inputs_delivery_and_failed_attempt(self):
        tasks = q.tasks()
        requests = [{**c["request"], "requestSha256": q.digest(c["request"])} for c in tasks.values()]
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            program = directory / "capture"
            subprocess.run(["go", "build", "-o", program, q.HERE / "capture.go"],
                           cwd=q.HERE.parents[1] / "go", check=True)
            def run(args, rows=requests):
                return subprocess.run([program, *args], input=json.dumps(rows), text=True, capture_output=True)
            dry = run([])
            self.assertEqual(dry.returncode, 0, dry.stderr)
            prompts = json.loads(dry.stdout)
            self.assertEqual({r["id"] for r in prompts}, set(tasks))
            for prompt in prompts:
                req = tasks[prompt["id"]]["request"]
                self.assertEqual([c["text"] for c in prompt["input"]["public_passages"]],
                                 [c["text"] for c in req["cards"]])
                self.assertEqual(prompt["input"]["question"], req["question"])
                self.assertNotIn("veto", prompt["input"])
                self.assertNotIn("expect", prompt["input"])
            # The same vial is a hypothesis at the earlier boundary and an admitted fact later.
            cards = {r["id"]: str(r["input"]["public_passages"]) for r in prompts}
            self.assertNotIn("作饵", cards["guess-vial"])
            self.assertIn("作饵", cards["confirm-vial"])
            self.assertNotIn("开了枪", cards["confirm-vial"])
            self.assertNotIn("影分身", cards["role-naruto"])
            self.assertNotEqual(run([], [{**requests[0], "question": "changed"}]).returncode, 0)

            # This subprocess is deliberately synthetic. It tests the receipt format only.
            stub = directory / "fixture"
            stub.write_text(f"#!{sys.executable}\n" +
                "import json,sys\nr=json.load(sys.stdin)\n"
                "if r['id']=='R06': sys.exit(1)\n"
                "print(json.dumps({'id':'unit-'+r['id'],'model':'unit','text':"
                "'测试事实〔c1〕\\n\\n同人演绎：测试对白。\\n[[FOLLOWUPS]]\\n怎么理解这个动作？'}))\n")
            stub.chmod(0o700)
            fixture = run(["-model-command", str(stub), "-model", "unit", "-revision", "unit"])
            self.assertEqual(fixture.returncode, 0, fixture.stderr)
            path = directory / "capture.json"
            path.write_text(fixture.stdout)
            turns, _ = q.captured(path, tasks)
            self.assertEqual(len(turns), len(tasks))
            self.assertEqual(turns["R06"]["status"], "failed")
            self.assertEqual(turns["role-naruto"]["followUps"], ["怎么理解这个动作？"])
            self.assertEqual(turns["role-naruto"]["bindings"], [{"paragraph": 1, "cardIds": ["episode-2"]}])
            self.assertNotIn("〔", turns["role-naruto"]["answer"])
            with self.assertRaises(ValueError):
                q.blind(tasks, [turns, turns], ["x", "y"], directory / "alias", random.Random("1"))


if __name__ == "__main__":
    unittest.main()
