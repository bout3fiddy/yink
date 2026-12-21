#!/usr/bin/env python3
"""Fast unit tests for tools/board_route.py (no MLX weights required)."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import board_route as br  # noqa: E402


SAMPLE_BOARDS = [
    {
        "id": "b1",
        "name": "Board UX/UI Design",
        "path": "Yink dev / Tech",
        "about": "How the board looks and feels: Home, Settings, the chat, phones.",
    },
    {
        "id": "b2",
        "name": "Issues",
        "path": "Yink dev / Tech",
        "about": "Yink issues, investigations and proposed fixes.",
    },
    {
        "id": "b3",
        "name": "Promo",
        "path": "Yink dev / Branding",
        "about": "Telling people about Yink: promo videos, scripts, X and LinkedIn posts.",
    },
]


class BoardRouteTest(unittest.TestCase):
    def test_lexical_routes_clear_match(self) -> None:
        router = br.LexicalRouter(SAMPLE_BOARDS)
        res = router.route("Draft a LinkedIn post and promo video script")
        self.assertEqual(res["board_id"], "b3")
        self.assertEqual(res["action"], "route")
        self.assertGreaterEqual(res["confidence"], 0.45)

    def test_lexical_flags_out_of_domain_as_new_or_clarify(self) -> None:
        router = br.LexicalRouter(SAMPLE_BOARDS)
        res = router.route("Compare espresso grinders under 400 euros")
        self.assertIn(res["action"], ("new_board", "clarify"))
        self.assertIsNone(res["board_id"])

    def test_decide_action_thresholds(self) -> None:
        by_id = {b["id"]: b for b in SAMPLE_BOARDS}
        # High confidence + clear margin -> route
        r = br._decide_action([("b1", 0.78), ("b2", 0.14), ("__new__", 0.08)], by_id, 0.55, 0.20)
        self.assertEqual(r["action"], "route")
        self.assertEqual(r["board_id"], "b1")
        # Close top-2 -> clarify
        c = br._decide_action([("b1", 0.52), ("b2", 0.40), ("__new__", 0.08)], by_id, 0.55, 0.20)
        self.assertEqual(c["action"], "clarify")
        # Winning __new__ -> new_board
        n = br._decide_action([("__new__", 0.65), ("b1", 0.20), ("b2", 0.15)], by_id, 0.55, 0.20)
        self.assertEqual(n["action"], "new_board")
        self.assertIsNone(n["board_id"])


if __name__ == "__main__":
    unittest.main()
