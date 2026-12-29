#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "mlx-audio==0.6.12; sys_platform == 'darwin' and platform_machine == 'arm64'",
#   "faster-whisper; sys_platform != 'darwin' or platform_machine != 'arm64'",
#   "av<19; sys_platform != 'darwin' or platform_machine != 'arm64'",
#   "onnxruntime",
#   "tokenizers",
# ]
# ///
import ctypes, fcntl, io, json, os, platform, queue, re, socket, subprocess, sys, sysconfig, tempfile, threading
import time
import tomllib, urllib.request, uuid, wave
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_cleanup import (
    BoardVocabCache,
    CleanupTagger,
    ensure_cleanup_model,
    is_prompt_echo,
    model_ready,
    session_from_path,
    yink_env,
)

HOME = yink_env("EAR_HOME") or os.path.expanduser("~/.cache/tldraw-sync")
SOCKET = os.path.join(HOME, "ear.sock")
IDLE_S = 30 * 60
CACHE_BYTES = 1 << 30
REST_S = 10
QUICK = "mlx-community/whisper-base-mlx"
GOOD = "mlx-community/whisper-large-v3-turbo"
QWEN = "mlx-community/Qwen3-ASR-0.6B-8bit"
TINY = os.path.join(HOME, "tinyasr")
TINY_LIBRARY = "libtinyasr.dylib" if sys.platform == "darwin" else "libtinyasr.so"
TINY_FILES = (TINY_LIBRARY, "en.tzf", "vad.onnx")
TINY_THREADS = 4
TINY_BEAM = 4
FASTER_GPU = {QUICK: "base", GOOD: "large-v3-turbo"}
FASTER_CPU = {QUICK: "base.en", GOOD: "small.en"}
APPLE = sys.platform == "darwin" and platform.machine() == "arm64"
CONFIG = os.path.join(
    os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "tldraw-sync", "voice.toml"
)
SERVICES = {
    "openai": ("https://api.openai.com/v1/audio/transcriptions", "gpt-4o-mini-transcribe"),
    "groq": ("https://api.groq.com/openai/v1/audio/transcriptions", "whisper-large-v3-turbo"),
}


def chosen():
    base = {"hear": "here", "cleanup": True, "vocab": [], "sounds_like": {}}
    if yink_env("VOICE_CLEANUP") == "0":
        base["cleanup"] = False
    try:
        with open(CONFIG, "rb") as file:
            told = tomllib.load(file)
    except FileNotFoundError:
        return base
    except (OSError, tomllib.TOMLDecodeError) as error:
        print(f"voice.toml: {error}; hearing here", file=sys.stderr, flush=True)
        return base
    if isinstance(told.get("cleanup"), bool) and yink_env("VOICE_CLEANUP") != "0":
        base["cleanup"] = told["cleanup"]
    if isinstance(told.get("vocab"), list):
        base["vocab"] = [term for term in told["vocab"] if isinstance(term, str)]
    if isinstance(told.get("sounds_like"), dict):
        base["sounds_like"] = {
            k: v for k, v in told["sounds_like"].items()
            if isinstance(k, str) and isinstance(v, str)
        }
    hear, key = told.get("hear", "here"), told.get("key")
    if hear == "here":
        return {**base, "model": "tiny"} if told.get("model") == "tiny" else base
    if hear not in SERVICES or not isinstance(key, str) or not key:
        print(f"voice.toml: hear {hear!r} is one of here, {', '.join(SERVICES)}, and a service"
              " needs its key; hearing here", file=sys.stderr, flush=True)
        return base
    url, model = SERVICES[hear]
    return {
        **base,
        "hear": hear,
        "key": key,
        "url": told.get("url", url),
        "model": told.get("model", model),
    }


def config_stamp():
    try:
        return os.stat(CONFIG).st_mtime_ns
    except OSError:
        return None


def packages_stamp():
    try:
        return os.stat(sysconfig.get_paths()["purelib"]).st_ino
    except OSError:
        return None


def models_mlx():
    import mlx.core as mx
    import numpy as np
    from mlx_audio.stt.utils import load_audio, load_model

    model = load_model(QWEN)
    mx.set_cache_limit(CACHE_BYTES)

    def heard(sound, name, prompt=""):
        if isinstance(sound, str):
            sound = load_audio(sound, sr=16000)
        sound = np.asarray(sound, dtype=np.float32)
        if not spoken(sound):
            return ""
        said = model.generate(sound, language="English", system_prompt=prompt or None)
        text = " ".join(said.text.split())
        return "" if is_prompt_echo(text, prompt) else text

    return 16000, lambda path: load_audio(path, sr=16000), heard, mx.clear_cache


def tiny_library():
    library = ctypes.CDLL(os.path.join(TINY, TINY_LIBRARY))
    handle, text, size = ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t
    signatures = {
        "load_file": (handle, [text, text, text, size]),
        "set_threads": (None, [handle, ctypes.c_uint32]),
        "file_new": (handle, [handle, text, ctypes.c_uint32, text, size]),
        "file_push": (None, [handle, handle, size]),
        "file_finish": (None, [handle]),
        "file_next": (text, [handle]),
        "file_free": (None, [handle]),
    }
    for name, (gives, takes) in signatures.items():
        function = getattr(library, f"tinyasr_{name}")
        function.restype, function.argtypes = gives, takes
    return library


def models_tiny():
    missing = [name for name in TINY_FILES if not os.path.isfile(os.path.join(TINY, name))]
    if missing:
        raise FileNotFoundError(f"{TINY} lacks {', '.join(missing)}")
    if APPLE:
        from mlx_audio.stt.utils import load_audio as read

        load_audio = lambda path: read(path, sr=16000)
    else:
        from faster_whisper.audio import decode_audio

        load_audio = lambda path: decode_audio(path, sampling_rate=16000)
    library = tiny_library()
    error = ctypes.create_string_buffer(512)
    model, vad = (os.path.join(TINY, name).encode() for name in ("en.tzf", "vad.onnx"))
    loaded = library.tinyasr_load_file(model, vad, error, len(error))
    if not loaded:
        raise RuntimeError(error.value.decode("utf-8", "replace"))
    library.tinyasr_set_threads(loaded, TINY_THREADS)

    def pieces(recording):
        while (piece := library.tinyasr_file_next(recording)) is not None:
            yield from (part["text"] for part in json.loads(piece))

    def heard(sound, name, prompt=""):
        if isinstance(sound, str):
            sound = load_audio(sound)
        sound = np.ascontiguousarray(sound, dtype=np.float32)
        if not spoken(sound):
            return ""
        recording = library.tinyasr_file_new(loaded, b"en", TINY_BEAM, error, len(error))
        if not recording:
            raise RuntimeError(error.value.decode("utf-8", "replace"))
        try:
            library.tinyasr_file_push(recording, sound.ctypes.data, len(sound))
            said = list(pieces(recording))
            library.tinyasr_file_finish(recording)
            said.extend(pieces(recording))
        finally:
            library.tinyasr_file_free(recording)
        return " ".join(" ".join(said).split())

    return 16000, load_audio, heard, lambda: None


def spoken(sound, rate=16000):
    import numpy as np

    step = rate // 10
    for at in range(0, max(1, len(sound) - step + 1), step):
        if float(np.sqrt(np.mean(sound[at:at + step] ** 2))) > 0.01:
            return True
    return False


def models_faster():
    import ctranslate2
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio

    gpu = ctranslate2.get_cuda_device_count() > 0
    device, kind = ("cuda", "float16") if gpu else ("cpu", "int8")
    named = FASTER_GPU if gpu else FASTER_CPU
    models = {name: WhisperModel(named[name], device=device, compute_type=kind) for name in named}

    def heard(sound, name, prompt=""):
        kwargs = {
            "language": "en",
            "condition_on_previous_text": False,
            "word_timestamps": True,
            "hallucination_silence_threshold": 1.0,
        }
        if prompt:
            kwargs["initial_prompt"] = prompt
        said, _ = models[name].transcribe(sound, **kwargs)
        text = " ".join(" ".join(part.text for part in said).split())
        return "" if is_prompt_echo(text, prompt) else text

    return 16000, lambda path: decode_audio(path, sampling_rate=16000), heard, lambda: None


def models_service(service):
    if APPLE:
        from mlx_audio.stt.utils import load_audio as read

        SAMPLE_RATE = 16000
        load_audio = lambda path: read(path, sr=SAMPLE_RATE)
    else:
        from faster_whisper.audio import decode_audio

        SAMPLE_RATE = 16000
        load_audio = lambda path: decode_audio(path, sampling_rate=SAMPLE_RATE)
    import numpy as np

    def wav(sound):
        out = io.BytesIO()
        with wave.open(out, "wb") as made:
            made.setnchannels(1)
            made.setsampwidth(2)
            made.setframerate(SAMPLE_RATE)
            made.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
        return out.getvalue()

    def heard(sound, name, prompt=""):
        if isinstance(sound, str):
            with open(sound, "rb") as file:
                data, called = file.read(), os.path.basename(sound)
        else:
            data, called = wav(sound), "stretch.wav"
        mark = uuid.uuid4().hex
        fields = {"model": service["model"], "language": "en", "response_format": "text"}
        if prompt:
            fields["prompt"] = prompt
        body = b"".join(
            f'--{mark}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{value}\r\n'.encode()
            for field, value in fields.items()
        )
        body += (f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="{called}"\r\n'
                 "Content-Type: application/octet-stream\r\n\r\n").encode() + data
        body += f"\r\n--{mark}--\r\n".encode()
        asked = urllib.request.Request(service["url"], data=body, method="POST", headers={
            "Authorization": f"Bearer {service['key']}",
            "Content-Type": f"multipart/form-data; boundary={mark}",
        })
        with urllib.request.urlopen(asked, timeout=30) as answer:
            text = " ".join(answer.read().decode("utf-8").split())
            return "" if is_prompt_echo(text, prompt) else text

    return SAMPLE_RATE, load_audio, heard, lambda: None


def models():
    service = chosen()
    print(f"ear: hearing {service['hear']}", file=sys.stderr, flush=True)
    if service["hear"] != "here":
        return models_service(service)
    if service.get("model") == "tiny":
        try:
            tiny = models_tiny()
            print("ear: hearing with TinyASR", file=sys.stderr, flush=True)
            return tiny
        except Exception as error:
            print(f"ear: TinyASR unavailable: {error}", file=sys.stderr, flush=True)
    return models_mlx() if APPLE else models_faster()


def fetch():
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    import fnmatch
    from huggingface_hub import HfApi, snapshot_download
    from huggingface_hub.constants import HF_HUB_CACHE

    if chosen()["cleanup"]:
        ensure_cleanup_model(HOME, quiet=True)
    if chosen()["hear"] != "here":
        print("done", flush=True)
        return
    if APPLE:
        wanted = [(QWEN, None)]
    else:
        import ctranslate2
        from faster_whisper.utils import _MODELS

        named = FASTER_GPU if ctranslate2.get_cuda_device_count() > 0 else FASTER_CPU
        patterns = ["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json",
                    "vocabulary.*"]
        wanted = [(_MODELS[named[name]], patterns) for name in (QUICK, GOOD)]
    total = 0
    try:
        for repo, patterns in wanted:
            files = HfApi().model_info(repo, files_metadata=True).siblings
            total += sum(file.size or 0 for file in files if patterns is None
                         or any(fnmatch.fnmatch(file.rfilename, pattern) for pattern in patterns))
    except Exception as error:
        print(f"sizes unknown: {error}", file=sys.stderr, flush=True)
    blobs = [os.path.join(HF_HUB_CACHE, "models--" + repo.replace("/", "--"), "blobs")
             for repo, _ in wanted]

    def got():
        count = 0
        for folder in blobs:
            for place, _, names in os.walk(folder):
                for name in names:
                    try:
                        count += os.path.getsize(os.path.join(place, name))
                    except OSError:
                        pass
        return min(count, total) if total else count

    done = threading.Event()

    def report():
        while not done.wait(0.5):
            print(f"got {got()} {total}", flush=True)

    threading.Thread(target=report, daemon=True).start()
    for repo, patterns in wanted:
        snapshot_download(repo, allow_patterns=patterns)
    done.set()
    print(f"got {total or got()} {total}", flush=True)
    print("done", flush=True)


class Audience:
    def __init__(self):
        self.lock = threading.Lock()
        self.listeners = 0
        self.quiet_since = time.monotonic()

    def join(self):
        with self.lock:
            self.listeners += 1

    def leave(self):
        with self.lock:
            self.listeners -= 1
            if self.listeners == 0:
                self.quiet_since = time.monotonic()

    def phase(self):
        with self.lock:
            if self.listeners:
                return "serving"
            return "expired" if time.monotonic() - self.quiet_since > IDLE_S else "waiting"


@dataclass(slots=True)
class Guess:
    start: int
    end: int
    words: str


@dataclass(slots=True)
class Partial:
    at: float
    start: int = 0
    words: list[str] = field(default_factory=list)
    guess: Guess | None = None


@dataclass(slots=True)
class Completed:
    at: float


def voice_progress(records, draft, whole, now):
    for old in [d for d, kept in records.items() if now - kept.at > 900]:
        del records[old]
    prior = records.get(draft)
    if isinstance(prior, Completed) or (prior is None and whole):
        return prior
    if prior is None:
        prior = records[draft] = Partial(now)
    prior.at = now
    return prior


def files_split(data):
    starts = [found.start() for found in re.finditer(rb"\x1a\x45\xdf\xa3(?=.{0,64}webm)", data, re.S)]
    starts = [0, *(at for at in starts if at > 0)]
    return [data[at:end] for at, end in zip(starts, [*starts[1:], len(data)])]


def sound_read(path, load_audio):
    with open(path, "rb") as file:
        files = files_split(file.read())
    if len(files) == 1:
        return load_audio(path)
    sounds = []
    with tempfile.TemporaryDirectory() as folder:
        for n, data in enumerate(files):
            part = os.path.join(folder, f"{n}.webm")
            with open(part, "wb") as file:
                file.write(data)
            sounds.append(np.asarray(load_audio(part)))
    return np.concatenate(sounds)


class Recordings:
    frames_per_second = 50
    pause = 35
    stretch_s = 15
    rest = 20
    guess_s = 29

    def __init__(self, heard, load_audio, rate, waiting, guesses=True):
        self.heard, self.load_audio, self.rate = heard, load_audio, rate
        self.waiting = waiting
        self.guesses = guesses
        self.frame = rate // self.frames_per_second
        self.kept: dict[str, Partial | Completed] = {}

    def loudness(self, sound):
        count = len(sound) // self.frame
        frames = np.asarray(sound[: count * self.frame]).reshape(count, self.frame)
        return np.sqrt((frames**2).mean(axis=1))

    @staticmethod
    def quiet(loud):
        if len(loud) == 0:
            return np.ones(0, dtype=bool)
        floor, voice = (float(level) for level in np.percentile(loud, (10, 90)))
        loudest = float(loud.max())
        if loudest < 0.004 and loudest < floor * 4:
            return np.ones(len(loud), dtype=bool)
        return loud < min(max(floor * 3, 0.004), voice * 0.2)

    def pauses(self, quiet, start):
        cuts, run = [], 0
        for at in range(start // self.frame, len(quiet)):
            run = run + 1 if quiet[at] else 0
            if run == self.pause:
                cuts.append((at - self.pause // 2) * self.frame)
        return cuts

    @staticmethod
    def hint(prompt, prior_words):
        if not prior_words:
            return prompt
        tail = " ".join(prior_words)[-160:].strip()
        return f"{prompt} {tail}".strip() if prompt else tail

    def hear(self, path, draft, whole, prompt=""):
        now = time.monotonic()
        kept = voice_progress(self.kept, draft, whole, now)
        if isinstance(kept, Completed):
            return self.heard(path, GOOD, prompt) if whole else ""
        if kept is None:
            return self.heard(path, GOOD, prompt)
        sound = sound_read(path, self.load_audio)
        loud = self.loudness(sound)
        quiet = self.quiet(loud)
        for cut in self.pauses(quiet, kept.start):
            if cut - kept.start >= self.stretch_s * self.rate:
                hint = self.hint(prompt, kept.words)
                kept.words.append(self.heard(sound[kept.start : cut], GOOD, hint))
                kept.start = cut
        spoken = np.flatnonzero(~quiet)
        end = (int(spoken[-1]) + 1) * self.frame if len(spoken) else 0
        if not whole:
            self.guess(kept, sound, end, prompt)
            return ""
        if end > kept.start:
            kept.words.append(self.last_words(kept, sound, end, prompt))
        self.kept[draft] = Completed(now)
        return " ".join(words for words in kept.words if words)

    def last_words(self, kept, sound, end, prompt):
        guess = kept.guess
        if guess is not None and guess.start == kept.start and guess.end >= end:
            return guess.words
        return self.heard(sound[kept.start :], GOOD, self.hint(prompt, kept.words))

    def guess(self, kept, sound, end, prompt):
        rested = len(sound) - end >= self.rest * self.frame
        fits = end > kept.start and len(sound) - kept.start <= self.guess_s * self.rate
        known = kept.guess is not None and kept.guess.start == kept.start and kept.guess.end >= end
        if not self.guesses or not rested or not fits or known or self.waiting():
            return
        words = self.heard(sound[kept.start :], GOOD, self.hint(prompt, kept.words))
        kept.guess = Guess(kept.start, len(sound), words)


def ear():
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    lock = open(os.path.join(HOME, "ear.lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return
    if os.path.exists(SOCKET):
        os.unlink(SOCKET)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCKET)
    os.chmod(SOCKET, 0o600)
    server.listen(16)

    stamp, packages = config_stamp(), packages_stamp()
    settings = chosen()
    SAMPLE_RATE, load_audio, heard, rest = models()
    vocab_cache = BoardVocabCache()
    cleanup_box: dict[str, CleanupTagger | None] = {"tagger": None}

    def load_cleanup():
        folder = ensure_cleanup_model(HOME)
        if folder is None:
            return
        try:
            cleanup_box["tagger"] = CleanupTagger(folder)
            print("ear: cleanup tagger ready", file=sys.stderr, flush=True)
        except Exception as error:
            print(f"ear: cleanup tagger disabled: {error}", file=sys.stderr, flush=True)

    if settings["cleanup"]:
        cached = Path(yink_env("CLEANUP_DIR") or Path(HOME) / "cleanup-v3")
        if model_ready(cached):
            load_cleanup()
        else:
            threading.Thread(target=load_cleanup, daemon=True).start()

    jobs = queue.PriorityQueue()
    order = iter(range(1 << 62))
    audience = Audience()

    def finish_text(raw, vocab, whole):
        if not raw:
            return ""
        text = vocab.apply_sounds_like(raw)
        tagger = cleanup_box["tagger"] if (whole and settings["cleanup"]) else None
        if tagger is None:
            return text
        try:
            return tagger.clean(text, protected_terms=vocab.terms)
        except Exception as error:
            print(f"ear: cleanup failed, keeping raw: {error}", file=sys.stderr, flush=True)
            return text

    def hear(path):
        vocab = vocab_cache.get(
            settings["vocab"], settings["sounds_like"], session_from_path(path)
        )
        prompt = vocab.whisper_prompt()
        voice = re.match(r"voice-([0-9a-f-]{36})(-so-far)?\.", os.path.basename(path))
        if voice:
            whole = voice.group(2) is None
            raw = recordings.hear(path, voice.group(1), whole, prompt)
            return finish_text(raw, vocab, whole)
        partial = "-so-far" in os.path.basename(path)
        raw = heard(path, QUICK if partial else GOOD, prompt)
        return finish_text(raw, vocab, not partial)

    here = settings["hear"] == "here"
    recordings = Recordings(heard, load_audio, SAMPLE_RATE, lambda: not jobs.empty(), here)

    def serve(conn):
        audience.join()
        try:
            with conn, conn.makefile("r") as lines:
                for line in lines:
                    path, reply = line.strip(), queue.Queue()
                    early = re.match(r"voice-.*-so-far\.", os.path.basename(path)) is not None
                    jobs.put((int(early), next(order), path, reply))
                    conn.sendall((reply.get() + "\n").encode())
        except OSError:
            pass
        finally:
            audience.leave()

    def leave_when_idle():
        while True:
            time.sleep(60)
            if audience.phase() == "expired":
                os.unlink(SOCKET)
                os._exit(0)

    def accept():
        while True:
            conn, _ = server.accept()
            threading.Thread(target=serve, args=(conn,), daemon=True).start()

    threading.Thread(target=leave_when_idle, daemon=True).start()
    threading.Thread(target=accept, daemon=True).start()
    phase = "resting"
    while True:
        try:
            _, _, path, reply = jobs.get(timeout=None if phase == "resting" else REST_S)
        except queue.Empty:
            rest()
            phase = "resting"
            continue
        phase = "active"
        if packages_stamp() != packages:
            print("ear: its packages changed; going", file=sys.stderr, flush=True)
            os.unlink(SOCKET)
            os._exit(0)
        try:
            reply.put(hear(path) if path else "")
        except Exception as error:
            reply.put("")
            print(f"hear failed: {error}", file=sys.stderr, flush=True)
        if config_stamp() != stamp:
            os.unlink(SOCKET)
            os._exit(0)


def reach():
    def connect():
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.connect(SOCKET)
        return conn

    try:
        return connect()
    except OSError:
        pass
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    log = open(os.path.join(HOME, "ear.log"), "a")
    subprocess.Popen(
        [sys.executable, "-u", os.path.abspath(__file__), "--ear"],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=log, start_new_session=True,
    )
    deadline = time.time() + 30
    while time.time() < deadline:
        try:
            return connect()
        except OSError:
            time.sleep(0.05)
    return None


class Listener:
    def __init__(self):
        self.channel = None

    def ask(self, path):
        for _ in range(2):
            if self.channel is None:
                conn = reach()
                if conn is None:
                    return ""
                self.channel = (conn, conn.makefile("r"))
            conn, answers = self.channel
            try:
                conn.sendall((path + "\n").encode())
                words = answers.readline()
                if words.endswith("\n"):
                    return words.strip()
            except OSError:
                pass
            self.channel = None
            with suppress(OSError):
                answers.close()
            with suppress(OSError):
                conn.close()
        return ""


if __name__ == "__main__":
    if sys.argv[1:] == ["--ear"]:
        ear()
    elif sys.argv[1:] == ["--fetch"]:
        fetch()
    elif sys.argv[1:]:
        print(Listener().ask(os.path.abspath(sys.argv[1])), flush=True)
    else:
        listener = Listener()
        listener.ask("")
        for line in sys.stdin:
            print(listener.ask(line.strip()) if line.strip() else "", flush=True)
