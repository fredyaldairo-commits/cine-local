"""Translate recognized video dialogue into Spanish entirely on the laptop.

Only ``--prepare`` downloads the official Meta NLLB model and converts it once
to CPU INT8. Translation and ``--test`` read local files only. The model is
CC-BY-NC-4.0; see https://huggingface.co/facebook/nllb-200-distilled-600M.
"""
from __future__ import annotations

import argparse
from functools import lru_cache
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import re
import sys
import time
import uuid

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = APP_DIR / ".data"
MODELS_DIR = DATA_DIR / "models"
HUB_DIR = MODELS_DIR / "hub"
MODEL_DIR = MODELS_DIR / "nllb-es-int8"
MODEL_REPO = "facebook/nllb-200-distilled-600M"
MODEL_REVISION = "f8d333a098d19b4fd9a8b18f94170487ad3f821d"
# Official Git LFS metadata for pytorch_model.bin at the pinned revision.
MODEL_SHA256 = "c266c2cfd19758b6d09c1fc31ecdf1e485509035f6b51dfe84f1ada83eefcc42"
MODEL_SIZE = 2460457927
READY_FILENAME = "model-ready.json"
TARGET_LANGUAGE = "spa_Latn"
SOURCE_FILES = (
    "config.json", "generation_config.json", "pytorch_model.bin",
    "sentencepiece.bpe.model", "special_tokens_map.json", "tokenizer.json",
    "tokenizer_config.json", "README.md",
)

# Whisper ISO codes -> NLLB/FLORES-200 codes. The few Whisper languages not in
# NLLB (e.g. Latin, Breton, Hawaiian) deliberately raise a useful error.
# Official list: github.com/facebookresearch/flores/blob/main/flores200/README.md
LANGUAGE_CODES = {
    "af": "afr_Latn", "am": "amh_Ethi", "ar": "arb_Arab", "as": "asm_Beng",
    "az": "azj_Latn", "ba": "bak_Cyrl", "be": "bel_Cyrl", "bg": "bul_Cyrl",
    "bn": "ben_Beng", "bo": "bod_Tibt", "bs": "bos_Latn", "ca": "cat_Latn",
    "cs": "ces_Latn", "cy": "cym_Latn", "da": "dan_Latn", "de": "deu_Latn",
    "el": "ell_Grek", "en": "eng_Latn", "es": "spa_Latn", "et": "est_Latn",
    "eu": "eus_Latn", "fa": "pes_Arab", "fi": "fin_Latn", "fo": "fao_Latn",
    "fr": "fra_Latn", "gl": "glg_Latn", "gu": "guj_Gujr", "ha": "hau_Latn",
    "he": "heb_Hebr", "hi": "hin_Deva", "hr": "hrv_Latn", "ht": "hat_Latn",
    "hu": "hun_Latn", "hy": "hye_Armn", "id": "ind_Latn", "is": "isl_Latn",
    "it": "ita_Latn", "ja": "jpn_Jpan", "jw": "jav_Latn", "jv": "jav_Latn",
    "ka": "kat_Geor", "kk": "kaz_Cyrl", "km": "khm_Khmr", "kn": "kan_Knda",
    "ko": "kor_Hang", "lb": "ltz_Latn", "ln": "lin_Latn", "lo": "lao_Laoo",
    "lt": "lit_Latn", "lv": "lvs_Latn", "mg": "plt_Latn", "mi": "mri_Latn",
    "mk": "mkd_Cyrl", "ml": "mal_Mlym", "mn": "khk_Cyrl", "mr": "mar_Deva",
    "ms": "zsm_Latn", "mt": "mlt_Latn", "my": "mya_Mymr", "ne": "npi_Deva",
    "nn": "nno_Latn", "no": "nob_Latn", "nb": "nob_Latn", "nl": "nld_Latn",
    "oc": "oci_Latn", "pa": "pan_Guru", "pl": "pol_Latn", "ps": "pbt_Arab",
    "pt": "por_Latn", "ro": "ron_Latn", "ru": "rus_Cyrl", "sa": "san_Deva",
    "sd": "snd_Arab", "si": "sin_Sinh", "sk": "slk_Latn", "sl": "slv_Latn",
    "sn": "sna_Latn", "so": "som_Latn", "sq": "als_Latn", "sr": "srp_Cyrl",
    "su": "sun_Latn", "sv": "swe_Latn", "sw": "swh_Latn", "ta": "tam_Taml",
    "te": "tel_Telu", "tg": "tgk_Cyrl", "th": "tha_Thai", "tk": "tuk_Latn",
    "tl": "tgl_Latn", "tt": "tat_Cyrl", "uk": "ukr_Cyrl", "ur": "urd_Arab",
    "uz": "uzn_Latn", "vi": "vie_Latn", "yi": "ydd_Hebr", "yo": "yor_Latn",
    "yue": "yue_Hant", "zh": "zho_Hans", "zh-cn": "zho_Hans",
    "zh-hans": "zho_Hans", "zh-tw": "zho_Hant", "zh-hant": "zho_Hant",
}

# Set before importing Transformers/Hub: every cache belongs to this app.
os.environ["HF_HOME"] = str(HUB_DIR)
os.environ["HF_HUB_CACHE"] = str(HUB_DIR)
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
os.environ["HF_HUB_DISABLE_XET"] = "1"
os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("OMP_NUM_THREADS", "6")
if (DATA_DIR / "tls-roots.pem").is_file():
    os.environ.setdefault("SSL_CERT_FILE", str(DATA_DIR / "tls-roots.pem"))
    os.environ.setdefault("REQUESTS_CA_BUNDLE", str(DATA_DIR / "tls-roots.pem"))


def atomic_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + f".{os.getpid()}.tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    for attempt in range(10):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(0.03 * (attempt + 1))


def model_is_present(path: Path = MODEL_DIR) -> bool:
    """A ready marker alone never makes an incomplete model usable."""
    required = ("model.bin", "config.json", "tokenizer_config.json", "tokenizer.json", READY_FILENAME)
    try:
        if not all((path / name).is_file() and (path / name).stat().st_size > 0 for name in required):
            return False
        marker = json.loads((path / READY_FILENAME).read_text(encoding="utf-8"))
        return isinstance(marker, dict) and marker.get("ready") is True and marker.get("model_repo") == MODEL_REPO \
            and marker.get("model_revision") == MODEL_REVISION and marker.get("target_language") == "es"
    except (OSError, ValueError, TypeError):
        return False


def notify(callback, fraction: float, message: str) -> None:
    if callback is not None:
        callback(min(1.0, max(0.0, float(fraction))), message)


def verify_source_weights(snapshot: Path) -> None:
    """Reject a truncated or changed source file before loading model tensors."""
    weights = snapshot / "pytorch_model.bin"
    digest = hashlib.sha256()
    with weights.open("rb") as source:
        for block in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(block)
    if weights.stat().st_size != MODEL_SIZE or digest.hexdigest() != MODEL_SHA256:
        # Preserve the rejected download and invalidate only this app's weight
        # file, so the next setup attempt can fetch a clean copy.
        rejected = weights.resolve()
        if rejected.is_relative_to(HUB_DIR.resolve()):
            rejected.rename(rejected.with_name(rejected.name + f".rejected-{time.time_ns()}"))
        raise RuntimeError("Los pesos del traductor no coinciden con el SHA-256 oficial. No se usarán; vuelve a ejecutar la instalación.")


def prepare(progress_callback=None) -> None:
    """Download and convert the pinned official weights, keeping old data intact."""
    if model_is_present():
        notify(progress_callback, 1, "El traductor local al español ya está instalado.")
        return
    os.environ["HF_HUB_OFFLINE"] = "0"
    os.environ["TRANSFORMERS_OFFLINE"] = "0"
    notify(progress_callback, 0.02, "Descargando el traductor al español (aproximadamente 2,5 GB, una sola vez)…")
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
                notify(progress_callback, 0.02 + amount * 0.70,
                       f"Descargando traducción al español: {self.n / 1_000_000:.0f} de {self.total / 1_000_000:.0f} MB.")
            return result

    HUB_DIR.mkdir(parents=True, exist_ok=True)
    # The Hub retains verified partial files and resumes them on another call.
    # A connection can end early without a socket error; that consistency error
    # also needs a retry rather than discarding several gigabytes of progress.
    for attempt in range(5):
        try:
            snapshot = snapshot_download(
                repo_id=MODEL_REPO, revision=MODEL_REVISION, cache_dir=str(HUB_DIR),
                allow_patterns=list(SOURCE_FILES), max_workers=2, token=False, tqdm_class=DownloadProgress,
            )
            break
        except OSError:
            if attempt == 4:
                raise
            notify(progress_callback, 0.03, "La conexión se cortó. Reanudando la descarga del traductor sin perder el avance…")
            time.sleep(min(8, 2 * (attempt + 1)))
    notify(progress_callback, 0.73, "Verificando SHA-256 de los pesos oficiales del traductor…")
    verify_source_weights(Path(snapshot))
    notify(progress_callback, 0.75, "Preparando el traductor para el procesador de esta laptop…")
    from ctranslate2.converters import TransformersConverter
    from transformers import AutoTokenizer
    import torch

    torch.set_num_threads(6)
    candidate = MODELS_DIR / ("nllb-es-int8.build-" + uuid.uuid4().hex)
    # The converter creates this unique directory. Never overwrite a live model.
    converter = TransformersConverter(str(snapshot), load_as_float16=False, trust_remote_code=False)
    converter.convert(str(candidate), quantization="int8", force=False)
    notify(progress_callback, 0.90, "Guardando el vocabulario de traducción al español…")
    tokenizer = AutoTokenizer.from_pretrained(str(snapshot), src_lang="eng_Latn",
                                             local_files_only=True, trust_remote_code=False)
    tokenizer.save_pretrained(str(candidate))
    if not all((candidate / name).is_file() and (candidate / name).stat().st_size > 0
               for name in ("model.bin", "config.json", "tokenizer.json", "tokenizer_config.json")):
        raise RuntimeError("La conversión del traductor quedó incompleta. Ejecuta Instalar-subtitulos.cmd otra vez.")
    notify(progress_callback, 0.95, "Verificando el modelo local de traducción al español…")
    import ctranslate2

    translator = ctranslate2.Translator(str(candidate), device="cpu", compute_type="int8",
                                       inter_threads=1, intra_threads=6)
    example_tokens = tokenizer.convert_ids_to_tokens(tokenizer.encode("Hello, how are you?"))
    result = translator.translate_batch([example_tokens], target_prefix=[[TARGET_LANGUAGE]], beam_size=5,
                                        max_decoding_length=128, max_input_length=0)[0]
    example = _decode(tokenizer, result.hypotheses[0])
    if not example or "hola" not in example.lower():
        raise RuntimeError("El traductor no superó la prueba de español. Vuelve a instalar los subtítulos.")
    del translator, converter
    atomic_json(candidate / READY_FILENAME, {
        "ready": True, "engine": "ctranslate2", "model_repo": MODEL_REPO,
        "model_revision": MODEL_REVISION, "target_language": "es", "target_token": TARGET_LANGUAGE,
        "source_sha256": MODEL_SHA256,
        "device": "cpu", "compute_type": "int8", "license": "CC-BY-NC-4.0",
        "attribution": "Meta AI / NLLB Team, No Language Left Behind (2022)",
        "ctranslate2_version": importlib.metadata.version("ctranslate2"),
        "transformers_version": importlib.metadata.version("transformers"),
        "installed_at": time.time(), "verification_translation": example,
    })
    if MODEL_DIR.exists():
        # Retain any interrupted/older installation so no user data is deleted.
        backup = MODELS_DIR / ("nllb-es-int8.previous-" + uuid.uuid4().hex)
        MODEL_DIR.rename(backup)
    candidate.rename(MODEL_DIR)
    _local_engine.cache_clear()
    notify(progress_callback, 1, f"Traducción al español lista. Prueba local: {example}")


@lru_cache(maxsize=1)
def _local_engine():
    if not model_is_present():
        raise RuntimeError("Falta instalar la traducción al español. Ejecuta Instalar-subtitulos.cmd en la laptop.")
    # Inference cannot silently contact the Hub or download missing files.
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    import ctranslate2
    from transformers import AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(str(MODEL_DIR), src_lang="eng_Latn",
                                             local_files_only=True, trust_remote_code=False)
    translator = ctranslate2.Translator(str(MODEL_DIR), device="cpu", compute_type="int8",
                                       inter_threads=1, intra_threads=6)
    return tokenizer, translator


def _clean_text(value: str) -> str:
    return re.sub(r"\s+", " ", value.replace("\x00", "")).strip()


def _decode(tokenizer, tokens: list[str]) -> str:
    if tokens and tokens[0] == TARGET_LANGUAGE:
        tokens = tokens[1:]
    return _clean_text(tokenizer.decode(tokenizer.convert_tokens_to_ids(tokens),
                                        skip_special_tokens=True, clean_up_tokenization_spaces=True))


def _source_parts(text: str, tokenizer, maximum: int = 384) -> list[str]:
    """Keep normal Whisper segments whole; split unusually long ones without loss."""
    if len(tokenizer.encode(text, truncation=False)) <= maximum:
        return [text]
    # Prefer complete sentences, then whitespace; handle scripts without spaces.
    pieces = re.split(r"(?<=[.!?。！？])\s+", text)
    if len(pieces) == 1:
        pieces = re.findall(r"\S+\s*", text)
    if len(pieces) == 1:
        midpoint = len(text) // 2
        if not midpoint:
            raise RuntimeError("No se pudo dividir un diálogo para traducirlo completo al español.")
        pieces = [text[:midpoint], text[midpoint:]]
    result, current = [], ""
    for piece in pieces:
        piece = piece.strip()
        if not piece:
            continue
        candidate = (current + " " + piece).strip()
        if len(tokenizer.encode(candidate, truncation=False)) <= maximum:
            current = candidate
        else:
            if current:
                result.append(current)
                current = ""
            if len(tokenizer.encode(piece, truncation=False)) > maximum:
                result.extend(_source_parts(piece, tokenizer, maximum))
            else:
                current = piece
    if current:
        result.append(current)
    return result


def translate_segments(segments: list[dict], source_language: str, progress_callback=None) -> list[dict]:
    """Return one Spanish text per input segment, preserving timing/other fields.

    ``progress_callback(fraction, message)`` receives fractions from 0 to 1.
    Spanish input is copied unchanged. Other languages require the prepared
    local model and are never silently returned in their original language.
    """
    language = str(source_language or "").strip().lower().replace("_", "-")
    source_code = LANGUAGE_CODES.get(language)
    if source_code is None:
        raise RuntimeError(f"El idioma del audio «{language or 'desconocido'}» no tiene traducción local al español en este motor. "
                           "Selecciona el idioma correcto del audio y vuelve a generar los subtítulos.")
    if not isinstance(segments, list) or not all(isinstance(segment, dict) for segment in segments):
        raise ValueError("Los segmentos de diálogo no tienen un formato válido.")
    result = [dict(segment) for segment in segments]
    if not all(isinstance(segment.get("text", ""), str) for segment in result):
        raise ValueError("El texto de los diálogos no es válido.")
    if source_code == TARGET_LANGUAGE or not result:
        notify(progress_callback, 1, "Los diálogos ya están en español." if source_code == TARGET_LANGUAGE else "No hay diálogos para traducir.")
        return result
    if not any(_clean_text(segment.get("text", "")) for segment in result):
        notify(progress_callback, 1, "No hay diálogos para traducir.")
        return result
    notify(progress_callback, 0, "Cargando traducción local al español…")
    tokenizer, translator = _local_engine()
    tokenizer.src_lang = source_code
    tokenizer.tgt_lang = TARGET_LANGUAGE
    units = []
    translated = [[] for _ in result]
    for index, segment in enumerate(result):
        value = _clean_text(segment.get("text", ""))
        if value:
            for part in _source_parts(value, tokenizer):
                units.append((index, part))
    total = len(units)
    for offset in range(0, total, 8):
        batch = units[offset:offset + 8]
        tokens = [tokenizer.convert_ids_to_tokens(tokenizer.encode(value, truncation=False)) for _, value in batch]
        outputs = translator.translate_batch(
            tokens, target_prefix=[[TARGET_LANGUAGE] for _ in batch],
            beam_size=5, max_batch_size=8, batch_type="examples", max_input_length=0,
            max_decoding_length=768, length_penalty=1.0,
        )
        if len(outputs) != len(batch):
            raise RuntimeError("El traductor devolvió un diálogo incompleto. Vuelve a generar los subtítulos.")
        for (index, _), output in zip(batch, outputs):
            if not output.hypotheses or len(output.hypotheses[0]) >= 768:
                raise RuntimeError("Un diálogo superó el límite del traductor y no se guardó incompleto. Vuelve a generar los subtítulos.")
            value = _decode(tokenizer, output.hypotheses[0])
            if not value:
                raise RuntimeError("No se pudo traducir un diálogo al español. Vuelve a generar los subtítulos.")
            translated[index].append(value)
        done = min(total, offset + len(batch))
        notify(progress_callback, done / total, f"Traduciendo al español: {done} de {total} diálogos.")
    for index, values in enumerate(translated):
        if values:
            result[index]["text"] = " ".join(values)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--prepare", action="store_true")
    mode.add_argument("--test", action="store_true")
    parser.add_argument("--status-file", type=Path, default=DATA_DIR / "translation-setup.json")
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    def report(fraction, message):
        data = {"status": "completed" if fraction >= 1 else "running", "progress": round(fraction * 100, 1),
                "stage": "translation_setup", "message": message, "updated_at": time.time(), "error": None}
        atomic_json(args.status_file, data)
        print(message, flush=True)

    try:
        if args.prepare:
            prepare(report)
        else:
            sample = [{"start": 0.0, "end": 3.0, "text": "Hello, how are you?"}]
            output = translate_segments(sample, "en")
            if "hola" not in output[0]["text"].lower():
                raise RuntimeError("La prueba del traductor no produjo el saludo en español esperado.")
            print(json.dumps({"ok": True, "source_language": "en", "target_language": "es",
                              "segments": output}, ensure_ascii=False), flush=True)
        return 0
    except Exception as exc:
        message = str(exc) or type(exc).__name__
        if args.prepare:
            atomic_json(args.status_file, {"status": "error", "stage": "error", "message": "La instalación de traducción no terminó.",
                                          "error": message, "updated_at": time.time()})
        print(message, file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
