#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "mlx-audio==0.6.12; sys_platform == 'darwin' and platform_machine == 'arm64'",
#   "faster-whisper; sys_platform != 'darwin' or platform_machine != 'arm64'",
#   "av<19; sys_platform != 'darwin' or platform_machine != 'arm64'",  # 19 broke faster-whisper 1.2.1
#   "onnxruntime",
#   "tokenizers",
# ]
# ///
# The ear: one resident transcriber for every agent on this computer: on Apple silicon with
# Qwen3-ASR 0.6B through mlx-audio, on its GPU; elsewhere, as on Linux, with faster-whisper, on
# an NVIDIA GPU or, with smaller English models, the CPU. Or, as ~/.config/tldraw-sync/voice.toml chooses, by a service
# with the person's own key: OpenAI or Groq, or another that answers as OpenAI does (url, model).
# An ear whose voice.toml changes goes after its next recording; the one after starts anew.
# Each listener runs this file (whiteboard-listen --transcriber-stays). The first to run starts
# the ear, which loads the speech models once; each one after only passes it recordings, over a
# socket only this user can open. An agent started on another board hears at once, with no
# model of its own to load. The ear goes after half an hour with no listener.
#
# A growing phrase (phrase-<n>-so-far.*) is heard by the small model, so words show at once;
# a whole phrase or a voice message by the better one, so the words that are kept are right.
# A voice message heard as it is recorded (voice-<draft>-so-far.*, then voice-<draft>.* once
# sent) is heard a stretch at a time, cut at the speaker's pauses, and each stretch once: when
# it is sent, only what came after the last pause is new. When the speaker rests, that is heard
# too, so nothing is new if they then send.
import fcntl, io, os, platform, queue, re, socket, subprocess, sys, sysconfig, tempfile, threading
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
CACHE_BYTES = 1 << 30  # what MLX may keep of the GPU buffers it frees
REST_S = 10  # a quiet spell, after which it keeps none
QUICK = "mlx-community/whisper-base-mlx"
GOOD = "mlx-community/whisper-large-v3-turbo"
# On Apple silicon one model hears both: Qwen3-ASR 0.6B. Over 141 clips (2026-12-17) it got 3.5 %
# of English words wrong where whisper-large-v3-turbo got 4.1 % and whisper-base 8.6 %, heard a
# 10 s message in 0.36 s where turbo took 0.53 s, in the same memory, and never repeated itself
# without end, as both Whisper models did.
QWEN = "mlx-community/Qwen3-ASR-0.6B-8bit"
FASTER_GPU = {QUICK: "base", GOOD: "large-v3-turbo"}
FASTER_CPU = {QUICK: "base.en", GOOD: "small.en"}
APPLE = sys.platform == "darwin" and platform.machine() == "arm64"
CONFIG = os.path.join(
    os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "tldraw-sync", "voice.toml"
)
SERVICES = {  # where each service hears, and with which model
    "openai": ("https://api.openai.com/v1/audio/transcriptions", "gpt-4o-mini-transcribe"),
    "groq": ("https://api.groq.com/openai/v1/audio/transcriptions", "whisper-large-v3-turbo"),
}


# Where recordings are heard: here, unless voice.toml names a service and the key for it.
# Also reads optional vocabulary hints, sounds-like replacements, and cleanup switch.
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
        return base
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


# The packages this ear runs from. uv can build its environment anew under a running ear, when
# the script's needs change or its cache is cleared, and what the ear had not yet read is gone:
# on 2026-12-08 the quick model's mel filters went so, and every phrase heard as it was said
# came back empty. An ear whose packages change goes before its next recording, and the
# listener that sent it starts one that reads them anew. Only the folder itself is compared:
# what lands in it as the ear runs, such as compiled bytecode, is no change.
def packages_stamp():
    try:
        return os.stat(sysconfig.get_paths()["purelib"]).st_ino
    except OSError:
        return None


# The two models, and what hears with them: (sample rate, load_audio(path), heard(sound, name),
# rest()). Both are used from the one thread that loaded them: MLX keeps its GPU stream per thread.
# rest() gives back what the models held only while hearing; it is called after a quiet spell.
def models_mlx():
    import mlx.core as mx
    import numpy as np
    from mlx_audio.stt.utils import load_audio, load_model

    model = load_model(QWEN)
    # MLX keeps the GPU buffers it frees, to reuse them, up to a limit as large as the
    # computer's memory. Each recording is a new length, so each needs buffers of new sizes,
    # and the kept ones only grew: 4.4 GB beside 1.8 GB of models after 8 hours (2026-12-11).
    # Keep at most CACHE_BYTES, and none after REST_S with nothing to hear.
    mx.set_cache_limit(CACHE_BYTES)

    # The board's own words, as the prompt gives them, are its context: names it would not know.
    # Quiet alone is no words: given silence the model makes some up ("I'm.").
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


# Whether any of a stretch is loud enough to be a voice: a tenth of a second at a time.
def spoken(sound, rate=16000):
    import numpy as np

    step = rate // 10
    for at in range(0, max(1, len(sound) - step + 1), step):
        if float(np.sqrt(np.mean(sound[at:at + step] ** 2))) > 0.01:
            return True
    return False


# The same models for faster-whisper, which reads the recording itself (no ffmpeg needed).
def models_faster():
    import ctranslate2
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio

    # On a CPU the large model hears 12 s of speech in 5 s even on fast cores, so the CPU gets
    # the small English ones: 2 s, and 0.8 s for the words shown while the person speaks.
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


# A service hears what it is sent: a recording as it came, a stretch of one as a WAV. Here only
# the sound is read, to cut it at the speaker's pauses; no model is loaded.
def models_service(service):
    if APPLE:
        from mlx_audio.stt.utils import load_audio as read

        SAMPLE_RATE = 16000
        load_audio = lambda path: read(path, sr=SAMPLE_RATE)  # noqa: E731
    else:
        from faster_whisper.audio import decode_audio

        SAMPLE_RATE = 16000
        load_audio = lambda path: decode_audio(path, sampling_rate=SAMPLE_RATE)  # noqa: E731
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
    return models_mlx() if APPLE else models_faster()


# The speech models this computer hears with, fetched before anything is said, as install asks:
# "got <bytes> <total>" twice a second as they come, then "done". A service needs none.
def fetch():
    # Plain downloads grow in the cache as they come, so they can be counted; quiet, as the
    # count is what is shown.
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
        wanted = [(QWEN, None)]  # mlx-audio takes all of it
    else:
        import ctranslate2
        from faster_whisper.utils import _MODELS

        named = FASTER_GPU if ctranslate2.get_cuda_device_count() > 0 else FASTER_CPU
        patterns = ["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json",
                    "vocabulary.*"]  # what faster-whisper's download_model takes
        wanted = [(_MODELS[named[name]], patterns) for name in (QUICK, GOOD)]
    total = 0
    try:
        for repo, patterns in wanted:
            files = HfApi().model_info(repo, files_metadata=True).siblings
            total += sum(file.size or 0 for file in files if patterns is None
                         or any(fnmatch.fnmatch(file.rfilename, pattern) for pattern in patterns))
    except Exception as error:  # the sizes are for the count alone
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
                        pass  # a part finished and renamed as it was counted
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
    # Each socket runs on a separate thread. Only the last one leaving
    # starts the quiet period in which the ear can be retired.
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
    # A completed draft no longer retains words or audio. A late partial
    # cannot reopen it. A first, complete recording needs no running draft.
    for old in [d for d, kept in records.items() if now - kept.at > 900]:
        del records[old]
    prior = records.get(draft)
    if isinstance(prior, Completed) or (prior is None and whole):
        return prior
    if prior is None:
        prior = records[draft] = Partial(now)
    prior.at = now
    return prior


# A recording gone on with after a pause comes, as it is made, as one file after another: what
# was recorded before, then what is recorded now. Each starts as a recorder starts a WebM.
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


# The voice messages being recorded, each heard as it comes.
class Recordings:
    frames_per_second = 50
    # A 0.7 s pause after at least 15 s of speech: short clips are heard whole so Whisper keeps
    # full sentence context (and the cleanup tagger sees whole clauses), while long clips still
    # finish early chunks before Send.
    pause = 35
    stretch_s = 15
    # Quiet for this long, the person may be about to send: all that is not yet heard is heard,
    # whole, and these are its words if nothing more is said. Whisper takes 30 s at a time.
    rest = 20
    guess_s = 29

    def __init__(self, heard, load_audio, rate, waiting, guesses=True):
        self.heard, self.load_audio, self.rate = heard, load_audio, rate
        self.waiting = waiting  # whether another recording waits to be heard
        self.guesses = guesses
        self.frame = rate // self.frames_per_second
        self.kept: dict[str, Partial | Completed] = {}

    def loudness(self, sound):
        count = len(sound) // self.frame
        frames = np.asarray(sound[: count * self.frame]).reshape(count, self.frame)
        return np.sqrt((frames**2).mean(axis=1))

    # Which 20 ms frames are quiet. Quiet is measured against the recording's own floor, so a
    # loud room cuts as a still one, and against its voice, so that someone who speaks softly,
    # or hardly stops, is not taken for the room and their words left out. A room with no voice in
    # it is all quiet: it hardly changes, and Whisper makes words up for it.
    @staticmethod
    def quiet(loud):
        if len(loud) == 0:
            return np.ones(0, dtype=bool)
        floor, voice = (float(level) for level in np.percentile(loud, (10, 90)))
        loudest = float(loud.max())
        if loudest < 0.004 and loudest < floor * 4:
            return np.ones(len(loud), dtype=bool)
        return loud < min(max(floor * 3, 0.004), voice * 0.2)

    # Where the speaker paused after `start`: the middle of each quiet pause.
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
        # The last words, unless what follows the last pause is quiet: heard already.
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
        return  # another ear has it
    if os.path.exists(SOCKET):
        os.unlink(SOCKET)  # left by an ear that died: the lock says none is running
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

    jobs = queue.PriorityQueue()  # a voice message still being recorded waits behind the rest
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

    # Recordings from every listener wait their turn, and are heard on the thread that loaded
    # the models.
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

    # A service is paid by what it hears: nothing is heard there that may be heard again.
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
        try:  # quiet for REST_S since the last recording: rest, then wait as long as it takes
            _, _, path, reply = jobs.get(timeout=None if phase == "resting" else REST_S)
        except queue.Empty:
            rest()
            phase = "resting"
            continue
        phase = "active"
        if packages_stamp() != packages:  # each listener's ear asks again, of an ear made anew
            print("ear: its packages changed; going", file=sys.stderr, flush=True)
            os.unlink(SOCKET)
            os._exit(0)
        try:
            reply.put(hear(path) if path else "")
        except Exception as error:
            reply.put("")
            print(f"hear failed: {error}", file=sys.stderr, flush=True)
        if config_stamp() != stamp:  # chosen anew: the next recording starts an ear that reads it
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
        for _ in range(2):  # an ear that went away is started again, once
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
        listener.ask("")  # reach the ear now, so its models load before anything is said
        for line in sys.stdin:
            print(listener.ask(line.strip()) if line.strip() else "", flush=True)
