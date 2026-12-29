#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy", "onnxruntime", "transformers", "huggingface_hub"]
# ///
import base64, json, os, queue, socket, sys, tempfile, threading, time, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np

RATE = 16000
IDLE_S = 30 * 60
PORT = int(os.environ.get("AUTO_SEND_PORT", "7791"))
LOG = os.environ.get("AUTO_SEND_LOG")
PAUSE_S = 0.2
HEARD_S = 8
EAR = os.path.join(os.path.expanduser("~"), ".cache", "tldraw-sync", "ear.sock")
PIECE_MAX_S = 30


def ear_words(sound):
    if len(sound) < RATE // 4 or not os.path.exists(EAR):
        return ""
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "voice-queue-so-far.wav")
        with wave.open(path, "wb") as file:
            file.setnchannels(1)
            file.setsampwidth(2)
            file.setframerate(RATE)
            file.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
                conn.settimeout(20)
                conn.connect(EAR)
                conn.sendall((path + "\n").encode())
                with conn.makefile("r") as answers:
                    return answers.readline().strip()
        except OSError:
            return ""


class Ear:
    def __init__(self):
        self.jobs = queue.Queue()
        threading.Thread(target=self.work, daemon=True).start()

    def hear(self, page, round_, sound):
        page.pending += 1
        self.jobs.put((page, round_, sound))

    def work(self):
        while True:
            page, round_, sound = self.jobs.get()
            words = ""
            try:
                words = ear_words(sound)
            except Exception as error:
                print(f"auto send ear: {error!r}", file=sys.stderr, flush=True)
            with page.lock:
                page.pending -= 1
                if words and round_ == page.round:
                    page.words.append(words)


def models():
    import onnxruntime as ort
    from huggingface_hub import hf_hub_download
    from transformers import WhisperFeatureExtractor

    path = hf_hub_download("pipecat-ai/smart-turn-v3", "smart-turn-v3.2-cpu.onnx")
    options = ort.SessionOptions()
    options.inter_op_num_threads, options.intra_op_num_threads = 1, 1
    session = ort.InferenceSession(path, sess_options=options)
    features = WhisperFeatureExtractor(chunk_length=HEARD_S)

    def finished(sound):
        sound = sound[-HEARD_S * RATE:]
        sound = np.pad(sound, (HEARD_S * RATE - len(sound), 0))
        f = features(sound, sampling_rate=RATE, return_tensors="np", padding="max_length",
                     max_length=HEARD_S * RATE, truncation=True, do_normalize=True)
        out = session.run(None, {"input_features": f.input_features.astype(np.float32)})
        return float(out[0].reshape(-1)[0])

    finished(np.zeros(RATE, np.float32))
    return finished, Ear()


class Listening:
    """One page's microphone, and what was said since its last message."""

    def __init__(self):
        self.sound = np.zeros(0, np.float32)
        self.floor, self.streak = 0.004, 0
        self.run, self.quiet = 0.0, 99.0
        self.said = False
        self.done = None
        self.piece = np.zeros(0, np.float32)
        self.words, self.pending = [], 0
        self.round, self.lock = 0, threading.Lock()

    def forget(self):
        with self.lock:
            self.round += 1
            self.words = []
        self.piece = self.piece[-RATE:] if self.run >= 0.12 else np.zeros(0, np.float32)
        self.said, self.done = self.run >= 0.12, None
        self.sound = self.sound[-RATE:] if self.said else self.sound[-RATE // 2:]
        if not self.said:
            self.quiet = 99.0

    def told(self):
        with self.lock:
            heard = " ".join(self.words)
            going = self.pending > 0 or self.run >= 0.12
        if heard:
            words = (heard + (" …" if going else "")).strip()
        else:
            words = "…" if self.said else ""
        return {"quiet": round(self.quiet, 2), "speaking": self.run >= 0.12,
                "done": None if self.done is None else round(self.done, 3), "words": words}


def step(page, chunk, tools):
    finished, ear = tools
    frame = RATE // 50
    for at in range(0, len(chunk) - frame + 1, frame):
        loud = float(np.sqrt(np.mean(chunk[at:at + frame] ** 2)))
        page.streak = page.streak + 1 if loud > max(0.006, page.floor * 3) else 0
        if page.streak >= 3:
            page.run += 0.02
            page.quiet = 0.0
            page.done = None
        else:
            page.floor = 0.98 * page.floor + 0.02 * min(loud, 0.02)
            page.quiet += 0.02
    page.sound = np.concatenate([page.sound, chunk])[-(HEARD_S + 1) * RATE:]
    page.piece = np.concatenate([page.piece, chunk])
    if len(page.piece) > PIECE_MAX_S * RATE:
        ear.hear(page, page.round, page.piece)
        page.piece = np.zeros(0, np.float32)
    if page.run < 0.12 and not page.said:
        page.sound = page.sound[-RATE // 2:]
        page.piece = page.piece[-RATE // 2:]
        if page.quiet > 0.4:
            page.run = 0.0
        return
    page.said = page.said or page.run >= 0.12
    if page.quiet >= PAUSE_S and page.done is None:
        began = time.perf_counter()
        page.done = finished(page.sound)
        page.run = 0.0
        ear.hear(page, page.round, page.piece)
        page.piece = np.zeros(0, np.float32)
        if LOG:
            with open(LOG, "a") as file:
                ms = round((time.perf_counter() - began) * 1000)
                file.write(json.dumps({"done": round(page.done, 3), "ms": ms}) + "\n")


def main():
    pages, jobs, ready, asked = {}, queue.Queue(maxsize=200), threading.Event(), [time.monotonic()]

    def work():
        tools = models()
        ready.set()
        print("auto send: ready", file=sys.stderr, flush=True)
        while True:
            key, chunk = jobs.get()
            page, chunks = pages.get(key), [chunk]
            if page is None:
                continue
            while chunk is not None and not jobs.empty() and jobs.queue[0][0] == key and jobs.queue[0][1] is not None:
                chunks.append(jobs.get()[1])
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
                jobs.put((key, None))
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
        return
    threading.Thread(target=work, daemon=True).start()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    while time.monotonic() - asked[0] < IDLE_S:
        time.sleep(30)


if __name__ == "__main__":
    main()
