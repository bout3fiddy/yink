#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["jev-style[mlx]==0.6.3", "mlx-whisper==0.4.3", "numpy"]
# ///
# Hears a page's microphone for the send that happens by itself (src/client/auto_send.ts): the
# words as they are said, and, as the voice rests, one question of them: does this ask for
# something? Small models on this computer; none writes an answer, and the words that are sent
# are Yink's own transcriber's, not these. The board starts it as a page with the flag on opens
# (src/server/http_auto_send.ts); a second one finds the port taken, and goes.
import base64, json, os, queue, re, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np

RATE = 16000
IDLE_S = 30 * 60  # no page has asked for this long: the models go, until one does
PORT = int(os.environ.get("AUTO_SEND_PORT", "7791"))
LOG = os.environ.get("AUTO_SEND_LOG")
TAG = re.compile(r"\b(right|okay|ok|yeah|you know)\?$", re.I)  # asks for a nod, not an answer
PAUSE_S = 0.5    # a rest that ends a stretch of speech
ASKED_MIN = 0.53 # above it, what was just said asks for something: right 43 times in 50


def models():
    import mlx.core as mx, mlx_whisper
    from jev_style import JevStyle, choice, noul
    from mlx_whisper.load_models import load_model
    from mlx_whisper.transcribe import ModelHolder

    mx.set_cache_limit(128 << 20)  # it waits most of the time: what it does not use goes back
    name = "mlx-community/whisper-base-mlx"
    ModelHolder.model, ModelHolder.model_path = load_model(name, dtype=mx.float16), name
    js = JevStyle.from_pretrained("chaoliangUNSW/Jev-Style-0.8B-Decision-v3-MLX", precision="8bit")
    asked = {
        "is": noul("This is an instruction, a request or a question."),
        "doing": choice("What is the speaker doing?", {
            "asking": "giving an instruction, making a request, choosing, or asking a question",
            "thinking": "thinking aloud, giving an opinion, background or a half-finished thought"}),
        "next": choice("After this, will the speaker say more?", {
            "done": "no: what they wanted is said, or they signed off, as with thanks or that's it",
            "more": "yes: they are listing, part way through, or have more to add"}),
    }

    def hear(sound):
        said = mlx_whisper.transcribe(sound, path_or_hf_repo=name, language="en",
                                      condition_on_previous_text=False, temperature=0.0)
        # A stretch the ear itself doubts was speech is no words at all.
        parts = [p for p in said["segments"] if p["no_speech_prob"] < 0.5 and p["avg_logprob"] > -1.0]
        return " ".join(" ".join(p["text"] for p in parts).split())

    # How far what was just said asks for something, and how likely more is to follow it.
    def weigh(words):
        said = re.sub(r"[.,!…]+$", "", words).lower()
        a = js.decide(said, asked)["answers"]
        asking = (a["is"]["noul"] + a["doing"]["probabilities"]["asking"]) / 2
        return asking, a["next"]["probabilities"]["more"]

    hear(np.zeros(RATE, np.float32)); weigh("warm")
    return hear, weigh


class Listening:
    """One page's microphone, and what was said since its last message."""

    def __init__(self):
        self.sound = np.zeros(0, np.float32)  # the stretch being said
        self.floor, self.streak = 0.004, 0
        self.run, self.quiet = 0.0, 99.0      # seconds of speech, and of rest after it
        self.heard_at, self.words = 0, ""     # of the stretch being said
        self.text, self.asked, self.more = [], False, 0.5

    # The message has gone. A stretch begun since belongs to the next one, and is kept.
    def forget(self):
        self.text, self.asked, self.more = [], False, 0.5
        if self.run < 0.12:
            self.words, self.quiet = "", 99.0

    def told(self):
        return {"quiet": round(self.quiet, 2), "speaking": self.run >= 0.12, "asked": self.asked,
                "more": round(self.more, 2), "words": " ".join([*self.text, self.words]).strip()}


def step(page, chunk, tools):
    hear, weigh = tools
    frame = RATE // 50
    for at in range(0, len(chunk) - frame + 1, frame):
        loud = float(np.sqrt(np.mean(chunk[at:at + frame] ** 2)))
        page.streak = page.streak + 1 if loud > max(0.006, page.floor * 3) else 0
        if page.streak >= 3:                  # a Pencil on the glass is a knock, not a voice
            page.run += 0.02
            page.quiet = 0.0
        else:
            page.floor = 0.98 * page.floor + 0.02 * min(loud, 0.02)
            page.quiet += 0.02
    page.sound = np.concatenate([page.sound, chunk])
    if page.run < 0.12:
        page.sound = page.sound[-RATE // 2:]  # nothing said yet: keep a little lead-in
        if page.quiet > 0.4:
            page.run = 0.0
        return
    if page.quiet >= PAUSE_S:
        words = hear(page.sound) or page.words
        if words:
            began = time.perf_counter()
            page.text.append(words)
            asked, page.more = weigh(words)
            question = words.endswith("?") and not TAG.search(words)
            page.asked = asked >= ASKED_MIN or question
            if LOG:
                with open(LOG, "a") as file:
                    ms = round((time.perf_counter() - began) * 1000)
                    file.write(json.dumps({"text": words, "asked": round(asked, 2), "more": round(page.more, 2), "ms": ms}) + "\n")
        page.sound, page.run, page.words, page.heard_at = np.zeros(0, np.float32), 0.0, "", 0
    elif len(page.sound) - page.heard_at >= 0.35 * RATE:
        page.words, page.heard_at = hear(page.sound), len(page.sound)


def main():
    pages, jobs, ready, asked = {}, queue.Queue(maxsize=200), threading.Event(), [time.monotonic()]

    def work():  # MLX keeps its GPU stream per thread: the models live and work in this one
        tools = models()
        ready.set()
        print("auto send: ready", file=sys.stderr, flush=True)
        while True:
            key, chunk = jobs.get()
            page, chunks = pages.get(key), [chunk]
            if page is None:  # a page let go for newer ones
                continue
            while chunk is not None and not jobs.empty() and jobs.queue[0][0] == key and jobs.queue[0][1] is not None:
                chunks.append(jobs.get()[1])  # behind: take what waits together
            try:
                page.forget() if chunk is None else step(page, np.concatenate(chunks), tools)
            except Exception as error:
                print(f"auto send: {error!r}", file=sys.stderr, flush=True)

    class Answer(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(min(int(self.headers["content-length"]), 1 << 20)))
            key = str(body["page"])
            asked[0] = time.monotonic()
            if key not in pages:
                pages[key] = Listening()
                for old in list(pages)[:-8]:
                    del pages[old]
            sound = np.frombuffer(base64.b64decode(body["sound"]), "<i2").astype(np.float32) / 32768
            if ready.is_set() and body.get("taken"):
                jobs.put((key, None))         # its message has gone
            if ready.is_set() and len(sound):
                jobs.put((key, sound))
            told = json.dumps({"ready": ready.is_set(), **pages[key].told()}).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(told)))
            self.end_headers()
            self.wfile.write(told)

    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Answer)
    except OSError:
        return                            # one is here already
    threading.Thread(target=work, daemon=True).start()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    while time.monotonic() - asked[0] < IDLE_S:
        time.sleep(30)


if __name__ == "__main__":
    main()
