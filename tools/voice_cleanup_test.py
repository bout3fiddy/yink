"""Unit tests for tools/voice_cleanup.py and tools/hear.py config/vocab integration."""

from __future__ import annotations

import hashlib
import io
import os
import zipfile
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import hear
import voice_cleanup as vc


class AtomizationTest(unittest.TestCase):
    def test_lossless_boundaries(self) -> None:
        cases = [
            ("So—um—the", ["So", "um", "the"]),
            ("嗯，useState很好。", ["嗯", "，", "useState", "很", "好", "。"]),
            ("a--um–b", ["a", "um", "b"]),
            ("--no-verify follow-up", ["--no-verify", "follow-up"]),
            (
                "https://x.test/a--b?q=中 a@b.test",
                ["https://x.test/a--b?q=中", "a@b.test"],
            ),
            ('  “hello,”\tworld!  ', ["“hello,”", "world!"]),
        ]
        for text, expected in cases:
            atoms = vc.atoms_of(text)
            self.assertEqual([a.core for a in atoms.items], expected)
            rebuilt = atoms.leading + "".join(a.core + a.sep for a in atoms.items)
            self.assertEqual(rebuilt, text)


class CrfTest(unittest.TestCase):
    def test_structural_masks_prevent_half_spans(self) -> None:
        raw = {
            "start": [0.0] * 15,
            "end": [0.0] * 15,
            "trans": [[0.0] * 15 for _ in range(15)],
        }
        start, end, trans = vc._build_action_crf(raw, 0.0)
        for begin, inside, finish in ((4, 5, 6), (8, 9, 10), (11, 12, 13)):
            em = np.zeros((3, 15), dtype=np.float32)
            em[0, begin] = 20.0
            em[1, inside] = 20.0
            em[2, 0] = 10.0
            path = vc.crf_gated_decode(em, start, end, trans, 0.0)
            self.assertEqual(path, [begin, inside, finish])
            self.assertEqual(end[begin], vc.NEG_INF)
            self.assertEqual(end[inside], vc.NEG_INF)
        self.assertEqual(start[13], vc.NEG_INF)

    def test_joint_span_posterior_gate(self) -> None:
        raw = {
            "start": [0.0] * 15,
            "end": [0.0] * 15,
            "trans": [[0.0] * 15 for _ in range(15)],
        }
        start, end, trans = vc._build_action_crf(raw, 0.0)
        em = np.full((3, 15), -40.0, dtype=np.float32)
        em[0, 0], em[0, 3] = 0.0, 0.5
        em[1, 0], em[1, 3] = 0.0, 0.5
        em[2, 0], em[2, 3] = 10.0, 0.0
        self.assertEqual(vc.crf_gated_decode(em, start, end, trans, 0.5), [0, 0, 0])
        self.assertEqual(vc.crf_gated_decode(em, start, end, trans, 0.35), [3, 3, 0])


class SafetyTest(unittest.TestCase):
    def test_protects_terms_negations_and_code(self) -> None:
        words = ["Keep", "Haiku", "and", "not", "useState"]
        actions = [
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_RESTART,
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_RESTART,
            vc.ACTION_DELETE_RESTART,
        ]
        vc.enforce_safety(words, actions, [False] * 5, frozenset({"haiku"}))
        self.assertEqual(actions, [vc.ACTION_KEEP] * 5)

    def test_protects_quotative_and_grammatical_like_and_subordinate_i_mean(self) -> None:
        words = ["I", "do", "like", "the", "app"]
        actions = [vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP, vc.ACTION_KEEP]
        vc.enforce_safety(words, actions, [False] * 5, frozenset())
        self.assertEqual(actions[2], vc.ACTION_KEEP)

        words2 = ["She", "was", "like", "wait", "stop"]
        actions2 = [vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP, vc.ACTION_KEEP]
        vc.enforce_safety(words2, actions2, [False] * 5, frozenset())
        self.assertEqual(actions2[2], vc.ACTION_KEEP)

        words3 = ["what", "I", "mean", "is", "um", "this"]
        actions3 = [
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_FILLER,
            vc.ACTION_DELETE_FILLER,
            vc.ACTION_KEEP,
            vc.ACTION_DELETE_FILLER,
            vc.ACTION_KEEP,
        ]
        vc.enforce_safety(words3, actions3, [False] * 6, frozenset())
        self.assertEqual(actions3, [vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_KEEP, vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP])

    def test_all_delete_is_restored(self) -> None:
        words = ["Um,", "uh"]
        actions = [vc.ACTION_DELETE_FILLER, vc.ACTION_DELETE_FILLER]
        vc.enforce_safety(words, actions, [False, False], frozenset())
        self.assertEqual(actions, [vc.ACTION_KEEP, vc.ACTION_KEEP])


class RenderTest(unittest.TestCase):
    def test_scalar_zero_casing_and_dash_seam(self) -> None:
        self.assertEqual(vc._apply_casing("useState", 1), "UseState")
        self.assertEqual(vc._apply_casing("IPhone", 2), "iPhone")
        self.assertEqual(vc._apply_punct("So", "—", 1, "the"), ("So", " "))

    def test_render_strips_filler_and_promotes_sentence_cap(self) -> None:
        atoms = vc.atoms_of("Um, ship it.")
        n = len(atoms.items)
        left = np.zeros((n, 64), dtype=np.float32)
        right = np.zeros((n, 64), dtype=np.float32)
        case = np.zeros((n, 4), dtype=np.float32)
        pw = np.zeros((9, 131), dtype=np.float32)
        pb = np.zeros(9, dtype=np.float32)
        pb[0] = 10.0
        actions = [vc.ACTION_DELETE_FILLER, vc.ACTION_KEEP, vc.ACTION_KEEP]
        out = vc.render_clean(atoms, left, right, case, actions, pw, pb, {})
        self.assertEqual(out, "Ship it.")


class VocabularyTest(unittest.TestCase):
    def test_voice_environment_prefers_yink_and_keeps_old_installs(self) -> None:
        with patch.dict(os.environ, {"TLDRAW_SYNC_VOICE_CLEANUP": "1"}, clear=True):
            self.assertEqual(vc.yink_env("VOICE_CLEANUP"), "1")
            os.environ["YINK_VOICE_CLEANUP"] = "0"
            self.assertEqual(vc.yink_env("VOICE_CLEANUP"), "0")
            self.assertIsNone(vc.yink_env("CLEANUP_DIR"))

    def test_board_brief_priority_and_sounds_like(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            boards = Path(tmp)
            a = boards / "Mechanics (acc4ecca1f00000c)"
            b = boards / "Board UX (7592756392000006)"
            a.mkdir()
            b.mkdir()
            (a / "brief.md").write_text(
                "# Mechanics: the board now\n6 pages. Agents on it: Heron, Flint.\n",
                encoding="utf-8",
            )
            (b / "brief.md").write_text(
                "# Board UX: the board now\n2 pages. Agents on it: Sage, Fern.\n",
                encoding="utf-8",
            )
            vocab = vc.build_vocabulary(
                user_terms=["Hex"],
                sounds_like={"hyco": "Haiku", "back and": "backend", "heck": "Hex"},
                boards_dir=boards,
                session_id="acc4ecca1f00000c",
            )
            self.assertEqual(vocab.terms[:5], ("Yink", "Hex", "backend", "Haiku", "Mechanics"))
            self.assertIn("Heron", vocab.terms)
            self.assertIn("Flint", vocab.terms)
            self.assertIn("Sage", vocab.terms)
            self.assertEqual(vocab.whisper_prompt(), "Hex.")
            empty_prompt_vocab = vc.build_vocabulary(boards_dir=boards, session_id="acc4ecca1f00000c")
            self.assertEqual(empty_prompt_vocab.whisper_prompt(), "")
            self.assertIn("Heron", empty_prompt_vocab.terms)

            fixed = vocab.apply_sounds_like("Optional heck back and with hyco, check backend.")
            self.assertEqual(fixed, "Optional Hex backend with Haiku, check backend.")
            self.assertEqual(vocab.apply_sounds_like("check this"), "check this")

    def test_prompt_echo_and_session_from_path(self) -> None:
        prompt = "Yink, Mechanics, Heron, Flint."
        self.assertTrue(vc.is_prompt_echo("Yink, Mechanics, Heron, Flint.", prompt))
        self.assertTrue(vc.is_prompt_echo("Yink, Mechanics, Heron", prompt))
        self.assertFalse(vc.is_prompt_echo("Can Heron check the build?", prompt))
        self.assertEqual(
            vc.session_from_path("/tmp/board-ear-acc4ecca1f00000c-abc/voice-1.webm"),
            "acc4ecca1f00000c",
        )
        self.assertIsNone(vc.session_from_path("/tmp/other/said.webm"))


class SpeechStateTest(unittest.TestCase):
    def test_idle_only_after_last_listener_leaves(self):
        with patch.object(hear.time, "monotonic", return_value=0) as clock:
            audience = hear.Audience()
            audience.join()
            audience.join()
            audience.leave()
            clock.return_value = hear.IDLE_S + 1
            self.assertEqual(audience.phase(), "serving")
            audience.leave()
            clock.return_value += hear.IDLE_S
            self.assertEqual(audience.phase(), "waiting")
            clock.return_value += 1
            self.assertEqual(audience.phase(), "expired")

    def test_lost_ear_reconnects_once_and_reuses_the_successor(self):
        lost, fresh = Mock(), Mock()
        lost.makefile.return_value = io.StringIO("")
        fresh.makefile.return_value = io.StringIO("first\nsecond\n")
        with patch.object(hear, "reach", side_effect=[lost, fresh]) as reach:
            listener = hear.Listener()
            self.assertEqual(listener.ask("a"), "first")
            self.assertEqual(listener.ask("b"), "second")
            lost.close.assert_called_once()
            self.assertEqual(reach.call_count, 2)

    def test_late_partial_cannot_reopen_a_finished_recording(self):
        records = {}
        self.assertIsNone(hear.voice_progress(records, "one-shot", True, 0))
        first = hear.voice_progress(records, "a", False, 0)
        first.start = 500
        first.words.append("hello")
        self.assertIs(hear.voice_progress(records, "a", True, 1), first)
        records["a"] = hear.Completed(1)
        self.assertIsInstance(hear.voice_progress(records, "a", False, 901), hear.Completed)
        after = hear.voice_progress(records, "a", False, 902)
        self.assertEqual((after.start, after.words), (0, []))

    def test_model_only_promoted_when_verified_and_complete(self):
        for result in ("corrupt", "missing", "ready"):
            archive = io.BytesIO()
            with zipfile.ZipFile(archive, "w") as zipped:
                names = vc.MODEL_FILES[1:] if result == "missing" else vc.MODEL_FILES
                for name in names:
                    zipped.writestr("tagger/" + name, b"example")
            content = archive.getvalue()
            digest = "wrong" if result == "corrupt" else hashlib.sha256(content).hexdigest()
            with (
                self.subTest(result=result),
                tempfile.TemporaryDirectory() as home,
                patch.object(vc, "yink_env", return_value=None),
                patch.object(vc, "MODEL_SHA256", digest),
                patch.object(vc.urllib.request, "urlopen", return_value=io.BytesIO(content)) as get,
                patch("sys.stderr", io.StringIO()),
            ):
                target = Path(home) / "cleanup-v3"
                found = vc.ensure_cleanup_model(home, quiet=True)
                if result == "ready":
                    self.assertEqual(found, target)
                    self.assertEqual(vc.ensure_cleanup_model(home, quiet=True), target)
                else:
                    self.assertIsNone(found)
                    self.assertFalse(target.exists())
                get.assert_called_once()
                self.assertEqual(list(Path(home).glob("cleanup-v3-dl-*")), [])

    def test_board_expiry_and_capacity_rebuild_just_the_requested_vocabulary(self):
        cache = vc.BoardVocabCache(ttl_s=10)
        cache.capacity = 2
        with patch.object(vc.time, "monotonic", return_value=0) as clock:
            first = cache.get(["alpha"], {}, "a")
            clock.return_value = 9
            self.assertIs(cache.get([], {}, "a"), first)
            clock.return_value = 10
            updated = cache.get(["beta"], {}, "a")
            self.assertIsNot(updated, first)
            cache.get([], {}, "b")
            cache.get([], {}, "c")
            self.assertIsNot(cache.get([], {}, "a"), updated)


RATE = 16000


def tone(seconds: float, loud: float = 0.2) -> np.ndarray:
    return (loud * np.sin(np.arange(int(seconds * RATE)) * 0.3)).astype(np.float32)


def room(seconds: float) -> np.ndarray:
    return tone(seconds, 0.001)


class TinyModelTest(unittest.TestCase):
    def told(self, text: str) -> dict:
        with tempfile.TemporaryDirectory() as folder:
            config = os.path.join(folder, "voice.toml")
            Path(config).write_text(text)
            with patch.object(hear, "CONFIG", config):
                return hear.chosen()

    def test_only_its_own_line_chooses_it(self) -> None:
        self.assertEqual(self.told('hear = "here"\nmodel = "tiny"\n')["model"], "tiny")
        self.assertNotIn("model", self.told('hear = "here"\n'))
        self.assertNotIn("model", self.told('hear = "here"\nmodel = "other"\n'))

    def test_the_usual_model_hears_when_its_files_are_missing(self) -> None:
        usual = object()
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(hear, "TINY", folder),
            patch.object(hear, "chosen", return_value={"hear": "here", "model": "tiny"}),
            patch.object(hear, "models_mlx", return_value=usual),
            patch.object(hear, "models_faster", return_value=usual),
        ):
            self.assertIs(hear.models(), usual)


class RecordingsTest(unittest.TestCase):
    """A voice message heard as it is recorded, by a model that says how long what it heard is."""

    def setUp(self) -> None:
        self.calls: list[float] = []
        self.sound = np.zeros(0, dtype=np.float32)
        self.busy = False
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = os.path.join(self.folder.name, "voice.webm")
        Path(self.path).write_bytes(b"one file")
        self.ear = self.made(True)

    def made(self, guesses: bool) -> hear.Recordings:
        def heard(sound, _name, _prompt=""):
            seconds = round(len(sound) / RATE, 1) if not isinstance(sound, str) else -1
            self.calls.append(seconds)
            return f"{seconds}s"

        return hear.Recordings(heard, lambda _path: self.sound, RATE, lambda: self.busy, guesses)

    def comes(self, *parts: np.ndarray, whole: bool = False) -> str:
        self.sound = np.concatenate(parts)
        return self.ear.hear(self.path, "a", whole)

    def test_words_are_ready_when_the_person_rests_before_sending(self) -> None:
        self.comes(tone(3))
        self.assertEqual(self.calls, [])
        self.comes(tone(3), room(1))
        self.assertEqual(self.calls, [4.0])
        self.comes(tone(3), room(2))
        self.assertEqual(self.calls, [4.0])
        self.assertEqual(self.comes(tone(3), room(2.4), whole=True), "4.0s")
        self.assertEqual(self.calls, [4.0])

    def test_words_said_after_a_rest_are_heard_with_those_before_it(self) -> None:
        self.comes(tone(3), room(1))
        self.assertEqual(self.comes(tone(3), room(1), tone(0.5), whole=True), "4.5s")

        self.ear = self.made(True)
        self.comes(tone(3), room(1))
        self.assertEqual(self.comes(tone(3), room(1), tone(0.5, 0.05), whole=True), "4.5s")

    def test_nothing_is_heard_ahead_while_another_waits_or_where_it_is_paid_for(self) -> None:
        self.busy = True
        self.comes(tone(3), room(1))
        self.busy = False
        self.ear = self.made(False)
        self.comes(tone(3), room(1))
        self.assertEqual(self.calls, [])
        self.assertEqual(self.comes(tone(3), room(1), whole=True), "4.0s")

    def test_a_long_message_is_cut_at_its_pauses_and_each_stretch_heard_once(self) -> None:
        first = [tone(16), room(1)]
        self.comes(*first, tone(2))
        self.assertEqual(self.calls, [16.3])
        self.assertEqual(self.comes(*first, tone(4), whole=True), "16.3s 4.7s")
        self.assertEqual(self.calls, [16.3, 4.7])

    def test_a_room_is_not_heard_and_a_soft_voice_is(self) -> None:
        self.comes(room(2))
        self.assertEqual(self.comes(room(3), whole=True), "")
        self.assertEqual(self.calls, [])
        soft = [tone(1, 0.005), room(0.4), tone(1, 0.005)]
        self.ear = self.made(True)
        self.comes(*soft)
        self.assertEqual(self.comes(*soft, whole=True), "2.4s")

    def test_files_one_after_another_are_read_as_one_sound(self) -> None:
        head = b"\x1a\x45\xdf\xa3\x9f\x42\x82\x84webm"
        one, two = head + b"\x1a\x45\xdf\xa3" + b"." * 99, head + b"second"
        self.assertEqual(hear.files_split(one + two), [one, two])
        self.assertEqual(hear.files_split(one), [one])
        self.assertEqual(hear.files_split(b"mp4"), [b"mp4"])
        Path(self.path).write_bytes(one + two)
        read = hear.sound_read(self.path, lambda path: list(Path(path).read_bytes()))
        self.assertEqual(bytes(read.tolist()), one + two)


class LiveModelTest(unittest.TestCase):
    folder = vc.yink_env("CLEANUP_DIR")

    @unittest.skipUnless(
        folder and vc.model_ready(Path(folder)),
        "live cleanup-v3 model directory not provided",
    )
    def test_live_tagger_cleans_fillers_and_corrections(self) -> None:
        tagger = vc.CleanupTagger(Path(self.folder))
        self.assertEqual(tagger.clean("We can, uh, ship today."), "We can ship today.")
        self.assertEqual(
            tagger.clean("Send the report on Tuesday, no wait, Wednesday."),
            "Send the report on Wednesday.",
        )
        self.assertEqual(
            tagger.clean("Keep useState and --no-verify unchanged.", ["useState"]),
            "Keep useState and --no-verify unchanged.",
        )


if __name__ == "__main__":
    unittest.main()
