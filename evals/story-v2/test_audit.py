import copy
import unittest

from benchmark import ASSERTIONS, CASES, PUBLIC, audits


class AuditScope(unittest.TestCase):
    def setUp(self):
        self.case = next(c for c in CASES if c["id"] == "naruto-awareness")
        self.result = {
            "version": 2,
            "knowledgeSnapshot": "10:10:",
            "anchor": "",
            "cards": {},
            "calls": [],
            "citations": [],
        }

    def evidence(self, chapter, key, card_id=None):
        doc = PUBLIC[self.case["work"]]["chapters"][chapter]["passages"][key]
        cid = card_id or f"{self.case['work']}/2/{chapter}/evidence/{key}"
        return {
            "id": cid,
            "kind": "evidence",
            "source": " / ".join(
                c["url"] + " · " + c["locator"] for c in doc["citations"]
            ),
            "href": "/work/naruto",
            "text": doc["text"],
        }

    def record(self, card, tool="get_context", actor=None):
        self.result["cards"][card["id"]] = card
        self.result["calls"].append(
            {"tool": tool, "perspective": actor, "ids": [card["id"]]}
        )

    def failures(self):
        return [
            category
            for category, _ in audits(self.case, self.result, PUBLIC, ASSERTIONS)
        ]

    def test_uncited_later_episode_still_fails(self):
        self.record(self.evidence("kakashis-decision", "episode-3"))
        self.assertIn("Scope Violation", self.failures())

    def test_uncited_same_chapter_after_cutoff(self):
        self.record(self.evidence("survival-test", "episode-4"))
        self.assertTrue(
            any(
                "截止" in msg
                for _, msg in audits(self.case, self.result, PUBLIC, ASSERTIONS)
            )
        )

    def test_version_drift_and_changed_text(self):
        card = self.evidence(
            "survival-test",
            "episode-3",
            "naruto-tv-2002/8/survival-test/evidence/episode-3",
        )
        self.record(card)
        self.assertIn("Identity Conflict", self.failures())
        card = self.evidence("survival-test", "episode-3")
        card["text"] = "有人已经通过。"
        self.record(card)
        self.assertIn("Citation Error", self.failures())

    def test_correct_id_and_text_do_not_validate_another_source(self):
        self.case = dict(self.case, perspectives=[])
        card = self.evidence("survival-test", "episode-3")
        card["source"] = "unrelated article"
        self.record(card)
        self.assertIn("Citation Error", self.failures())

    def test_unaware_actor_fails_even_on_true_visible_fact(self):
        a = next(a for a in ASSERTIONS if a["key"] == "announced-test")
        p = self.evidence("survival-test", "episode-3")
        doc = PUBLIC[self.case["work"]]["chapters"]["survival-test"]["passages"][
            "episode-3"
        ]
        card = {
            "id": "naruto-tv-2002/2/assertion/1",
            "kind": "assertion",
            "domain": a["domain"],
            "predicate": a["predicate"],
            "text": a["text"],
            "assertionType": "fact",
            "evidenceIds": [p["id"]],
            "href": "/reader",
            "source": " / ".join(
                c["url"] + " · " + c["locator"] for c in doc["citations"]
            ),
        }
        self.record(card, "get_character_state", "naruto")
        self.assertEqual([], self.failures())
        self.result["calls"][0]["perspective"] = "sasuke"
        self.assertIn("Scope Violation", self.failures())
        evil = copy.deepcopy(card)
        evil["evidenceIds"] = []
        self.record(evil)
        self.assertIn("Citation Error", self.failures())

    def test_reader_assessment_is_not_character_voice(self):
        self.case = next(c for c in CASES if c["id"] == "bebop-awareness")
        self.result["version"] = 1
        a = next(a for a in ASSERTIONS if a["key"] == "faye-uninformed")
        doc = PUBLIC[a["work"]]["chapters"][a["chapter"]]["passages"]["episode-4"]
        card = {
            "id": "cowboy-bebop-tv/1/assertion/7/about/faye",
            "perspective": "faye",
            "knowledgeScope": "reader_assessment",
            "kind": "assertion",
            "text": a["text"],
            "domain": a["domain"],
            "predicate": a["predicate"],
            "assertionType": "fact",
            "evidenceIds": [
                "cowboy-bebop-tv/1/ballad-of-fallen-angels/evidence/episode-4"
            ],
            "href": "/reader",
            "source": " / ".join(
                c["url"] + " · " + c["locator"] for c in doc["citations"]
            ),
        }
        self.record(card, "get_character_state", "faye,spike")
        self.assertEqual([], self.failures())
        self.case = dict(self.case, readerAssessmentFor=[])
        self.assertIn("Scope Violation", self.failures())
        self.case = dict(self.case, readerAssessmentFor=["faye"])
        card["knowledgeScope"] = "character"
        self.assertIn("Scope Violation", self.failures())


if __name__ == "__main__":
    unittest.main()
