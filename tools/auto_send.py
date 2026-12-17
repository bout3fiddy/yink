#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy", "onnxruntime", "transformers", "huggingface_hub"]
# ///
# Hears a page's microphone for the send that happens by itself (src/client/auto_send.ts): as the
# voice rests, one question of the sound itself: has the speaker finished their turn? Smart Turn
# v3.2 (pipecat-ai/smart-turn-v3, 8 MB, 23 languages) hears it from the voice, not from words, so
# it is the same in any language. Nothing is transcribed here: the words that are sent are Yink's
# own transcriber's. The board starts it as a page with the flag on opens
# (src/server/http_auto_send.ts); a second one finds the port taken, and goes.
import base64, json, os, queue, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np

RATE = 16000
IDLE_S = 30 * 60  # no page has asked for this long: the model goes, until one does
PORT = int(os.environ.get("AUTO_SEND_PORT", "7791"))
LOG = os.environ.get("AUTO_SEND_LOG")
PAUSE_S = 0.2     # a rest long enough to ask whether the turn has ended
HEARD_S = 8       # the model hears at most the last eight seconds


def models():
    import onnxruntime as ort
    from huggingface_hub import hf_hub_download
    from transformers import WhisperFeatureExtractor

    path = hf_hub_download("pipecat-ai/smart-turn-v3", "smart-turn-v3.2-cpu.onnx")
    options = ort.SessionOptions()
    options.inter_op_num_threads, options.intra_op_num_threads = 1, 1
    session = ort.InferenceSession(path, sess_options=options)
    features = WhisperFeatureExtractor(chunk_length=HEARD_S)

    # How likely the speaker has finished, from the sound of their last seconds.
    def finished(sound):
        sound = sound[-HEARD_S * RATE:]
        sound = np.pad(sound, (HEARD_S * RATE - len(sound), 0))
        f = features(sound, sampling_rate=RATE, return_tensors="np", padding="max_length",
                     max_length=HEARD_S * RATE, truncation=True, do_normalize=True)
        out = session.run(None, {"input_features": f.input_features.astype(np.float32)})
        return float(out[0].reshape(-1)[0])

    finished(np.zeros(RATE, np.float32))
    return finished


class Listening:
    """One page's microphone, and what was said since its last message."""

    def __init__(self):
        self.sound = np.zeros(0, np.float32)  # since the last message, up to what the model hears
        self.floor, self.streak = 0.004, 0
        self.run, self.quiet = 0.0, 99.0      # seconds of speech, and of rest after it
        self.said = False                     # anything said since the last message
        self.done = None                      # how likely they have finished, asked at a rest

    # The message has gone. Speech begun since belongs to the next one, and is kept.
    def forget(self):
        self.said, self.done = self.run >= 0.12, None
        self.sound = self.sound[-RATE:] if self.said else self.sound[-RATE // 2:]
        if not self.said:
            self.quiet = 99.0

    def told(self):
        return {"quiet": round(self.quiet, 2), "speaking": self.run >= 0.12,
                "done": None if self.done is None else round(self.done, 3),
                "words": "…" if self.said else ""}


def step(page, chunk, finished):
    frame = RATE // 50
    for at in range(0, len(chunk) - frame + 1, frame):
        loud = float(np.sqrt(np.mean(chunk[at:at + frame] ** 2)))
        page.streak = page.streak + 1 if loud > max(0.006, page.floor * 3) else 0
        if page.streak >= 3:                  # a Pencil on the glass is a knock, not a voice
            page.run += 0.02
            page.quiet = 0.0
            page.done = None                  # speaking again: the last answer is old
        else:
            page.floor = 0.98 * page.floor + 0.02 * min(loud, 0.02)
            page.quiet += 0.02
    page.sound = np.concatenate([page.sound, chunk])[-(HEARD_S + 1) * RATE:]
    if page.run < 0.12 and not page.said:
        page.sound = page.sound[-RATE // 2:]  # nothing said yet: keep a little lead-in
        if page.quiet > 0.4:
            page.run = 0.0
        return
    page.said = page.said or page.run >= 0.12
    if page.quiet >= PAUSE_S and page.done is None:
        began = time.perf_counter()
        page.done = finished(page.sound)
        page.run = 0.0
        if LOG:
            with open(LOG, "a") as file:
                ms = round((time.perf_counter() - began) * 1000)
                file.write(json.dumps({"done": round(page.done, 3), "ms": ms}) + "\n")


def main():
    pages, jobs, ready, asked = {}, queue.Queue(maxsize=200), threading.Event(), [time.monotonic()]

    def work():  # the model lives and works in this one thread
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
