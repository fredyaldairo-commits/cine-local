"""Background subtitle jobs. Video delivery stays independent of CPU-heavy AI."""
from __future__ import annotations

import collections
import json
import os
from pathlib import Path
import secrets
import subprocess
import threading
import time

LANGUAGES = {"auto", "es", "en", "pt", "fr", "de", "it", "ja", "ko", "zh", "ru", "ar", "hi", "nl", "tr", "pl", "uk", "sv", "da", "fi", "no", "el", "he", "id", "vi", "th", "ro", "cs", "hu", "ca"}
MODELS = {"high": "large-v3-turbo", "balanced": "small"}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def write_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(path)


def read_json(path, fallback=None):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return fallback


def process_alive(pid):
    try:
        pid = int(pid)
        if pid <= 0:
            return False
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
            kernel.OpenProcess.restype = wintypes.HANDLE
            kernel.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
            kernel.GetExitCodeProcess.restype = wintypes.BOOL
            kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
            handle = kernel.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            try:
                code = wintypes.DWORD()
                return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
            finally:
                kernel.CloseHandle(handle)
        os.kill(pid, 0)
        return True
    except (ValueError, TypeError, OSError):
        return False


class SubtitleManager:
    def __init__(self, root, data):
        self.root, self.data = Path(root), Path(data)
        self.folder = self.data / "subtitles"
        self.jobs = self.folder / "jobs"
        self.jobs.mkdir(parents=True, exist_ok=True)
        self.manifest_path = self.folder / "manifest.json"
        self.entries = read_json(self.manifest_path, {})
        if not isinstance(self.entries, dict):
            self.entries = {}
        self.lock = threading.RLock()
        self.queue = collections.deque()
        self.active_id = None
        self.process = None
        self.thread = None
        self.stopping = False
        self.setup_process = None
        self.setup_error = ""
        # A process does not survive a server restart; never leave a phantom spinner.
        for entry in self.entries.values():
            job = self._job(entry)
            if job and job.get("status") in {"queued", "running"}:
                job.update(status="cancelled", stage="cancelled", message="La generación se interrumpió. Puedes volver a iniciarla.")
                write_json(self.jobs / (entry["job"] + ".json"), job)

    @property
    def python(self):
        return self.data / "ai-venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")

    def engine(self):
        with self.lock:
            if self.setup_process and self.setup_process.poll() is not None:
                if self.setup_process.returncode:
                    self.setup_error = "No se pudo preparar el motor. Revisa tu conexión y vuelve a intentarlo."
                self.setup_process = None
            marker = read_json(self.data / "subtitles-engine-ready.json", {})
            available = self.python.is_file() and marker.get("ready") is True
            external = read_json(self.data / "subtitle-install-state.json", {})
            installing = self.setup_process is not None or (external.get("status") == "installing" and process_alive(external.get("pid")))
            message = "Descargando y preparando los modelos locales. La primera vez puede tardar varios minutos."
            if installing:
                updates = [read_json(self.data / name, {}) for name in ("ai-setup.json", "translation-setup.json")]
                updates = [item for item in updates if item.get("status") == "running"]
                message = max(updates, key=lambda item: item.get("updated_at", 0)).get("message", message) if updates else external.get("message", message)
            return {"available": bool(available), "model": MODELS["high"], "installing": installing, "message": message if installing else ("Motor local listo. Salida en español." if available else "Prepara el motor local una vez para generar subtítulos en español."), "error": self.setup_error or (external.get("error", "") if external.get("status") == "error" else "")}

    def setup(self):
        with self.lock:
            engine = self.engine()
            if engine["available"] or engine["installing"]:
                return {"ok": True, **engine}
            self.setup_error = ""
            log = open(self.data / "subtitle-setup.log", "ab")
            try:
                self.setup_process = subprocess.Popen(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(self.root / "Instalar-subtitulos.ps1")], cwd=self.root, stdout=log, stderr=subprocess.STDOUT, creationflags=NO_WINDOW)
            finally:
                log.close()
            return {"ok": True, **self.engine()}

    def fingerprint(self, path):
        try:
            stat = Path(path).stat()
            return {"size": stat.st_size, "mtime": stat.st_mtime_ns}
        except OSError:
            return None

    def _job(self, entry):
        return read_json(self.jobs / (str(entry.get("job", "")) + ".json"), {})

    def state(self, media_id, path):
        with self.lock:
            entry = self.entries.get(media_id)
            base = {"status": "none", "progress": 0, "message": "Genera subtítulos en español desde el audio.", "error": "", "language": "es", "enabled": False, "version": ""}
            if not entry:
                return base
            if entry.get("source") != self.fingerprint(path):
                base["message"] = "El archivo cambió. Genera los subtítulos de nuevo."
                return base
            job = self._job(entry)
            status = job.get("status", "error")
            stage = job.get("stage", "")
            mapped = {"completed": "ready", "queued": "queued", "cancelled": "cancelled", "error": "error"}.get(status)
            if not mapped:
                mapped = {"loading_model": "loading", "transcribing": "transcribing", "translating": "translating", "writing": "translating"}.get(stage, "loading")
            if mapped == "ready" and not self.output(media_id, "vtt").is_file():
                mapped = "error"
            return {**base, "status": mapped, "progress": None if mapped == "loading" else job.get("progress", 0), "message": job.get("message") or "No se encuentra el resultado. Genera los subtítulos de nuevo.", "error": job.get("error", ""), "sourceLanguage": job.get("detected_language", entry.get("language")), "enabled": bool(entry.get("enabled", True)) and mapped == "ready", "version": entry["job"], "model": job.get("model", MODELS["high"]), "quality": entry.get("quality", "high"), "cueCount": job.get("cue_count", 0)}

    def output(self, media_id, format):
        entry = self.entries.get(media_id, {})
        return self.folder / (str(entry.get("job", "missing")) + "." + format)

    def generate(self, media, language="auto", quality="high", force=False):
        if language not in LANGUAGES or quality not in MODELS:
            raise ValueError("Elige un idioma del audio y una calidad válidos.")
        if not self.engine()["available"]:
            raise ValueError("Primero prepara el motor de subtítulos.")
        media_id, path = media["id"], media["path"]
        fingerprint = self.fingerprint(path)
        if not fingerprint:
            raise ValueError("El video ya no está disponible en la laptop.")
        with self.lock:
            previous = self.entries.get(media_id)
            if previous and previous.get("source") != fingerprint:
                # Keep the old job addressable until its worker has stopped.
                self._cancel_job(previous["job"])
            current = self.state(media_id, path)
            if current["status"] in {"queued", "loading", "transcribing", "translating"}:
                return current
            if current["status"] == "ready" and not force and self.entries[media_id].get("language") == language and self.entries[media_id].get("quality") == quality:
                return current
            job_id = secrets.token_hex(12)
            job = {"id": job_id, "media_id": media_id, "input": path, "output_vtt": str(self.folder / (job_id + ".vtt")), "output_srt": str(self.folder / (job_id + ".srt")), "language": language, "model": MODELS[quality], "task": "transcribe", "target_language": "es", "status": "queued", "stage": "queued", "progress": 0, "message": "En espera. El video puede seguir reproduciéndose.", "created": time.time()}
            write_json(self.jobs / (job_id + ".json"), job)
            self.entries[media_id] = {"job": job_id, "source": fingerprint, "language": language, "quality": quality, "enabled": True}
            write_json(self.manifest_path, self.entries)
            self.queue.append(job_id)
            if not self.thread or not self.thread.is_alive():
                self.thread = threading.Thread(target=self._run, daemon=True)
                self.thread.start()
            return self.state(media_id, path)

    def import_file(self, media, name, raw, ffmpeg):
        """Use an existing SRT or WebVTT file, so nothing has to be generated."""
        suffix = Path(name).suffix.lower()
        if suffix not in {".srt", ".vtt"}:
            raise ValueError("Elige un archivo de subtítulos .srt o .vtt.")
        if not ffmpeg:
            raise ValueError("Falta FFmpeg para leer los subtítulos. Ejecuta Instalar-requisitos.cmd.")
        for encoding in ("utf-8-sig", "utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "cp1252", "latin-1"):
            try:
                text = raw.decode(encoding)
                break
            except UnicodeError:
                continue
        fingerprint = self.fingerprint(media["path"])
        if not fingerprint:
            raise ValueError("El video ya no está disponible en la laptop.")
        job_id = secrets.token_hex(12)
        source = self.folder / (job_id + ".import" + suffix)
        outputs = [self.folder / (job_id + "." + kind) for kind in ("vtt", "srt")]
        try:
            source.write_text(text, encoding="utf-8")
            for output in outputs:
                subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(source), str(output)], capture_output=True, timeout=60, creationflags=NO_WINDOW)
            count = outputs[0].read_text(encoding="utf-8").count("-->") if all(x.is_file() for x in outputs) else 0
        finally:
            source.unlink(missing_ok=True)
        if not count:
            for output in outputs:
                output.unlink(missing_ok=True)
            raise ValueError("Ese archivo no contiene subtítulos legibles.")
        with self.lock:
            self.cancel(media["id"])
            write_json(self.jobs / (job_id + ".json"), {"id": job_id, "media_id": media["id"], "status": "completed", "stage": "completed", "progress": 100, "message": "Subtítulos incluidos con la película.", "detected_language": "es", "model": "archivo", "cue_count": count, "created": time.time()})
            self.entries[media["id"]] = {"job": job_id, "source": fingerprint, "language": "es", "quality": "high", "enabled": True}
            write_json(self.manifest_path, self.entries)
            return self.state(media["id"], media["path"])

    def _run(self):
        while True:
            with self.lock:
                if self.stopping or not self.queue:
                    self.active_id = None
                    self.thread = None
                    return
                job_id = self.queue.popleft()
                self.active_id = job_id
                job_path = self.jobs / (job_id + ".json")
                job = read_json(job_path, {})
                if job.get("status") == "cancelled":
                    continue
                job.update(status="running", stage="loading_model", progress=0, message="Cargando el modelo de reconocimiento de voz…")
                write_json(job_path, job)
                log = open(self.jobs / (job_id + ".log"), "ab")
                try:
                    self.process = subprocess.Popen([str(self.python), "-u", str(self.root / "subtitles_worker.py"), "--job-file", str(job_path)], cwd=self.root, stdout=log, stderr=subprocess.STDOUT, creationflags=NO_WINDOW)
                except OSError:
                    job.update(status="error", stage="error", error="No se pudo iniciar el motor local.", message="Prepara de nuevo el motor de subtítulos.")
                    write_json(job_path, job)
                    self.process = None
                finally:
                    log.close()
                process = self.process
            if process:
                process.wait()
                with self.lock:
                    job = read_json(job_path, {})
                    if job.get("status") not in {"completed", "cancelled", "error"}:
                        job.update(status="error", stage="error", error="El motor terminó antes de completar los subtítulos.", message="Vuelve a generar los subtítulos.")
                        write_json(job_path, job)
                    self.process = None

    def cancel(self, media_id):
        with self.lock:
            entry = self.entries.get(media_id)
            if not entry:
                return {"ok": True}
            self._cancel_job(entry["job"])
            return {"ok": True}

    def _cancel_job(self, job_id):
        """Stop a job while holding self.lock, even if its library entry changed."""
        job_path = self.jobs / (job_id + ".json")
        job = read_json(job_path, {})
        if self.active_id == job_id and self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=3)
        if job.get("status") in {"queued", "running"}:
            job.update(status="cancelled", stage="cancelled", message="Generación cancelada. Puedes volver a iniciarla.")
            write_json(job_path, job)

    def toggle(self, media_id, enabled):
        with self.lock:
            entry = self.entries.get(media_id)
            if not entry:
                raise ValueError("Genera primero los subtítulos de este video.")
            if not isinstance(enabled, bool):
                raise ValueError("Indica si quieres mostrar los subtítulos.")
            entry["enabled"] = enabled
            write_json(self.manifest_path, self.entries)
            return {"ok": True}

    def close(self):
        with self.lock:
            self.stopping = True
            for media_id in list(self.entries):
                self.cancel(media_id)
            if self.active_id:
                self._cancel_job(self.active_id)
