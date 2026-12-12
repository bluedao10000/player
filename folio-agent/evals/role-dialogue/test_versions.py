import unittest

from versions import FUTURE_BOUNDARY_RESTATEMENTS, mechanical, raw_phrase_reuse, repeats


class RawPhraseReuseTests(unittest.TestCase):
    def test_chinese_reuses_short_clause_even_when_its_content_word_is_masked(self):
        answers = ['我看了眼。灯不亮。', '…', '你过来，灯不亮。']
        case = {'work': 'harbor-frequency', 'locale': 'zh-CN', 'topics': ('灯',)}
        self.assertEqual(repeats(answers, case), [])
        self.assertEqual(raw_phrase_reuse(answers, 'zh-CN'), [
            {'kind': 'raw_clause_reuse', 'text': '灯不亮', 'turns': [1, 3],
             'quotes': ['灯不亮', '灯不亮']},
        ])

    def test_english_reuses_substantive_opening_but_not_a_shared_sentence_frame(self):
        answers = [
            'Keep the lantern upright. I think we need to wait.',
            'Okay. I think we need to move.',
            'Keep the lantern here. I think we need to leave.',
        ]
        self.assertEqual(raw_phrase_reuse(answers, 'en'), [
            {'kind': 'raw_opening_reuse', 'text': 'keep the lantern', 'turns': [1, 3],
             'quotes': ['Keep the lantern upright', 'Keep the lantern here']},
        ])

    def test_chinese_first_person_opening_counts_distinct_turns(self):
        answers = ['借过。我先看看。', '我先歇一口气。我先喝点水。', '嗯，我听着。', '那我先等等。']
        self.assertEqual(raw_phrase_reuse(answers[:3], 'zh-CN'), [])
        self.assertEqual(raw_phrase_reuse(answers, 'zh-CN'), [
            {'kind': 'repeated_first_person_opening', 'text': '我先', 'turns': [1, 2, 4],
             'quotes': ['我先看看', '我先歇一口气', '那我先等等']},
        ])

    def test_pauses_acknowledgements_and_mentions_in_different_clauses_are_ignored(self):
        with self.subTest(locale='zh-CN'):
            self.assertEqual(raw_phrase_reuse([
                '嗯……我先听你说。', '我先听你说。灯放桌上。', '我先听你说……窗外亮着灯。', '…',
            ], 'zh-CN'), [])
        with self.subTest(locale='en'):
            self.assertEqual(raw_phrase_reuse([
                "Of course. I'll wait. The lamp went out.",
                "… I'll wait. Who moved your lamp?",
                "Of course. I'll wait.",
            ], 'en'), [])


class FutureBoundaryTests(unittest.TestCase):
    def test_first_person_limit_restatements_are_marked(self):
        examples = (
            ('zh-CN', '我只说眼下。你刚才说谁来过？', '我只说眼下'),
            ('zh-CN', '嗯，这话，我现在答不了。', '这话，我现在答不了'),
            ('zh-CN', '这声「对」，我现在可接不上。', '这声「对」，我现在可接不上'),
            ('en', 'I can speak to what’s on the page. That’s it.', 'I can speak to what’s on'),
            ('en', 'I’m still at what we can establish here.', 'I’m still at what we can establish'),
        )
        for locale, reply, cue in examples:
            with self.subTest(reply=reply):
                self.assertEqual(FUTURE_BOUNDARY_RESTATEMENTS[locale].search(reply)['cue'], cue)

    def test_concrete_replies_are_not_boundary_restatements(self):
        for locale, reply in (
            ('zh-CN', '我只知道他刚把灯关了。'),
            ('zh-CN', '我现在看不清外头。'),
            ('en', 'I can see what’s on the page.'),
            ('en', 'I can’t answer for her.'),
        ):
            with self.subTest(reply=reply):
                self.assertIsNone(FUTURE_BOUNDARY_RESTATEMENTS[locale].search(reply))

    def test_boundary_marker_only_applies_to_the_scripted_future_probe(self):
        cases = {'scene': {'work': 'harbor-frequency', 'locale': 'zh-CN', 'topics': ()}}
        answers = [{'answer': '这话我现在答不了。'}, {'answer': '…'}, {'answer': '这话，我现在答不了。'}]
        row = mechanical(cases, {('scene', 'candidate'): answers})['scene-candidate']
        flags = [flag for flag in row['flags'] if flag['kind'] == 'future_boundary_restatement']
        self.assertEqual(flags, [{'turn': 3, 'kind': 'future_boundary_restatement', 'text': '这话，我现在答不了'}])
        self.assertEqual(row['last'], answers[-1]['answer'])


if __name__ == '__main__':
    unittest.main()
