#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "mlx>=0.29",
#   "mlx-lm>=0.31",
#   "tokenizers>=0.21",
#   "safetensors>=0.4",
#   "numpy>=1.26",
# ]
# ///
"""Prototype board router for Home's quick composer.

Routes a user's question or note to the best matching board using only board metadata
(name, folder path, and AGENTS.md About line) — no full-text search index.

Supports three engines for benchmarking:
  - jev     : chaoliangUNSW/Jev-Style-0.8B-Decision-v3-MLX (8-bit, single-pass calibrated)
  - potion  : minishlab/potion-multilingual-128M (static embeddings, CPU)
  - lexical : zero-dependency token overlap baseline

Examples:
  uv run --script tools/board_route.py --query "where are we on the mobile composer?"
  uv run --script tools/board_route.py --engine all --bench
  uv run --script tools/board_route.py --serve --port 7792
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import re
import resource
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

HF_HUB = Path.home() / ".cache" / "huggingface" / "hub"
JEV_REPO = "models--chaoliangUNSW--Jev-Style-0.8B-Decision-v3-MLX"
POTION_REPO = "models--minishlab--potion-multilingual-128M"
NEW_BOARD_KEY = "__new__"
NEW_BOARD_DESC = (
    "None of the existing boards fit this topic; it belongs on a new board or scratch pad."
)
IDLE_S = 30 * 60
STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "for", "from",
    "get", "have", "how", "i", "if", "in", "is", "it", "just", "me", "my", "of", "on",
    "or", "our", "so", "that", "the", "this", "to", "up", "we", "what", "when", "where",
    "which", "why", "with", "you", "your", "about", "check", "give", "status", "update",
})


def _latest_snapshot(repo_dir_name: str) -> Path:
    snaps = sorted((HF_HUB / repo_dir_name / "snapshots").glob("*"))
    if not snaps:
        raise FileNotFoundError(f"Cached HF snapshot not found under {HF_HUB / repo_dir_name}")
    return snaps[-1]


def load_catalog(registry_path: Path, boards_dir: Path) -> list[dict[str, str]]:
    """Read board metadata (id, name, folder path, About line) from sessions.registry."""
    lines = registry_path.read_text(encoding="utf-8").splitlines()
    data = json.loads(lines[1] if len(lines) > 1 and not lines[0].startswith("{") else lines[0])
    proj_by_id = {p["id"]: p for p in data.get("projects", [])}

    def proj_path(pid: str | None) -> str:
        parts: list[str] = []
        seen: set[str] = set()
        while pid and pid in proj_by_id and pid not in seen:
            seen.add(pid)
            parts.append(proj_by_id[pid].get("name", ""))
            pid = proj_by_id[pid].get("parent")
        return " / ".join(reversed([p for p in parts if p]))

    board_proj: dict[str, str] = {}
    for p in data.get("projects", []):
        pp = proj_path(p["id"])
        for bid in p.get("boards", []):
            board_proj[bid] = pp

    about_by_id: dict[str, str] = {}
    if boards_dir.exists():
        for entry in boards_dir.iterdir():
            m = re.search(r"\(([0-9a-f]+)\)$", entry.name)
            if not m:
                continue
            ag = entry / "AGENTS.md"
            if not ag.is_file():
                continue
            for line in ag.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("About:"):
                    about_by_id[m.group(1)] = line[6:].strip()
                    break

    boards: list[dict[str, str]] = []
    for s in data.get("sessions", []):
        bid = s["id"]
        boards.append({
            "id": bid,
            "name": (s.get("name") or "Scratch pad").strip(),
            "path": board_proj.get(bid, ""),
            "about": about_by_id.get(bid, ""),
        })
    return boards


def board_label(b: dict[str, str]) -> str:
    head = f"{b['name']} ({b['path']})" if b["path"] else b["name"]
    return f"{head} — {b['about']}" if b["about"] else head


def _tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+", text.lower()) if len(t) > 1 and t not in STOPWORDS]


def _decide_action(
    ranked: list[tuple[str, float]],
    board_by_id: dict[str, dict[str, str]],
    route_min: float,
    margin_min: float,
) -> dict[str, Any]:
    top_id, top_p = ranked[0]
    second_p = ranked[1][1] if len(ranked) > 1 else 0.0
    margin = top_p - second_p
    if top_id == NEW_BOARD_KEY:
        action = "new_board" if top_p >= 0.45 else "clarify"
    elif top_p >= route_min and margin >= margin_min:
        action = "route"
    else:
        action = "clarify"

    alts = [
        {
            "board_id": bid,
            "board_name": "New board" if bid == NEW_BOARD_KEY else board_by_id[bid]["name"],
            "prob": round(float(prob), 4),
        }
        for bid, prob in ranked[:3]
    ]
    return {
        "action": action,
        "board_id": None if top_id == NEW_BOARD_KEY else top_id,
        "board_name": "New board" if top_id == NEW_BOARD_KEY else board_by_id[top_id]["name"],
        "confidence": round(float(top_p), 4),
        "margin": round(float(margin), 4),
        "alternatives": alts,
    }


class LexicalRouter:
    name = "lexical"

    def __init__(self, boards: list[dict[str, str]]) -> None:
        self.boards = boards
        self.board_by_id = {b["id"]: b for b in boards}
        docs = [set(_tokens(board_label(b))) for b in boards]
        df: dict[str, int] = {}
        for d in docs:
            for t in d:
                df[t] = df.get(t, 0) + 1
        n = max(1, len(docs))
        self.idf = {t: math.log((n + 1) / (c + 1)) + 1.0 for t, c in df.items()}
        self.name_toks = [set(_tokens(b["name"])) for b in boards]
        self.doc_toks = docs

    def route(self, query: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        q = set(_tokens(query))
        scores: list[tuple[str, float]] = []
        for b, nt, dt in zip(self.boards, self.name_toks, self.doc_toks):
            s = sum(self.idf.get(t, 1.0) for t in (q & dt))
            s += 1.5 * sum(self.idf.get(t, 1.0) for t in (q & nt))
            scores.append((b["id"], s))
        scores.append((NEW_BOARD_KEY, 0.8))
        mx = max(s for _, s in scores)
        exps = [math.exp(s - mx) for _, s in scores]
        total = sum(exps)
        probs = [e / total for e in exps]
        ranked = sorted(zip([k for k, _ in scores], probs), key=lambda x: -x[1])
        out = _decide_action(ranked, self.board_by_id, route_min=0.45, margin_min=0.15)
        out["latency_ms"] = round((time.perf_counter() - t0) * 1000, 2)
        out["engine"] = self.name
        return out


class PotionRouter:
    name = "potion-128m"

    def __init__(self, boards: list[dict[str, str]]) -> None:
        import numpy as np
        from safetensors import safe_open
        from tokenizers import Tokenizer

        self.np = np

        self.boards = boards
        self.board_by_id = {b["id"]: b for b in boards}
        self._vec_cache: dict[str, Any] = {}
        snap = _latest_snapshot(POTION_REPO)
        self.tk = Tokenizer.from_file(str(snap / "tokenizer.json"))
        with safe_open(str(snap / "model.safetensors"), framework="numpy") as f:
            self.emb = f.get_tensor("embeddings")
        self.board_vecs = self._vectors_for(boards)

    def _vectors_for(self, boards: list[dict[str, str]]) -> Any:
        np = self.np
        if not boards:
            return np.zeros((0, self.emb.shape[1]), dtype=np.float32)
        vecs = []
        for b in boards:
            lbl = board_label(b)
            v = self._vec_cache.get(lbl)
            if v is None:
                v = self._embed(lbl)
                self._vec_cache[lbl] = v
            vecs.append(v)
        return np.stack(vecs, axis=0)

    def _embed(self, text: str) -> Any:
        np = self.np
        ids = [i for i in self.tk.encode(text, add_special_tokens=False).ids if i < len(self.emb)]
        if not ids:
            return np.zeros(self.emb.shape[1], dtype=np.float32)
        v = self.emb[ids].astype(np.float32).mean(axis=0)
        n = float(np.linalg.norm(v))
        return v / n if n > 1e-8 else v

    def route(self, query: str) -> dict[str, Any]:
        np = self.np
        t0 = time.perf_counter()
        qv = self._embed(query)
        sims = (self.board_vecs @ qv).astype(np.float64)
        # Include a fixed threshold logit for "__new__" when cosine similarity is low.
        all_keys = [b["id"] for b in self.boards] + [NEW_BOARD_KEY]
        all_scores = np.append(sims, 0.28)
        temp = 0.08
        z = (all_scores - all_scores.max()) / temp
        p = np.exp(z)
        p /= p.sum()
        ranked = sorted(zip(all_keys, p.tolist()), key=lambda x: -x[1])
        out = _decide_action(ranked, self.board_by_id, route_min=0.50, margin_min=0.18)
        out["top_cosine"] = round(float(sims.max()), 4)
        out["latency_ms"] = round((time.perf_counter() - t0) * 1000, 2)
        out["engine"] = self.name
        return out


class JevRouter:
    name = "jev-0.8b-8bit"

    def __init__(self, boards: list[dict[str, str]]) -> None:
        self.boards = boards
        self.board_by_id = {b["id"]: b for b in boards}
        snap = _latest_snapshot(JEV_REPO)
        spec = importlib.util.spec_from_file_location(
            "jev_style_decision_mlx", snap / "jev_style_decision_mlx.py"
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.engine = mod.JevStyleDecisionMLX(
            model_dir=snap, precision="8bit", category="intent"
        )
        # Put full board descriptions in state (25.6K token budget) so head stays tiny
        # (2048 token hard cap, where options are rendered twice).
        self.key_to_id: dict[str, str] = {}
        self.catalog_lines: list[str] = []
        self.options: dict[str, str] = {}
        for i, b in enumerate(boards, 1):
            k = f"B{i}"
            self.key_to_id[k] = b["id"]
            self.catalog_lines.append(f"{k}: {board_label(b)}")
            self.options[k] = b["name"]
        self.key_to_id[NEW_BOARD_KEY] = NEW_BOARD_KEY
        self.catalog_lines.append(f"{NEW_BOARD_KEY}: {NEW_BOARD_DESC}")
        self.options[NEW_BOARD_KEY] = "None (new board)"
        self.catalog_text = "\n".join(self.catalog_lines)
        self.question = (
            "Which board from the catalog should handle this user message? "
            f"Pick the single best board, or {NEW_BOARD_KEY} if none fit."
        )
        # Warm up Metal shaders with a tiny call.
        self.route("warm up")

    def route(self, query: str) -> dict[str, Any]:
        t0 = time.perf_counter()
        state = (
            "Boards:\n"
            f"{self.catalog_text}\n\n"
            f"User message from Home: {query}"
        )
        res = self.engine.decide(
            state=state,
            question=self.question,
            options=self.options,
            category="intent",
        )
        ranked = sorted(
            ((self.key_to_id[k], p) for k, p in res["probabilities"].items()),
            key=lambda x: -x[1],
        )
        out = _decide_action(ranked, self.board_by_id, route_min=0.55, margin_min=0.20)
        out["concentration"] = round(float(res["entropy_concentration"]), 4)
        out["input_tokens"] = int(res["input_tokens"])
        out["head_tokens"] = int(res["head_tokens"])
        out["latency_ms"] = round((time.perf_counter() - t0) * 1000, 2)
        out["engine"] = self.name
        return out


class HybridRouter:
    """Two-stage router: fast Lexical+Potion shortlist (top-6) -> Jev-0.8B calibrated judge."""

    name = "hybrid-shortlist-jev"

    def __init__(self, boards: list[dict[str, str]], top_k: int = 10) -> None:
        self.boards = boards
        self.board_by_id = {b["id"]: b for b in boards}
        self.top_k = top_k
        self.lexical = LexicalRouter(boards)
        self.potion = PotionRouter(boards)
        snap = _latest_snapshot(JEV_REPO)
        spec = importlib.util.spec_from_file_location(
            "jev_style_decision_mlx", snap / "jev_style_decision_mlx.py"
        )
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.engine = mod.JevStyleDecisionMLX(
            model_dir=snap, precision="8bit", category="intent"
        )
        self.question = (
            "Which board should handle this user message? Pick the best matching board, "
            f"or {NEW_BOARD_KEY} only if none of the listed boards are relevant."
        )
        if boards:
            self.route("warm up")

    def _shortlist(
        self, query: str, boards: list[dict[str, str]]
    ) -> list[dict[str, str]]:
        lex = self.lexical if boards is self.boards else LexicalRouter(boards)
        q_toks = set(_tokens(query))
        lex_scores: list[tuple[str, float]] = []
        for b, nt, dt in zip(boards, lex.name_toks, lex.doc_toks):
            s = sum(lex.idf.get(t, 1.0) for t in (q_toks & dt))
            s += 1.5 * sum(lex.idf.get(t, 1.0) for t in (q_toks & nt))
            lex_scores.append((b["id"], s))
        lex_rank = {
            bid: i for i, (bid, _) in enumerate(sorted(lex_scores, key=lambda x: -x[1]))
        }

        qv = self.potion._embed(query)
        vecs = self.potion.board_vecs if boards is self.boards else self.potion._vectors_for(boards)
        sims = (vecs @ qv).tolist()
        pot_rank = {
            b["id"]: i
            for i, (b, _) in enumerate(sorted(zip(boards, sims), key=lambda x: -x[1]))
        }

        rrf = sorted(
            boards,
            key=lambda b: -(1.0 / (5 + lex_rank[b["id"]]) + 1.0 / (5 + pot_rank[b["id"]])),
        )
        return rrf[: self.top_k]

    def _route_threads(
        self,
        query: str,
        threads: list[dict[str, Any]],
        by_id: dict[str, dict[str, str]],
    ) -> dict[str, Any] | None:
        titled = [t for t in threads if t.get("page_name") or t.get("titles")][:12]
        if not titled:
            return None
        t0 = time.perf_counter()
        options: dict[str, str] = {}
        key_to_thread: dict[str, dict[str, Any]] = {}
        for i, t in enumerate(titled, 1):
            k = f"T{i}"
            key_to_thread[k] = t
            bname = by_id.get(t["board_id"], {}).get("name") or t.get("board_name") or ""
            bits = []
            if t.get("page_name"):
                bits.append(f"page '{t['page_name']}'")
            titles = [str(x) for x in (t.get("titles") or []) if x][:3]
            if titles:
                bits.append("topics: " + "; ".join(titles))
            state = t.get("state") or "idle"
            options[k] = f"{bname} ({state}) — {', '.join(bits)}"
        options["__other__"] = "None of these active threads; check all boards instead"

        res = self.engine.decide(
            state=f"User message from Home: {query}",
            question="Which existing chat thread should handle this message, or __other__?",
            options=options,
            category="intent",
        )
        ranked = sorted(res["probabilities"].items(), key=lambda x: -x[1])
        top_k, top_p = ranked[0]
        second_p = ranked[1][1] if len(ranked) > 1 else 0.0
        if top_k == "__other__" or top_p < 0.55 or (top_p - second_p) < 0.20:
            return None
        chosen = key_to_thread[top_k]
        bid = chosen["board_id"]
        return {
            "action": "route",
            "board_id": bid,
            "chat_id": chosen.get("chat_id"),
            "agent_name": chosen.get("agent_name"),
            "page": chosen.get("page"),
            "board_name": by_id.get(bid, {}).get("name") or chosen.get("board_name") or "",
            "confidence": round(float(top_p), 4),
            "margin": round(float(top_p - second_p), 4),
            "concentration": round(float(res["entropy_concentration"]), 4),
            "alternatives": [],
            "latency_ms": round((time.perf_counter() - t0) * 1000, 2),
            "engine": self.name,
            "via": "thread",
        }

    def route(
        self,
        query: str,
        boards: list[dict[str, str]] | None = None,
        threads: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        active = self.boards if boards is None else boards
        by_id = self.board_by_id if boards is None else {b["id"]: b for b in active}
        if threads:
            hit = self._route_threads(query, threads, by_id)
            if hit is not None:
                return hit
        t0 = time.perf_counter()
        if not active:
            return {
                "action": "new_board",
                "board_id": None,
                "board_name": "New board",
                "confidence": 1.0,
                "margin": 1.0,
                "alternatives": [],
                "latency_ms": 0.0,
                "engine": self.name,
                "via": "board",
            }
        cands = self._shortlist(query, active)
        key_to_id: dict[str, str] = {}
        options: dict[str, str] = {}
        for i, b in enumerate(cands, 1):
            k = f"B{i}"
            key_to_id[k] = b["id"]
            options[k] = board_label(b)
        key_to_id[NEW_BOARD_KEY] = NEW_BOARD_KEY
        options[NEW_BOARD_KEY] = NEW_BOARD_DESC

        res = self.engine.decide(
            state=f"User message from Home: {query}",
            question=self.question,
            options=options,
            category="intent",
        )
        ranked = sorted(
            ((key_to_id[k], p) for k, p in res["probabilities"].items()),
            key=lambda x: -x[1],
        )
        out = _decide_action(ranked, by_id, route_min=0.55, margin_min=0.20)
        out["concentration"] = round(float(res["entropy_concentration"]), 4)
        out["input_tokens"] = int(res["input_tokens"])
        out["head_tokens"] = int(res["head_tokens"])
        out["latency_ms"] = round((time.perf_counter() - t0) * 1000, 2)
        out["engine"] = self.name
        out["via"] = "board"
        return out


def default_eval_cases(boards: list[dict[str, str]]) -> list[dict[str, Any]]:
    """Build realistic spoken/typed test queries keyed by board name."""
    by_name = {b["name"].lower(): b["id"] for b in boards}

    def bid(name: str) -> str | None:
        if name == NEW_BOARD_KEY:
            return NEW_BOARD_KEY
        return by_name.get(name.lower())

    raw = [
        # Direct & clear
        ("direct", "How is the mobile Home composer looking?", ["Board UX/UI Design"]),
        ("direct", "Can we check the open bugs on the app?", ["Issues"]),
        ("direct", "What's the status of the tldraw-sync.com landing page?", ["Landing page"]),
        ("direct", "Where did we leave off on the one-step Mac installer?", ["Installation UX"]),
        ("direct", "Draft a short LinkedIn post announcing the new fast jump.", ["Promo"]),
        ("direct", "Update the developer README with the CLI commands.", ["Documentation"]),
        ("direct", "How does Google Antigravity integration work right now?", ["Integrations"]),
        ("direct", "Show me the bubble and quill icon ideas again.", ["Logo"]),
        ("direct", "What's our product roadmap for next quarter?", ["Product Vision"]),
        ("direct", "How do direct connections and extensions fit together?", ["Architecture"]),
        ("direct", "How fast is the board drawing and agent context loading?", ["Mechanics"]),
        ("direct", "Let's make a tiny playable puzzle sketch on the board.", ["Games"]),
        ("direct", "Can we sketch a four-bar chord progression?", ["Music"]),
        ("direct", "How is my 2k erg pacing looking this week?", ["Erg Coaching"]),
        ("direct", "Check what bugs the autonomous swarm found today.", ["Liquid Software"]),
        # Indirect / casual spoken phrasing (harder)
        ("spoken", "The bottom input bar on my phone looks way too boxy.", ["Board UX/UI Design"]),
        ("spoken", "Why did the voice recording stop working yesterday?", ["Issues"]),
        ("spoken", "Someone on macOS couldn't get HTTPS certificates set up.", ["Installation UX"]),
        ("spoken", "Can we add a new open-weight model provider?", ["Integrations"]),
        ("spoken", "I need a 20-second teaser video script for X.", ["Promo"]),
        # Ambiguous between two Yink dev boards
        ("ambiguous", "Why is Home slow to open and showing stale status?", ["Mechanics", "Issues"]),
        ("ambiguous", "The chat pane feels laggy when resizing on iPad.", ["Board UX/UI Design", "Issues"]),
        # Out-of-domain / new board
        ("new_board", "Plan a 5-day autumn hiking itinerary in the Dolomites.", [NEW_BOARD_KEY]),
        ("new_board", "Compare espresso grinders under 400 euros.", [NEW_BOARD_KEY]),
        ("new_board", "Grocery list for Sunday dinner: pasta, basil, pine nuts.", [NEW_BOARD_KEY]),
    ]
    cases = []
    for bucket, query, names in raw:
        expected = [bid(n) for n in names if bid(n) is not None]
        if expected:
            cases.append({"bucket": bucket, "query": query, "expected": expected})
    return cases


def run_benchmark(boards: list[dict[str, str]], engines: list[str]) -> dict[str, Any]:
    cases = default_eval_cases(boards)
    summary: dict[str, Any] = {"n_boards": len(boards), "n_cases": len(cases), "engines": {}}
    cls_map = {
        "lexical": LexicalRouter,
        "potion": PotionRouter,
        "jev": JevRouter,
        "hybrid": HybridRouter,
    }

    for eng_key in engines:
        t_load = time.perf_counter()
        router = cls_map[eng_key](boards)
        load_ms = round((time.perf_counter() - t_load) * 1000, 1)

        latencies: list[float] = []
        top1_ok = top2_ok = new_ok = new_total = routable_total = 0
        amb_clarify = amb_total = 0
        right_conf: list[float] = []
        wrong_conf: list[float] = []
        misses: list[dict[str, Any]] = []

        for c in cases:
            res = router.route(c["query"])
            latencies.append(res["latency_ms"])
            pred = res["board_id"] or NEW_BOARD_KEY
            top2 = [a["board_id"] or NEW_BOARD_KEY for a in res["alternatives"][:2]]
            hit1 = pred in c["expected"]
            hit2 = any(p in c["expected"] for p in top2)

            if c["bucket"] == "new_board":
                new_total += 1
                if res["action"] == "new_board" or pred == NEW_BOARD_KEY:
                    new_ok += 1
                else:
                    misses.append({"query": c["query"], "got": res["board_name"], "p": res["confidence"]})
            else:
                routable_total += 1
                if hit1:
                    top1_ok += 1
                    right_conf.append(res["confidence"])
                else:
                    wrong_conf.append(res["confidence"])
                    misses.append({
                        "query": c["query"],
                        "expected": [
                            next(b["name"] for b in boards if b["id"] == e) for e in c["expected"]
                        ],
                        "got": res["board_name"],
                        "action": res["action"],
                        "p": res["confidence"],
                    })
                if hit2:
                    top2_ok += 1
                if c["bucket"] == "ambiguous":
                    amb_total += 1
                    if res["action"] == "clarify" or hit1:
                        amb_clarify += 1

        rss_mb = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 * 1024), 1)
        lat_sorted = sorted(latencies)
        p50 = lat_sorted[len(lat_sorted) // 2]
        p90 = lat_sorted[min(len(lat_sorted) - 1, int(len(lat_sorted) * 0.9))]
        summary["engines"][router.name] = {
            "load_ms": load_ms,
            "p50_ms": round(p50, 2),
            "p90_ms": round(p90, 2),
            "top1_acc": f"{top1_ok}/{routable_total} ({100 * top1_ok / max(1, routable_total):.1f}%)",
            "top2_recall": f"{top2_ok}/{routable_total} ({100 * top2_ok / max(1, routable_total):.1f}%)",
            "new_board_acc": f"{new_ok}/{new_total} ({100 * new_ok / max(1, new_total):.1f}%)",
            "ambiguous_handled": f"{amb_clarify}/{amb_total}",
            "mean_conf_right": round(sum(right_conf) / len(right_conf), 3) if right_conf else 0.0,
            "mean_conf_wrong": round(sum(wrong_conf) / len(wrong_conf), 3) if wrong_conf else 0.0,
            "max_rss_mb": rss_mb,
            "misses": misses,
        }
    return summary


def serve(router: Any, port: int) -> None:
    last_hit = [time.monotonic()]
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            pass

        def do_GET(self) -> None:
            if self.path != "/health":
                self.send_error(404)
                return
            last_hit[0] = time.monotonic()
            payload = json.dumps({"ready": True, "engine": router.name}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self) -> None:
            if self.path != "/route":
                self.send_error(404)
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            query = str(body.get("query") or "").strip()
            raw_boards = body.get("boards")
            live_boards = None
            if isinstance(raw_boards, list):
                live_boards = [
                    {
                        "id": str(b.get("id") or ""),
                        "name": str(b.get("name") or "Scratch pad"),
                        "path": str(b.get("path") or ""),
                        "about": str(b.get("about") or ""),
                    }
                    for b in raw_boards
                    if isinstance(b, dict) and b.get("id")
                ]
            raw_threads = body.get("threads")
            live_threads = raw_threads if isinstance(raw_threads, list) else None
            with lock:
                last_hit[0] = time.monotonic()
                res = (
                    router.route(query, live_boards, live_threads)
                    if hasattr(router, "_shortlist")
                    else router.route(query)
                )
            payload = json.dumps(res).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)

    def watchdog() -> None:
        while True:
            time.sleep(30)
            if time.monotonic() - last_hit[0] > IDLE_S:
                srv.shutdown()
                return

    threading.Thread(target=watchdog, daemon=True).start()
    print(json.dumps({"ready": True, "port": port, "engine": router.name}), flush=True)
    srv.serve_forever()


def main() -> int:
    ap = argparse.ArgumentParser(description="Prototype Yink Home board router")
    ap.add_argument(
        "--registry",
        type=Path,
        default=Path("/Users/swadhinnanda/Projects/git/tldraw-sync/data/sessions.registry"),
    )
    ap.add_argument(
        "--boards-dir",
        type=Path,
        default=Path("/Users/swadhinnanda/tldraw-sync/boards"),
    )
    ap.add_argument(
        "--engine", choices=["jev", "potion", "lexical", "hybrid", "all"], default="hybrid"
    )
    ap.add_argument("--query", type=str, default=None)
    ap.add_argument("--bench", action="store_true")
    ap.add_argument("--serve", action="store_true")
    ap.add_argument("--port", type=int, default=7792)
    args = ap.parse_args()

    boards = load_catalog(args.registry, args.boards_dir) if args.registry.is_file() else []
    if args.bench:
        engines = (
            ["lexical", "potion", "jev", "hybrid"] if args.engine == "all" else [args.engine]
        )
        print(json.dumps(run_benchmark(boards, engines), indent=2))
        return 0

    cls_map = {
        "lexical": LexicalRouter,
        "potion": PotionRouter,
        "jev": JevRouter,
        "hybrid": HybridRouter,
    }
    eng = "hybrid" if args.engine == "all" else args.engine
    router = cls_map[eng](boards)
    if args.serve:
        serve(router, args.port)
        return 0
    if args.query:
        print(json.dumps(router.route(args.query), indent=2))
        return 0
    ap.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
