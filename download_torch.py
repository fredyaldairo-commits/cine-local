"""Resume the official CPU wheel in small HTTPS ranges, then verify SHA-256.

This avoids restarting a 619 MB package when a local connection truncates a
large response. Installation is performed separately, only after verification.
No certificate or hash checks are disabled.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
from http.client import IncompleteRead
import json
from pathlib import Path
import re
import ssl
import sys
import time
from urllib.request import Request, urlopen

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = APP_DIR / ".data"
WHEEL_NAME = "torch-2.8.0+cpu-cp311-cp311-win_amd64.whl"
WHEEL_URL = "https://download-r2.pytorch.org/whl/cpu/torch-2.8.0%2Bcpu-cp311-cp311-win_amd64.whl"
# Published by https://download.pytorch.org/whl/cpu/torch/ for this exact wheel.
WHEEL_SHA256 = "7631ef49fbd38d382909525b83696dc12a55d68492ade4ace3883c62b9fc140f"
WHEEL_SIZE = 619392861
CHUNK_SIZE = 4 * 1024 * 1024
CACHE_DIR = DATA_DIR / "pip-cache" / "verified-wheels"
STATUS_PATH = DATA_DIR / "torch-download.json"


def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def parse_content_range(value: str | None) -> tuple[int, int, int]:
    match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", value or "")
    if not match:
        raise RuntimeError("El servidor no confirmó el rango de descarga solicitado.")
    return tuple(map(int, match.groups()))


def download_piece(url: str, path: Path, start: int, end: int, total: int, context,
                   opener=urlopen, retries: int = 8) -> Path:
    """Resume only this part; never write bytes from a different HTTP range."""
    length = end - start + 1
    if path.is_file() and path.stat().st_size == length:
        return path
    partial = path.with_suffix(path.suffix + ".partial")
    if partial.exists() and partial.stat().st_size > length:
        raise RuntimeError("Un fragmento de descarga no tiene el tamaño esperado.")
    last_error = None
    for attempt in range(retries):
        received = partial.stat().st_size if partial.is_file() else 0
        if received == length:
            partial.replace(path)
            return path
        request_start = start + received
        request = Request(url, headers={
            "Range": f"bytes={request_start}-{end}", "Accept-Encoding": "identity",
            "User-Agent": "pip/25.0 Python/3.11 CineLocal/1.0",
        })
        try:
            with opener(request, context=context, timeout=45) as response:
                if response.status != 206:
                    raise RuntimeError("El servidor no admite reanudar este archivo de forma segura.")
                actual_start, actual_end, actual_total = parse_content_range(response.headers.get("Content-Range"))
                if (actual_start, actual_end, actual_total) != (request_start, end, total):
                    raise RuntimeError("La respuesta de descarga no corresponde al fragmento solicitado.")
                encoding = response.headers.get("Content-Encoding", "identity").lower()
                if encoding not in ("", "identity"):
                    raise RuntimeError("El servidor cambió la codificación del fragmento solicitado.")
                with partial.open("ab") as target:
                    remaining = end - request_start + 1
                    while remaining:
                        try:
                            block = response.read(min(65536, remaining))
                        except IncompleteRead as exc:
                            block = exc.partial
                            if block and len(block) <= remaining:
                                target.write(block)
                            raise
                        if not block:
                            raise OSError("La conexión se cortó; se reanudará este fragmento.")
                        if len(block) > remaining:
                            raise RuntimeError("El servidor envió más datos de los solicitados.")
                        target.write(block)
                        remaining -= len(block)
            if partial.stat().st_size != length:
                raise OSError("La conexión no terminó el fragmento solicitado.")
            partial.replace(path)
            return path
        except (OSError, RuntimeError, IncompleteRead) as exc:
            last_error = exc
            if attempt + 1 < retries:
                time.sleep(min(8.0, 0.5 * (2 ** attempt)))
    raise RuntimeError(f"No se pudo completar un fragmento de PyTorch. Vuelve a instalar para reanudar. {last_error}")


def download(progress_callback=None) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    final_path = CACHE_DIR / WHEEL_NAME
    if final_path.is_file():
        if final_path.stat().st_size == WHEEL_SIZE and file_hash(final_path) == WHEEL_SHA256:
            if progress_callback:
                progress_callback(1.0, "PyTorch CPU ya está descargado y verificado.")
            return final_path
        # Keep the rejected file for diagnosis; never install it.
        final_path.rename(final_path.with_name(final_path.name + f".rejected-{time.time_ns()}"))
    part_dir = CACHE_DIR / (WHEEL_NAME + ".parts-" + WHEEL_SHA256[:12])
    part_dir.mkdir(parents=True, exist_ok=True)
    context = ssl.create_default_context(cafile=str(DATA_DIR / "tls-roots.pem")
                                         if (DATA_DIR / "tls-roots.pem").is_file() else None)
    pieces = []
    for start in range(0, WHEEL_SIZE, CHUNK_SIZE):
        end = min(WHEEL_SIZE - 1, start + CHUNK_SIZE - 1)
        pieces.append((part_dir / f"{start:012d}.part", start, end))
    completed_bytes = sum(end - start + 1 for path, start, end in pieces
                          if path.is_file() and path.stat().st_size == end - start + 1)
    if progress_callback:
        progress_callback(0.95 * completed_bytes / WHEEL_SIZE,
                          f"Descargando PyTorch CPU: {completed_bytes / 1_000_000:.0f} de {WHEEL_SIZE / 1_000_000:.0f} MB.")
    with ThreadPoolExecutor(max_workers=4, thread_name_prefix="torch-download") as pool:
        futures = {pool.submit(download_piece, WHEEL_URL, path, start, end, WHEEL_SIZE, context): (path, start, end)
                   for path, start, end in pieces if not (path.is_file() and path.stat().st_size == end - start + 1)}
        for future in as_completed(futures):
            future.result()
            _, start, end = futures[future]
            completed_bytes += end - start + 1
            if progress_callback:
                progress_callback(0.95 * completed_bytes / WHEEL_SIZE,
                                  f"Descargando PyTorch CPU: {completed_bytes / 1_000_000:.0f} de {WHEEL_SIZE / 1_000_000:.0f} MB.")
    if progress_callback:
        progress_callback(0.97, "Verificando SHA-256 del paquete completo de PyTorch CPU…")
    assembled = final_path.with_suffix(final_path.suffix + ".assembling")
    digest = hashlib.sha256()
    with assembled.open("wb") as target:
        for path, _, _ in pieces:
            with path.open("rb") as source:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
                    target.write(block)
    if assembled.stat().st_size != WHEEL_SIZE or digest.hexdigest() != WHEEL_SHA256:
        # Preserve the files while making the next attempt fetch fresh chunks.
        part_dir.rename(part_dir.with_name(part_dir.name + f".rejected-{time.time_ns()}"))
        raise RuntimeError("El paquete descargado no coincide con el SHA-256 oficial. No se instalará; vuelve a ejecutar la instalación.")
    assembled.replace(final_path)
    if progress_callback:
        progress_callback(1.0, "PyTorch CPU descargado y verificado con el SHA-256 oficial.")
    return final_path


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    last_print = [0.0]

    def report(fraction, message):
        temporary = STATUS_PATH.with_suffix(".json.tmp")
        temporary.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_text(json.dumps({"status": "ready" if fraction >= 1 else "downloading",
                                         "progress": round(fraction * 100, 1), "message": message,
                                         "pid": __import__("os").getpid(), "updatedAt": time.time()}, ensure_ascii=False), encoding="utf-8")
        temporary.replace(STATUS_PATH)
        if time.monotonic() - last_print[0] > 2 or fraction >= 1:
            last_print[0] = time.monotonic()
            print(message, flush=True)

    try:
        download(report)
        return 0
    except Exception as exc:
        print(str(exc), file=sys.stderr, flush=True)
        STATUS_PATH.write_text(json.dumps({"status": "error", "error": str(exc), "pid": __import__("os").getpid(),
                                          "updatedAt": time.time()}, ensure_ascii=False), encoding="utf-8")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
