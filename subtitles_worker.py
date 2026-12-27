"""Local subtitle generation worker. The HTTP server runs this in a child process.

CLI: python subtitles_worker.py --job-file <path.json>
Job input: id, input, output_vtt, output_srt, language (auto or ISO code).
The same JSON is updated atomically and keeps all fields supplied by the server.
CLI: python subtitles_worker.py --prepare [--status-file <path.json>]
Only --prepare accesses the Internet, to download the public model weights.
"""
from __future__ import annotations

import argparse
import html
import importlib.metadata
import json
import logging
import math
import os
from pathlib import Path
import re
import sys
import textwrap
import time
import traceback
from types import SimpleNamespace

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = APP_DIR / ".data"
MODEL_NAME = "large-v3-turbo"
MODEL_REPO = "dropbox-dash/faster-whisper-large-v3-turbo"
MODEL_REVISION = "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf"
MODEL_DIR = DATA_DIR / "models" / MODEL_NAME
ENGINE_STATUS = DATA_DIR / "subtitles-engine.json"
MODEL_FILES = ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json", "vocabulary.json")
MODEL_SPECS = {
    "large-v3-turbo": (MODEL_REPO, MODEL_REVISION, MODEL_FILES),
    "small": ("Systran/faster-whisper-small", "536b0662742c02347bc0e980a01041f333bce120",
              ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt")),
}

# Keep caches beside the application; no account or API key is used.
os.environ["HF_HOME"] = str(DATA_DIR / "models" / ".cache")
os.environ["HF_HUB_CACHE"] = str(DATA_DIR / "models" / ".cache" / "hub")
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
os.environ["HF_HUB_DISABLE_XET"] = "1"
os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "120")
os.environ.setdefault("HF_HUB_ETAG_TIMEOUT", "30")
os.environ.setdefault("OMP_NUM_THREADS", "6")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
if (DATA_DIR / "tls-roots.pem").is_file():
    os.environ.setdefault("SSL_CERT_FILE", str(DATA_DIR / "tls-roots.pem"))
    os.environ.setdefault("REQUESTS_CA_BUNDLE", str(DATA_DIR / "tls-roots.pem"))


def atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + f".{os.getpid()}.tmp")
    temporary.write_text(content, encoding="utf-8", newline="\n")
    # Browsers may poll while a worker is updating the status on Windows.
    for attempt in range(10):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(0.03 * (attempt + 1))


class Status:
    def __init__(self, path: Path, initial: dict | None = None):
        self.path = path
        self.data = dict(initial or {})

    def update(self, **fields) -> None:
        self.data.update(fields)
        self.data["updated_at"] = time.time()
        atomic_write(self.path, json.dumps(self.data, ensure_ascii=False, indent=2))


def model_is_present(model_name: str = MODEL_NAME) -> bool:
    directory = DATA_DIR / "models" / model_name
    return all((directory / name).is_file() and (directory / name).stat().st_size > 0 for name in MODEL_SPECS[model_name][2])


def download_balanced_model(status: Status) -> None:
    """The optional faster model is downloaded once on its first explicit use."""
    status.update(status="running", stage="downloading_model", progress=1,
                  message="Primera vez en modo Equilibrado: descargando el modelo de voz (aprox. 500 MB).", error=None)
    from huggingface_hub import snapshot_download
    repository, revision, files = MODEL_SPECS["small"]
    snapshot_download(repo_id=repository, revision=revision,
                      local_dir=str(DATA_DIR / "models" / "small"),
                      allow_patterns=list(files), token=False, max_workers=2)
    if not model_is_present("small"):
        raise RuntimeError("La descarga del modelo Equilibrado quedó incompleta. Comprueba Internet e inténtalo otra vez.")


def prepare(status: Status) -> None:
    status.update(status="running", stage="downloading_model", progress=5,
                  message="Descargando el modelo de voz; solo esta instalación necesita Internet.", error=None)
    from huggingface_hub import snapshot_download
    from tqdm.auto import tqdm

    class DownloadProgress(tqdm):
        last_update = 0.0

        def update(self, n=1):
            result = super().update(n)
            now = time.monotonic()
            if self.total and self.total > 100_000_000 and now - self.last_update > 1:
                self.last_update = now
                amount = min(1.0, float(self.n) / float(self.total))
                status.update(progress=round(5 + amount * 85, 1),
                              message=f"Descargando modelo de voz: {self.n / 1_000_000:.0f} de {self.total / 1_000_000:.0f} MB.")
            return result

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    snapshot_download(repo_id=MODEL_REPO, revision=MODEL_REVISION,
                      local_dir=str(MODEL_DIR), allow_patterns=list(MODEL_FILES),
                      max_workers=2, token=False, tqdm_class=DownloadProgress)
    if not model_is_present():
        raise RuntimeError("La descarga del modelo quedó incompleta. Ejecuta Instalar-subtitulos.cmd otra vez.")
    status.update(stage="verifying_model", progress=95,
                  message="Verificando el motor de voz en esta laptop…")
    from faster_whisper import WhisperModel
    # Loading verifies the native Windows DLLs and the full model, not just a marker.
    model = WhisperModel(str(MODEL_DIR), device="cpu", compute_type="int8", cpu_threads=6,
                         num_workers=1, local_files_only=True)
    del model
    atomic_write(ENGINE_STATUS, json.dumps({
        "ready": True, "engine": "faster-whisper", "engine_version": importlib.metadata.version("faster-whisper"),
        "model": MODEL_NAME, "model_repo": MODEL_REPO, "model_revision": MODEL_REVISION,
        "model_path": str(MODEL_DIR), "device": "cpu", "compute_type": "int8",
        "python": sys.executable, "installed_at": time.time(),
    }, ensure_ascii=False, indent=2))
    status.update(status="completed", stage="completed", progress=100,
                  message="Subtítulos automáticos listos. El audio se procesa en esta laptop.", error=None)


def clean_text(text: str) -> str:
    # Text is later escaped for WebVTT; never interpret recognized markup.
    return re.sub(r"\s+", " ", text.replace("\x00", "")).strip()


def wrapped(text: str) -> list[str]:
    return textwrap.wrap(text, width=42, break_long_words=True, break_on_hyphens=False) or [""]


def fallback_chunks(value: str) -> list[str]:
    """Choose complete sentences/words before wrapping translated dialogue.

    With the minimum number of two-line cues, avoid tiny orphan cues, prefer
    sentence boundaries, then balance their lengths. Only oversized words or
    scripts without spaces may be split within a word.
    """
    units = []
    for word in re.finditer(r"\S+", value):
        if word.end() - word.start() <= 42:
            units.append((word.start(), word.end()))
        else:
            units.extend((index, index + 1) for index in range(word.start(), word.end()))
    count = len(units)
    if not count:
        return []
    scores, following = [None] * (count + 1), [count] * count
    scores[count] = (0, 0, 0, 0)
    for start in range(count - 1, -1, -1):
        for end in range(start, count):
            content = value[units[start][0]:units[end][1]]
            # Two 42-character lines may have one separating space.
            if len(content) > 85:
                break
            if len(wrapped(content)) > 2 or scores[end + 1] is None:
                continue
            suffix = scores[end + 1]
            sentence_end = end + 1 == count or bool(re.search(r"[.!?。！？][\"'”’)]?$", content))
            score = (1 + suffix[0], max(0, 20 - len(content)) ** 2 + suffix[1],
                     (0 if sentence_end else 1) + suffix[2], len(content) ** 2 + suffix[3])
            if scores[start] is None or score < scores[start]:
                scores[start], following[start] = score, end + 1
    result, start = [], 0
    while start < count:
        end = following[start]
        content = value[units[start][0]:units[end - 1][1]]
        lines = wrapped(content)
        if len(lines) == 2:
            # Balance normal words across the two lines without changing text.
            boundaries = [match.start() for match in re.finditer(" ", content)
                          if match.start() <= 42 and len(content) - match.end() <= 42]
            if boundaries:
                split = min(boundaries, key=lambda position: abs(position - (len(content) - position - 1)))
                lines = [content[:split], content[split + 1:]]
        result.append("\n".join(lines))
        start = end
    return result


def segment_cues(segment) -> list[dict]:
    """Use word timestamps, cutting on pauses/sentences and at 2 lines / 6 s."""
    words = getattr(segment, "words", None) or []
    if not words:
        value = clean_text(segment.text)
        if not value:
            return []
        chunks = fallback_chunks(value)
        source_start, source_end = float(segment.start), float(segment.end)
        span = source_end - source_start
        if not math.isfinite(source_start) or not math.isfinite(source_end) or span <= 0:
            return []
        lengths = [len(chunk) for chunk in chunks]
        start, consumed, total = source_start, 0, max(1, sum(lengths))
        result = []
        for index, (chunk, length) in enumerate(zip(chunks, lengths)):
            consumed += length
            end = source_end if index + 1 == len(chunks) else source_start + span * consumed / total
            result.append({"start": start, "end": end, "text": chunk})
            start = end
        return result
    groups, current = [], []
    for word in words:
        token = str(word.word).replace("\x00", "")
        if not clean_text(token):
            continue
        start, end = max(0.0, float(word.start)), max(0.0, float(word.end))
        if not math.isfinite(start) or not math.isfinite(end):
            continue
        candidate = clean_text("".join(item[2] for item in current) + token)
        if current and (len(wrapped(candidate)) > 2 or end - current[0][0] > 6.0
                        or start - current[-1][1] > 0.8):
            groups.append(current)
            current = []
        current.append((start, max(start + 0.02, end), token))
        content = clean_text("".join(item[2] for item in current))
        if re.search(r"[.!?。！？][\"'”)]?$", content) and end - current[0][0] >= 1 and len(content) >= 20:
            groups.append(current)
            current = []
    if current:
        groups.append(current)
    return [{"start": group[0][0], "end": group[-1][1],
             "text": "\n".join(wrapped(clean_text("".join(item[2] for item in group))))}
            for group in groups]


def normalize_cues(cues: list[dict], duration: float) -> list[dict]:
    result = []
    for index, cue in enumerate(cues):
        start = max(0.0, cue["start"], result[-1]["end"] if result else 0.0)
        next_start = cues[index + 1]["start"] if index + 1 < len(cues) else duration
        end = min(duration, max(start + 0.1, cue["end"]))
        # A short reading hold helps isolated words without crossing another cue.
        if next_start > start:
            end = min(max(end, start + 0.8), next_start, duration)
        if end - start >= 0.05 and cue["text"].strip():
            result.append({"start": start, "end": end, "text": cue["text"]})
    return result


def timestamp(seconds: float, separator: str = ".") -> str:
    value = max(0, round(seconds * 1000))
    hours, value = divmod(value, 3_600_000)
    minutes, value = divmod(value, 60_000)
    sec, millis = divmod(value, 1000)
    return f"{hours:02d}:{minutes:02d}:{sec:02d}{separator}{millis:03d}"


def write_subtitles(cues: list[dict], vtt_path: Path, srt_path: Path) -> None:
    vtt, srt = ["WEBVTT", ""], []
    for index, cue in enumerate(cues, 1):
        vtt.extend((str(index), f"{timestamp(cue['start'])} --> {timestamp(cue['end'])}",
                    html.escape(cue["text"], quote=False), ""))
        # Escape possible tags in SRT too; many clients render HTML styling.
        srt.extend((str(index), f"{timestamp(cue['start'], ',')} --> {timestamp(cue['end'], ',')}",
                    html.escape(cue["text"], quote=False), ""))
    atomic_write(vtt_path, "\n".join(vtt) + "\n")
    atomic_write(srt_path, "\n".join(srt) + "\n")


def transcribe(status: Status) -> None:
    job = status.data
    input_path = Path(job["input"])
    vtt_path, srt_path = Path(job["output_vtt"]), Path(job["output_srt"])
    if not input_path.is_file():
        raise RuntimeError("El video no está disponible. Vuelve a elegirlo en la laptop.")
    selected_model = job.get("model", MODEL_NAME)
    if selected_model not in MODEL_SPECS:
        raise RuntimeError("El modelo de reconocimiento de voz no es válido.")
    if not model_is_present(selected_model):
        if selected_model == "small":
            download_balanced_model(status)
        else:
            raise RuntimeError("Falta instalar el motor de voz. Ejecuta Instalar-subtitulos.cmd en la laptop.")
    language = job.get("language", "auto")
    if language == "auto":
        language = None
    elif not isinstance(language, str) or not re.fullmatch(r"[a-z]{2,3}", language):
        raise RuntimeError("El idioma del audio no es válido.")
    if job.get("task", "transcribe") != "transcribe":
        raise RuntimeError("Este motor genera subtítulos en el idioma del audio.")
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    status.update(status="running", stage="loading_model", progress=2,
                  message="Cargando reconocimiento de voz de alta calidad en la laptop…", error=None)
    from faster_whisper import WhisperModel
    model = WhisperModel(str(DATA_DIR / "models" / selected_model), device="cpu", compute_type="int8", cpu_threads=6,
                         num_workers=1, local_files_only=True)
    status.update(stage="reading_audio", progress=5, message="Leyendo el audio del video…")
    segments, info = model.transcribe(
        str(input_path), task="transcribe", language=language,
        beam_size=5, best_of=5, patience=1.0, temperature=(0.0, 0.2, 0.4),
        word_timestamps=True, vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500, "speech_pad_ms": 300},
        condition_on_previous_text=False, hallucination_silence_threshold=2.0,
        compression_ratio_threshold=2.4, log_prob_threshold=-1.0, no_speech_threshold=0.6,
    )
    duration = float(info.duration)
    status.update(stage="transcribing", progress=7, message="Reconociendo diálogos y sincronizando subtítulos…",
                  duration=duration, detected_language=info.language,
                  language_probability=round(float(info.language_probability), 4), segments=0, target_language="es")
    cues, source_segments, segment_count = [], [], 0
    for segment in segments:
        segment_count += 1
        cues.extend(segment_cues(segment))
        source_segments.append({"start": float(segment.start), "end": float(segment.end), "text": clean_text(segment.text)})
        progress = min(75.0, 7 + 68 * float(segment.end) / max(duration, 0.01))
        status.update(progress=round(progress, 1), segments=segment_count,
                      processed_seconds=round(float(segment.end), 2),
                      message=f"Reconociendo diálogos: {timestamp(segment.end).split('.')[0]} de {timestamp(duration).split('.')[0]}.")
    if info.language != "es" and source_segments:
        status.update(stage="translating", progress=76, message="Traduciendo los diálogos al español en la laptop…")
        from subtitle_translate import translate_segments

        def translation_progress(fraction, message):
            status.update(stage="translating", progress=round(76 + min(1.0, max(0.0, float(fraction))) * 20, 1), message=str(message))

        translated = translate_segments(source_segments, info.language, progress_callback=translation_progress)
        cues = []
        for segment in translated:
            cues.extend(segment_cues(SimpleNamespace(start=segment["start"], end=segment["end"], text=segment["text"], words=None)))
    cues = normalize_cues(cues, duration)
    if not cues:
        raise RuntimeError("No se detectó voz clara en este video. Prueba elegir el idioma del audio manualmente.")
    status.update(stage="writing", progress=98, message="Guardando subtítulos sincronizados…")
    write_subtitles(cues, vtt_path, srt_path)
    status.update(status="completed", stage="completed", progress=100, cue_count=len(cues),
                  message="Subtítulos listos para reproducir en la laptop y el televisor.", error=None)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--job-file", type=Path)
    mode.add_argument("--prepare", action="store_true")
    parser.add_argument("--status-file", type=Path, default=DATA_DIR / "ai-setup.json")
    args = parser.parse_args()
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)
    if args.job_file:
        try:
            job = json.loads(args.job_file.read_text(encoding="utf-8-sig"))
        except Exception as exc:
            print(f"No se pudo leer el trabajo: {exc}", file=sys.stderr)
            return 2
        status = Status(args.job_file, job)
        action = transcribe
    else:
        status = Status(args.status_file, {"model": MODEL_NAME})
        action = prepare
    try:
        action(status)
        return 0
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        message = str(exc) or type(exc).__name__
        status.update(status="error", stage="error", error=message,
                      message="No se pudieron generar los subtítulos." if args.job_file else "La instalación de subtítulos no terminó.")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
