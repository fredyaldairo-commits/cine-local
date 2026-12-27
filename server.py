"""Cine Local: original video bytes from this computer to a paired LAN browser.

Python 3.10+, standard library only. No uploads, screen capture or transcoding.
"""
from __future__ import annotations

import argparse
import collections
import hmac
import ipaddress
import json
import math
import mimetypes
import os
import queue
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlsplit

# The Windows embeddable Python may omit the script directory from sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from subtitle_jobs import SubtitleManager

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
DATA = ROOT / ".data"
EXTENSIONS = {".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".mpeg", ".mpg", ".ts", ".m2ts", ".mts", ".wmv", ".ogv", ".3gp"}
MIME = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".ts": "video/mp2t", ".m2ts": "video/mp2t", ".mts": "video/mp2t"}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def atomic_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(path)


def lan_ips():
    primary = None
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            # Route lookup only: connect() sends no UDP packets.
            sock.connect(("192.0.2.1", 80))
            primary = sock.getsockname()[0]
    except OSError:
        pass
    candidates = [primary] if primary else []
    try:
        candidates += [row[4][0] for row in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    except OSError:
        pass
    networks = [ipaddress.ip_network(x) for x in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]
    result = []
    for value in candidates:
        if value not in result and any(ipaddress.ip_address(value) in net for net in networks):
            result.append(value)
    return result


def find_tool(name):
    found = shutil.which(name)
    if not found and os.name == "nt":
        # winget links its programs here; open windows do not see the new PATH yet.
        links = Path(os.environ.get("LOCALAPPDATA", "C:/")) / "Microsoft" / "WinGet" / "Links"
        found = next((str(x) for x in (links / (name + ".exe"), Path("C:/ffmpeg/bin") / (name + ".exe")) if x.is_file()), None)
    return found


# Audio that browsers can play. Anything else (AC3, DTS, TrueHD…) would be silent.
AUDIO_OK = {"aac", "mp3", "opus", "vorbis", "flac"}
VIDEO_COPY = {"h264", "hevc", "av1", "vp9"}
DIRECT = {"MP4", "M4V", "MOV", "WEBM"}
SPANISH = {"spa", "es", "esp"}
THEMES = {"logo", "neon", "oceano", "dorado", "rosa"}
JUNK = re.compile(r"\b(latino|castellano|español|espanol|subtitulad[ao]|dual|audio|hd|fullhd|uhd|4k|2160p|1080p|720p|480p|x26[45]|h\.?26[45]|hevc|aac|ac3|web-?dl|web-?rip|blu-?ray|br-?rip|dvd-?rip|hdrip)\b", re.I)


def guess_title(name):
    """Readable title and year from a file name such as 'Mi Peli (2024) Latino.mp4'."""
    text = re.sub(r"[._]+", " ", Path(name).stem)
    year = None
    match = re.search(r"[\[(]((?:19|20)\d{2})[\])]", text) or re.search(r"(?<=\s)((?:19|20)\d{2})(?=\s|$)", text)
    if match:
        year, text = int(match[1]), text[:match.start()]
    text = re.sub(r"\s+", " ", re.sub(r"[\[(]\s*[\])]", "", JUNK.sub("", text))).strip(" -")
    text = text or Path(name).stem
    return text[0].upper() + text[1:], year


def image_type(raw):
    if raw.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return ".webp"
    return None


def finite(value, default=0.0):
    try:
        result = float(value)
        return result if math.isfinite(result) else default
    except (TypeError, ValueError, OverflowError):
        return default


class App:
    def __init__(self, port=8787):
        DATA.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.picker_lock = threading.Lock()
        self.probe = find_tool("ffprobe")
        self.ffmpeg = find_tool("ffmpeg")
        self.posters = DATA / "posters"
        self.posters.mkdir(exist_ok=True)
        self.poster_queue = queue.Queue()
        self.play = DATA / "play"
        self.play.mkdir(exist_ok=True)
        self.media_queue = queue.Queue()
        self.media_process = None
        self.greeting = ""
        self.progress_saved = 0.0
        self.theme = "logo"
        self.port = port
        self.ips = lan_ips()
        self.library = collections.OrderedDict()
        self.receivers = {}
        self.current_id = None
        self.revision = 0
        self.commands = collections.deque(maxlen=256)
        self.playback = {"playing": False, "position": 0, "volume": 1, "revision": 0}
        self.subtitles = SubtitleManager(ROOT, DATA)
        try:
            settings = json.loads((DATA / "settings.json").read_text(encoding="utf-8"))
            self.code = settings["code"]
            self.theme = settings["theme"] if settings.get("theme") in THEMES else "logo"
            self.greeting = str(settings.get("greeting") or "")[:80]
            if not re.fullmatch(r"[A-HJ-NP-Z2-9]{8}", self.code):
                raise ValueError("code")
        except (OSError, ValueError, KeyError, TypeError):
            self.code = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(8))
            atomic_json(DATA / "settings.json", {"code": self.code})
        try:
            entries = json.loads((DATA / "library.json").read_text(encoding="utf-8"))
            for entry in entries:
                path = Path(entry["path"])
                if path.is_file() and path.suffix.lower() in EXTENSIONS and re.fullmatch(r"[a-f0-9]{24}", entry["id"]):
                    self.library[entry["id"]] = entry
        except (OSError, ValueError, KeyError, TypeError):
            pass
        # One-time checkpoint used when upgrading a running local server.
        try:
            restore = json.loads((DATA / "playback-restore.json").read_text(encoding="utf-8"))
            if restore.get("currentId") in self.library:
                self.current_id = restore["currentId"]
                previous = restore.get("playback", {})
                self.revision = max(0, int(previous.get("revision", 0))) + 1
                self.playback.update(playing=previous.get("playing") is True, position=max(0, finite(previous.get("position"))), volume=max(0, min(1, finite(previous.get("volume"), 1))), revision=self.revision)
            (DATA / "playback-restore.json").unlink(missing_ok=True)
        except (OSError, ValueError, KeyError, TypeError):
            pass

        for part in self.play.glob("*.part"):
            part.unlink(missing_ok=True)
        for entry in self.library.values():
            self.media_queue.put(entry["id"])
            if not (self.posters / (entry["id"] + ".jpg")).is_file():
                self.poster_queue.put(entry["id"])
        threading.Thread(target=self.poster_worker, daemon=True).start()
        threading.Thread(target=self.media_worker, daemon=True).start()

    def save_library(self):
        atomic_json(DATA / "library.json", list(self.library.values()))

    def poster_worker(self):
        """Take one frame per video as its cover. One at a time, in the background."""
        while True:
            media_id = self.poster_queue.get()
            try:
                with self.lock:
                    item = dict(self.library.get(media_id) or {})
                if not item or not self.ffmpeg or not item.get("videoCodec"):
                    continue
                output = self.posters / (media_id + ".jpg")
                moment = min((item.get("duration") or 0) * 0.12, 900)
                subprocess.run([self.ffmpeg, "-v", "error", "-y", "-ss", "%.2f" % moment, "-i", item["path"], "-map", "0:v:0", "-frames:v", "1", "-vf", "thumbnail=48,scale=960:-2", "-q:v", "4", str(output)], capture_output=True, timeout=60, creationflags=NO_WINDOW)
                if output.is_file() and output.stat().st_size:
                    with self.lock:
                        entry = self.library.get(media_id)
                        if entry is not None and not entry.get("poster"):
                            entry.update(poster=output.name, posterVersion=int(time.time()))
                            self.save_library()
            except (OSError, subprocess.SubprocessError) as exc:
                print("No se pudo crear una portada: %s" % type(exc).__name__, flush=True)

    def needs_copy(self, entry):
        """True when the browser could not play the sound or the container as it is."""
        if not self.ffmpeg or entry.get("videoCodec") not in VIDEO_COPY:
            return False
        audio = entry.get("audioCodec")
        return bool(audio and audio not in AUDIO_OK) or entry.get("container") not in DIRECT

    def preparing(self, entry):
        return self.needs_copy(entry) and not entry.get("playFile") and not entry.get("playError")

    def prepare_progress(self, entry):
        try:
            return min(99, int((self.play / (entry["id"] + ".part")).stat().st_size * 100 / entry["size"]))
        except (OSError, ZeroDivisionError):
            return 0

    def play_path(self, entry):
        copy = self.play / entry["playFile"] if entry.get("playFile") else None
        return copy if copy and copy.is_file() else Path(entry["path"])

    def media_worker(self):
        """Attach subtitles that come with a film and make its sound playable. One at a time."""
        while True:
            media_id = self.media_queue.get()
            with self.lock:
                entry = dict(self.library.get(media_id) or {})
            if not entry:
                continue
            for task in (self.find_subtitles, self.make_playable):
                try:
                    task(entry)
                except (OSError, ValueError, subprocess.SubprocessError) as exc:
                    print("No se pudo preparar un video: %s" % type(exc).__name__, flush=True)

    def streams(self, path):
        if not self.probe:
            return []
        probe = subprocess.run([self.probe, "-v", "error", "-show_entries", "stream=index,codec_type,codec_name,channels:stream_tags=language:stream_disposition=forced", "-of", "json", str(path)], capture_output=True, timeout=30, creationflags=NO_WINDOW)
        return json.loads(probe.stdout or b"{}").get("streams", [])

    def find_subtitles(self, entry):
        """Spanish subtitles next to the file (Peli.srt, Peli.es.srt) or inside it."""
        if not self.ffmpeg or entry.get("subtitlesChecked") or self.subtitles.state(entry["id"], entry["path"])["status"] != "none":
            return
        path, found = Path(entry["path"]), None
        for middle in (".es", ".spa", ""):
            for suffix in (".srt", ".vtt"):
                sidecar = path.with_name(path.stem + middle + suffix)
                if not found and sidecar.is_file() and sidecar.stat().st_size < 5 * 1024 * 1024:
                    found = (sidecar.name, sidecar.read_bytes())
        if not found:
            tracks = [x for x in self.streams(path) if x.get("codec_type") == "subtitle" and x.get("codec_name") in {"subrip", "ass", "ssa", "mov_text", "webvtt", "text"} and not x.get("disposition", {}).get("forced")]
            track = next((x for x in tracks if x.get("tags", {}).get("language", "").lower() in SPANISH), None)
            if track:
                result = subprocess.run([self.ffmpeg, "-v", "error", "-i", str(path), "-map", "0:%d" % track["index"], "-f", "srt", "pipe:1"], capture_output=True, timeout=900, creationflags=NO_WINDOW)
                found = ("incluidos.srt", result.stdout) if result.stdout else None
        with self.lock:
            if entry["id"] not in self.library:
                return
            # The user may have started or loaded others meanwhile; theirs win.
            free = self.subtitles.state(entry["id"], entry["path"])["status"] == "none"
            self.library[entry["id"]]["subtitlesChecked"] = True
            self.save_library()
        if found and free:
            self.subtitles.import_file(entry, *found, self.ffmpeg)

    def make_playable(self, entry):
        """Lossless repackaging: the picture is copied bit by bit; only silent sound is converted."""
        if not self.preparing(entry):
            return
        source, output = Path(entry["path"]), self.play / (entry["id"] + ".mp4")
        partial, error = output.with_suffix(".part"), ""
        audio = [x for x in self.streams(source) if x.get("codec_type") == "audio"]
        track = next((x for x in audio if x.get("tags", {}).get("language", "").lower() in SPANISH), audio[0] if audio else None)
        command = [self.ffmpeg, "-v", "error", "-y", "-i", str(source), "-map", "0:v:0", "-c:v", "copy"]
        if entry["videoCodec"] == "hevc":
            command += ["-tag:v", "hvc1"]
        if track:
            command += ["-map", "0:%d" % track["index"]]
            command += ["-c:a", "copy"] if track.get("codec_name") in {"aac", "mp3"} else ["-c:a", "aac", "-aac_coder", "fast", "-b:a", "640k" if (track.get("channels") or 2) > 2 else "320k"]
        if shutil.disk_usage(self.play).free < source.stat().st_size * 1.05 + 1024**3:
            error = "No hay espacio en el disco para preparar el sonido de esta película."
        else:
            self.media_process = subprocess.Popen(command + ["-movflags", "+faststart", "-f", "mp4", str(partial)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
            if self.media_process.wait() or not partial.is_file():
                error = "No se pudo preparar el sonido. Se usará el archivo original."
            self.media_process = None
        with self.lock:
            current = self.library.get(entry["id"])
            if current is None or error:
                partial.unlink(missing_ok=True)
            else:
                partial.replace(output)
            if current is not None:
                current.update({"playError": error} if error else {"playFile": output.name})
                self.save_library()

    def export(self, media_id):
        """Save the film with its Spanish subtitles inside, without recompressing it."""
        with self.lock:
            entry = dict(self.library.get(media_id) or {})
        if not entry:
            raise ValueError("Video no encontrado.")
        if self.preparing(entry):
            raise ValueError("Espera a que termine de prepararse el sonido.")
        if self.subtitles.state(media_id, entry["path"])["status"] != "ready":
            raise ValueError("Primero crea o carga los subtítulos.")
        if not self.ffmpeg:
            raise ValueError("Falta FFmpeg. Ejecuta Instalar-requisitos.cmd.")
        source, public = self.play_path(entry), self.public_media(entry)
        folder = Path.home() / "Downloads" / "Cine Local"
        folder.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(folder).free < source.stat().st_size * 1.05 + 1024**3:
            raise ValueError("No hay espacio suficiente en el disco.")
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', " ", public["title"]).strip(" .")[:120] or "Película"
        name = re.sub(r"\s+", " ", name) + (" (%s)" % public["year"] if public["year"] else "") + " - con subtítulos"
        mp4 = entry.get("videoCodec") in VIDEO_COPY
        suffix = ".mp4" if mp4 else ".mkv"
        target = next(x for x in (folder / (name + tail + suffix) for tail in ["", *(" %d" % n for n in range(2, 1000))]) if not x.exists())
        partial = folder / (secrets.token_hex(6) + ".part")
        command = [self.ffmpeg, "-v", "error", "-y", "-i", str(source), "-i", str(self.subtitles.output(media_id, "srt")), "-map", "0:v:0", "-map", "0:a?", "-map", "1:0", "-c", "copy", "-c:s", "mov_text" if mp4 else "srt", "-metadata:s:s:0", "language=spa", "-disposition:s:0", "default"]
        command += ["-movflags", "+faststart", "-f", "mp4"] if mp4 else ["-f", "matroska"]
        try:
            if subprocess.run(command + [str(partial)], capture_output=True, creationflags=NO_WINDOW).returncode:
                raise ValueError("No se pudo guardar la película con subtítulos.")
            partial.rename(target)
        finally:
            partial.unlink(missing_ok=True)
        return {"ok": True, "file": target.name, "folder": str(folder)}

    def set_poster(self, media_id, raw):
        suffix = image_type(raw)
        if not suffix:
            raise ValueError("La portada debe ser una imagen JPG, PNG o WebP.")
        with self.lock:
            entry = self.library.get(media_id)
            if not entry:
                raise ValueError("Video no encontrado.")
            name = media_id + "-propia" + suffix
            (self.posters / name).write_bytes(raw)
            entry.update(poster=name, posterVersion=int(time.time() * 1000))
            self.save_library()
            return self.public_media(entry)

    def set_meta(self, body):
        with self.lock:
            entry = self.library.get(body.get("id"))
            if not entry:
                raise ValueError("Video no encontrado.")
            changes = {}
            for key, limit in (("title", 160), ("genre", 40), ("synopsis", 1000)):
                if key in body:
                    changes[key] = str(body[key] or "").strip()[:limit]
            if "title" in changes and not changes["title"]:
                raise ValueError("Escribe un título.")
            if "year" in body:
                year = None
                if body["year"] not in (None, ""):
                    year = int(finite(body["year"]))
                    if not 1880 <= year <= 2100:
                        raise ValueError("Revisa el año.")
                changes["year"] = year
            if "favorite" in body:
                changes["favorite"] = body["favorite"] is True
            entry.update(changes)
            self.save_library()
            return self.public_media(entry)

    def set_theme(self, theme):
        if theme not in THEMES:
            raise ValueError("Color desconocido.")
        with self.lock:
            self.theme = theme
            self.save_settings()
        return {"ok": True, "theme": theme}

    def set_greeting(self, value):
        with self.lock:
            self.greeting = re.sub(r"\s+", " ", str(value or "")).strip()[:80]
            self.save_settings()
        return {"ok": True, "greeting": self.greeting}

    def save_settings(self):
        atomic_json(DATA / "settings.json", {"code": self.code, "theme": self.theme, "greeting": self.greeting})

    def start(self, media_id, resume=False):
        """Load and play in one step, optionally from the saved position."""
        with self.lock:
            entry = self.library.get(media_id)
            if not entry:
                raise ValueError("El video ya no está en la biblioteca.")
            if not Path(entry["path"]).is_file():
                raise ValueError("El archivo fue movido o eliminado de la laptop.")
            if self.preparing(entry):
                raise ValueError("Se está preparando el sonido de esta película. Espera un momento.")
            if resume and media_id == self.current_id and self.playback["position"] > 1:
                return self.command("play")
            self.current_id = media_id
            self.command("load")
            if resume and finite(entry.get("progress")) > 5:
                self.command("seek", entry["progress"])
            return self.command("play")

    def save_progress(self, position, duration, media_id=None, force=False):
        entry = self.library.get(media_id or self.current_id)
        if entry is None or position <= 0:
            return
        total = finite(entry.get("duration")) or duration
        finished = total > 0 and position >= total * 0.95
        entry.update(progress=0 if finished else round(position, 1), lastWatched=int(time.time()))
        if finished:
            entry["watched"] = True
        if force or time.time() - self.progress_saved > 10:
            self.progress_saved = time.time()
            self.save_library()

    def catalog(self):
        with self.lock:
            keys = ("id", "title", "year", "genre", "synopsis", "favorite", "duration", "height", "progress", "lastWatched", "watched", "damaged")
            result = []
            for entry in self.library.values():
                media = self.public_media(entry)
                item = {key: media.get(key) for key in keys}
                item["poster"] = "/poster/%s?token=%s&v=%s" % (entry["id"], self.code, entry.get("posterVersion", 0)) if entry.get("poster") else None
                item["frame"] = "/poster/%s?frame=1&token=%s" % (entry["id"], self.code) if media["frame"] else None
                result.append(item)
            return {"library": result, "theme": self.theme}

    @property
    def local_url(self):
        return "http://127.0.0.1:%d" % self.port

    def server_info(self):
        return {"urls": ["http://%s:%d/tv/%s" % (ip, self.port, self.code) for ip in self.ips], "localUrl": self.local_url, "code": self.code, "port": self.port, "ffprobeAvailable": bool(self.probe), "subtitles": self.subtitles.engine()}

    def public_media(self, item):
        title, year = guess_title(item["name"])
        # Without a readable video stream the file is incomplete, damaged or not a video.
        extra = {"title": item.get("title") or title, "year": item["year"] if "year" in item else year, "damaged": bool(self.probe) and not item.get("videoCodec"), "frame": (self.posters / (item["id"] + ".jpg")).is_file(), "preparing": self.preparing(item)}
        extra["converted"] = bool(item.get("playFile")) and item.get("audioCodec") not in {"aac", "mp3", None}
        if extra["preparing"]:
            extra["prepareProgress"] = self.prepare_progress(item)
        return {**{key: value for key, value in item.items() if key not in {"path", "playFile"}}, **extra, "subtitles": self.subtitles.state(item["id"], item["path"])}

    def state(self):
        with self.lock:
            now = time.time()
            receivers = []
            for receiver in self.receivers.values():
                if now - receiver["lastSeen"] < 12:
                    receivers.append(dict(receiver))
            return {"server": self.server_info(), "library": [self.public_media(x) for x in self.library.values()], "currentId": self.current_id, "playback": dict(self.playback), "receivers": receivers, "revision": self.revision, "theme": self.theme, "greeting": self.greeting}

    def add_files(self, paths):
        added, skipped = [], []
        for filename in paths[:100]:
            try:
                path = Path(str(filename).strip().strip('"')).expanduser()
                if not path.is_absolute():
                    raise ValueError("Usa la ruta completa del archivo.")
                path = path.resolve(strict=True)
                if not path.is_file() or path.suffix.lower() not in EXTENSIONS:
                    raise ValueError("Elige un archivo de video compatible.")
                with self.lock:
                    existing = next((x for x in self.library.values() if os.path.normcase(x["path"]) == os.path.normcase(str(path))), None)
                if existing:
                    added.append(self.public_media(existing))
                    continue
                entry = {"id": secrets.token_hex(12), "path": str(path), "name": path.name, "size": path.stat().st_size, "mime": MIME.get(path.suffix.lower(), mimetypes.guess_type(str(path))[0] or "application/octet-stream"), "width": None, "height": None, "duration": None, "videoCodec": None, "audioCodec": None, "container": path.suffix[1:].upper()}
                if self.probe:
                    try:
                        probe = subprocess.run([self.probe, "-v", "error", "-show_entries", "format=duration,format_name:stream=codec_type,codec_name,width,height,duration", "-of", "json", str(path)], capture_output=True, timeout=15, creationflags=NO_WINDOW)
                        details = json.loads(probe.stdout)
                        video = next((x for x in details.get("streams", []) if x.get("codec_type") == "video"), {})
                        audio = next((x for x in details.get("streams", []) if x.get("codec_type") == "audio"), {})
                        entry.update(width=video.get("width"), height=video.get("height"), videoCodec=video.get("codec_name"), audioCodec=audio.get("codec_name"), duration=finite(details.get("format", {}).get("duration") or video.get("duration")) or None)
                    except (OSError, ValueError, subprocess.SubprocessError):
                        pass
                with self.lock:
                    # The picker and a manual path may finish concurrently.
                    existing = next((x for x in self.library.values() if os.path.normcase(x["path"]) == os.path.normcase(str(path))), None)
                    if existing:
                        entry = existing
                    else:
                        self.library[entry["id"]] = entry
                        self.revision += 1
                    atomic_json(DATA / "library.json", list(self.library.values()))
                self.poster_queue.put(entry["id"])
                self.media_queue.put(entry["id"])
                added.append(self.public_media(entry))
            except (OSError, ValueError) as exc:
                skipped.append({"name": Path(str(filename)).name, "error": str(exc)})
        return {"added": added, "skipped": skipped, "cancelled": not paths}

    def command(self, action, value=None):
        with self.lock:
            if action not in {"play", "pause", "seek", "volume", "stop", "load"}:
                raise ValueError("Acción desconocida.")
            if not self.current_id and action not in {"stop", "volume", "load"}:
                raise ValueError("Elige primero un video.")
            if action == "play":
                self.playback["playing"] = True
            elif action in {"pause", "stop", "load"}:
                self.playback["playing"] = False
            if action in {"stop", "load"}:
                self.playback["position"] = 0
            if action == "seek":
                position = max(0, finite(value))
                duration = self.library.get(self.current_id, {}).get("duration")
                self.playback["position"] = min(position, duration) if duration else position
                value = self.playback["position"]
            if action == "volume":
                self.playback["volume"] = max(0, min(1, finite(value, 1)))
                value = self.playback["volume"]
            self.revision += 1
            self.playback["revision"] = self.revision
            item = {"id": self.revision, "action": action, "mediaId": self.current_id, "position": self.playback["position"], "playing": self.playback["playing"]}
            if value is not None:
                item["value"] = value
            self.commands.append(item)
            return {"ok": True, "playback": dict(self.playback), "revision": self.revision}

    def receiver_state(self, after):
        with self.lock:
            current = self.library.get(self.current_id)
            if current:
                current = self.public_media(current)
                current["url"] = "/media/%s?token=%s" % (current["id"], self.code)
                if current["subtitles"]["status"] == "ready":
                    current["subtitles"]["url"] = "/subtitles/%s.vtt?token=%s&v=%s" % (current["id"], self.code, current["subtitles"]["version"])
            commands = [x for x in self.commands if x["id"] > after]
            return {"current": current, "playback": dict(self.playback), "commands": commands, "command": commands[-1] if commands else None, "server": {"code": self.code}, "revision": self.revision, "theme": self.theme, "greeting": self.greeting}

    def heartbeat(self, body, is_local=False):
        receiver_id = str(body.get("id", ""))
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", receiver_id):
            raise ValueError("Identificador de televisor inválido.")
        with self.lock:
            now = time.time()
            self.receivers = {key: value for key, value in self.receivers.items() if now - value["lastSeen"] < 60}
            if receiver_id not in self.receivers and len(self.receivers) >= 12:
                raise ValueError("Hay demasiados receptores conectados.")
            status = {"id": receiver_id, "lastSeen": now, "name": str(body.get("name") or "Televisor LG")[:80], "active": body.get("active") is True, "playing": body.get("playing") is True, "position": max(0, finite(body.get("position"))), "duration": max(0, finite(body.get("duration"))), "width": max(0, min(32768, int(finite(body.get("width"))))), "height": max(0, min(32768, int(finite(body.get("height"))))), "error": str(body.get("error") or "")[:400], "mediaId": body.get("mediaId"), "buffering": body.get("buffering") is True, "volume": max(0, min(1, finite(body.get("volume"), 1)))}
            self.receivers[receiver_id] = status
            status["isLocal"] = is_local
            # Never let an old video or an acknowledgement in flight undo a new command.
            acknowledged = int(finite(body.get("appliedRevision"), -1))
            if status["active"] and status["mediaId"] == self.current_id and acknowledged == self.playback["revision"]:
                self.playback.update(position=status["position"], playing=status["playing"], volume=status["volume"])
                if status["playing"]:
                    self.save_progress(status["position"], status["duration"])
            return {"ok": True}


class Handler(BaseHTTPRequestHandler):
    server_version = "CineLocal/1.0"
    protocol_version = "HTTP/1.1"

    def handle(self):
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
            pass

    @property
    def app(self):
        return self.server.app

    def log_message(self, fmt, *args):
        # Avoid logging pairing tokens and local filenames.
        if args and len(args) > 1 and str(args[1]).startswith(("4", "5")):
            print("HTTP %s from %s" % (args[1], self.client_address[0]), flush=True)

    def json(self, data, status=200):
        raw = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def valid_host(self):
        try:
            parsed = urlsplit("http://" + self.headers.get("Host", ""))
            host = parsed.hostname
            return host in {"localhost", "127.0.0.1", *self.app.ips} and parsed.port in {None, self.app.port}
        except ValueError:
            return False

    def local(self):
        return ipaddress.ip_address(self.client_address[0]).is_loopback

    def authorized(self, query):
        return hmac.compare_digest(str(query.get("token", [""])[0]), self.app.code)

    def read_body(self):
        if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
            raise ValueError("Se requiere JSON.")
        origin = self.headers.get("Origin")
        if origin and origin != "http://" + self.headers.get("Host", ""):
            raise ValueError("Origen de solicitud no permitido.")
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size <= 16384:
            raise ValueError("Solicitud inválida.")
        value = json.loads(self.rfile.read(size))
        if not isinstance(value, dict):
            raise ValueError("Solicitud inválida.")
        return value

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.valid_host():
            return self.json({"error": "Host no permitido."}, 403)
        parsed = urlsplit(self.path)
        path, query = parsed.path, parse_qs(parsed.query)
        if path == "/api/health":
            return self.json({"app": "cine-local", "port": self.app.port, "ok": True})
        if path == "/api/state":
            return self.json(self.app.state()) if self.local() else self.json({"error": "El control se abre en localhost, en la laptop."}, 403)
        if path == "/api/receiver":
            if not self.authorized(query):
                return self.json({"error": "Código de televisor incorrecto."}, 403)
            after = int(finite(query.get("after", ["0"])[0]))
            return self.json(self.app.receiver_state(after))
        if path == "/api/catalog":
            if not self.authorized(query):
                return self.json({"error": "Código de televisor incorrecto."}, 403)
            return self.json(self.app.catalog())
        if path.startswith("/poster/"):
            if not self.local() and not self.authorized(query):
                return self.json({"error": "Código de televisor incorrecto."}, 403)
            return self.poster(path.removeprefix("/poster/"), "frame" in query)
        if path.startswith("/media/"):
            if not self.authorized(query):
                return self.json({"error": "Código de televisor incorrecto."}, 403)
            return self.media(path.removeprefix("/media/"))
        if path.startswith("/subtitles/"):
            if not self.authorized(query):
                return self.json({"error": "Código de televisor incorrecto."}, 403)
            match = re.fullmatch(r"/subtitles/([a-f0-9]{24})\.vtt", path)
            if not match:
                return self.json({"error": "Subtítulos no encontrados."}, 404)
            return self.subtitle_file(match[1], "vtt")
        if path == "/api/subtitles/download":
            if not self.local():
                return self.json({"error": "Descarga los subtítulos desde la laptop."}, 403)
            format = query.get("format", ["srt"])[0]
            if format not in {"srt", "vtt"}:
                return self.json({"error": "Formato de subtítulos inválido."}, 400)
            return self.subtitle_file(query.get("id", [""])[0], format, download=True)
        if path.startswith("/tv/"):
            if not hmac.compare_digest(path[4:].rstrip("/"), self.app.code):
                return self.json({"error": "Revisa el enlace del televisor en la laptop."}, 404)
            return self.static("tv.html")
        if path in {"/", "/index.html"}:
            if not self.local():
                return self.json({"error": "Abre el enlace completo del televisor que aparece en Cine Local, en la laptop."}, 403)
            return self.static("index.html")
        if path in {"/app.js", "/styles.css", "/tv.js", "/tv.css"}:
            return self.static(path[1:])
        if path == "/manifest.webmanifest" or re.fullmatch(r"/marca/[a-z0-9-]+\.png", path):
            return self.static(path[1:])
        if re.fullmatch(r"/catalogo/[a-z0-9-]+\.(js|css|woff2?)", path):
            return self.static(path[1:])
        if path == "/favicon.ico":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        return self.json({"error": "Página no encontrada."}, 404)

    def static(self, name):
        try:
            raw = (WEB / name).read_bytes()
        except OSError:
            return self.json({"error": "No se encuentra la interfaz."}, 404)
        self.send_response(200)
        content_type = {".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".webmanifest": "application/manifest+json"}.get(Path(name).suffix, "application/octet-stream")
        self.send_header("Content-Type", content_type + ("; charset=utf-8" if Path(name).suffix in {".html", ".js", ".css", ".svg"} else ""))
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def poster(self, media_id, frame=False):
        with self.app.lock:
            entry = self.app.library.get(media_id) or {}
            name = entry["id"] + ".jpg" if frame and entry else entry.get("poster")
        try:
            raw = (self.app.posters / Path(name).name).read_bytes() if name else b""
        except OSError:
            raw = b""
        if not raw:
            return self.json({"error": "Este video no tiene portada."}, 404)
        self.send_response(200)
        self.send_header("Content-Type", {".png": "image/png", ".webp": "image/webp"}.get(Path(name).suffix, "image/jpeg"))
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "private, max-age=86400")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def media(self, media_id):
        with self.app.lock:
            item = self.app.library.get(media_id)
            item = dict(item) if item else None
        if not item:
            return self.json({"error": "Este video ya no está en la biblioteca. Vuelve a subirlo desde el panel."}, 404)
        try:
            path = self.app.play_path(item)
            source = open(path, "rb")
        except OSError:
            return self.json({"error": "El archivo fue movido o eliminado de la laptop."}, 404)
        with source:
            size = os.fstat(source.fileno()).st_size
            start, end, status = 0, size - 1, 200
            requested = self.headers.get("Range")
            if requested:
                match = re.fullmatch(r"bytes=(\d*)-(\d*)", requested.strip())
                if match and (match[1] or match[2]) and size:
                    if match[1]:
                        start = int(match[1])
                        end = min(int(match[2]), size - 1) if match[2] else size - 1
                    else:
                        suffix = int(match[2])
                        start = max(0, size - suffix)
                    if start > end or start >= size or (not match[1] and not int(match[2])):
                        match = None
                else:
                    match = None
                if match is None:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */%d" % size)
                    self.send_header("Content-Length", "0")
                    self.send_header("Accept-Ranges", "bytes")
                    self.end_headers()
                    return
                status = 206
            length = max(0, end - start + 1)
            self.send_response(status)
            self.send_header("Content-Type", "video/mp4" if path.parent == self.app.play else item["mime"])
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Content-Disposition", "inline; filename*=UTF-8''" + quote(item["name"]))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            if status == 206:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
            self.end_headers()
            if self.command == "HEAD":
                return
            source.seek(start)
            remaining = length
            try:
                while remaining:
                    chunk = source.read(min(256 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
                pass

    def subtitle_file(self, media_id, format, download=False):
        with self.app.lock:
            media = self.app.library.get(media_id)
            if not media or self.app.subtitles.state(media_id, media["path"])["status"] != "ready":
                return self.json({"error": "Los subtítulos todavía no están listos."}, 404)
            source = self.app.subtitles.output(media_id, format)
            name = Path(media["name"]).stem + ".es." + format
        try:
            raw = source.read_bytes()
        except OSError:
            return self.json({"error": "No se encuentra el archivo de subtítulos."}, 404)
        self.send_response(200)
        self.send_header("Content-Type", "text/vtt; charset=utf-8" if format == "vtt" else "application/x-subrip; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if download:
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + quote(name))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def do_POST(self):
        if not self.valid_host():
            return self.json({"error": "Host no permitido."}, 403)
        parsed = urlsplit(self.path)
        path, query = parsed.path, parse_qs(parsed.query)
        from_tv = path in {"/api/receiver", "/api/receiver/start"}
        if not from_tv and not self.local():
            return self.json({"error": "Solo la laptop puede controlar y elegir archivos."}, 403)
        if from_tv and not self.authorized(query):
            return self.json({"error": "Código de televisor incorrecto."}, 403)
        try:
            if path == "/api/upload":
                return self.upload_video(query)
            if path == "/api/poster":
                origin = self.headers.get("Origin")
                if origin and origin != "http://" + self.headers.get("Host", ""):
                    raise ValueError("Origen de solicitud no permitido.")
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 12 * 1024 * 1024:
                    self.close_connection = True
                    raise ValueError("La imagen debe pesar menos de 12 MB.")
                return self.json({"ok": True, "media": self.app.set_poster(query.get("id", [""])[0], self.rfile.read(size))})
            if path == "/api/subtitles/import":
                origin = self.headers.get("Origin")
                if origin and origin != "http://" + self.headers.get("Host", ""):
                    raise ValueError("Origen de solicitud no permitido.")
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 5 * 1024 * 1024:
                    self.close_connection = True
                    raise ValueError("El archivo de subtítulos debe pesar menos de 5 MB.")
                raw = self.rfile.read(size)
                with self.app.lock:
                    media = dict(self.app.library.get(query.get("id", [""])[0]) or {})
                if not media:
                    raise ValueError("Elige un video de tu biblioteca.")
                return self.json({"ok": True, "subtitles": self.app.subtitles.import_file(media, query.get("name", [""])[0], raw, self.app.ffmpeg)})
            body = self.read_body()
            if path == "/api/receiver":
                return self.json(self.app.heartbeat(body, self.local() or self.client_address[0] in self.app.ips))
            if path in {"/api/start", "/api/receiver/start"}:
                return self.json(self.app.start(body.get("id"), body.get("resume") is True))
            if path == "/api/progress":
                # Position of a film played on the laptop itself, not on the TV.
                with self.app.lock:
                    if body.get("id") not in self.app.library:
                        raise ValueError("El video ya no está en la biblioteca.")
                    self.app.save_progress(finite(body.get("position")), finite(body.get("duration")), body["id"], body.get("final") is True)
                return self.json({"ok": True})
            if path == "/api/meta":
                return self.json({"ok": True, "media": self.app.set_meta(body)})
            if path == "/api/greeting":
                return self.json(self.app.set_greeting(body.get("greeting")))
            if path == "/api/export":
                return self.json(self.app.export(body.get("id")))
            if path == "/api/theme":
                return self.json(self.app.set_theme(body.get("theme")))
            if path == "/api/subtitles/setup":
                return self.json(self.app.subtitles.setup())
            if path in {"/api/subtitles/generate", "/api/subtitles/toggle", "/api/subtitles/cancel"}:
                with self.app.lock:
                    media = self.app.library.get(body.get("id"))
                    if not media:
                        raise ValueError("Elige un video de tu biblioteca.")
                    media = dict(media)
                if path.endswith("/generate"):
                    state = self.app.subtitles.generate(media, body.get("language", "auto"), body.get("quality", "high"), body.get("force") is True)
                    return self.json({"ok": True, "subtitles": state})
                if path.endswith("/toggle"):
                    return self.json(self.app.subtitles.toggle(media["id"], body.get("enabled")))
                return self.json(self.app.subtitles.cancel(media["id"]))
            if path == "/api/add":
                filename = body.get("path")
                if not isinstance(filename, str) or not filename.strip():
                    raise ValueError("Indica la ruta del video.")
                result = self.app.add_files([filename])
                if not result["added"]:
                    raise ValueError(result["skipped"][0]["error"])
                return self.json(result)
            if path == "/api/select":
                if not self.app.picker_lock.acquire(blocking=False):
                    return self.json({"error": "Ya hay una ventana para elegir videos abierta."}, 409)
                try:
                    selected = subprocess.run([sys.executable, str(ROOT / "server.py"), "--pick"], capture_output=True, timeout=600, creationflags=NO_WINDOW)
                    if selected.returncode:
                        raise ValueError("No se pudo abrir el selector. Usa la opción de escribir la ruta del archivo.")
                    paths = json.loads(selected.stdout.decode("utf-8"))
                    return self.json(self.app.add_files(paths))
                finally:
                    self.app.picker_lock.release()
            if path == "/api/load":
                with self.app.lock:
                    media_id = body.get("id")
                    if media_id not in self.app.library:
                        raise ValueError("El video ya no está en la biblioteca. Vuelve a subirlo desde el panel.")
                    if not Path(self.app.library[media_id]["path"]).is_file():
                        raise ValueError("El archivo fue movido o eliminado de la laptop.")
                    self.app.current_id = media_id
                    return self.json(self.app.command("load"))
            if path == "/api/command":
                return self.json(self.app.command(body.get("action"), body.get("value")))
            if path == "/api/remove":
                with self.app.lock:
                    media_id = body.get("id")
                    if media_id not in self.app.library:
                        raise ValueError("Video no encontrado.")
                    if media_id == self.app.current_id:
                        self.app.current_id = None
                        self.app.command("stop")
                    self.app.subtitles.cancel(media_id)
                    copy = self.app.library[media_id].get("playFile")
                    del self.app.library[media_id]
                    if copy:
                        try:
                            (self.app.play / copy).unlink(missing_ok=True)
                        except OSError:
                            pass  # Still open in a player; harmless leftover.
                    self.app.revision += 1
                    atomic_json(DATA / "library.json", list(self.app.library.values()))
                return self.json({"ok": True})
            if path == "/api/shutdown":
                self.json({"ok": True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            return self.json({"error": "Acción no encontrada."}, 404)
        except (ValueError, TypeError, OSError, subprocess.SubprocessError) as exc:
            return self.json({"error": str(exc)[:300]}, 400)

    def upload_video(self, query):
        origin = self.headers.get("Origin")
        if origin and origin != "http://" + self.headers.get("Host", ""):
            return self.json({"error": "Origen de subida no permitido."}, 403)
        raw_name = query.get("name", [""])[0].replace("\\", "/")
        name = Path(raw_name).name.strip()
        if not name or name in {".", ".."} or "\x00" in name:
            return self.json({"error": "El nombre del archivo no es válido."}, 400)
        if Path(name).suffix.lower() not in EXTENSIONS:
            return self.json({"error": "Formato no admitido. Elige un archivo de video compatible."}, 400)
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            size = 0
        if size <= 0:
            return self.json({"error": "El archivo está vacío o la solicitud no incluye su tamaño."}, 400)
        if size > 100 * 1024**3:
            return self.json({"error": "El archivo supera el límite de 100 GB."}, 413)

        upload_dir = DATA / "uploads"
        upload_dir.mkdir(parents=True, exist_ok=True)
        stored = upload_dir / (secrets.token_hex(16) + Path(name).suffix.lower())
        temporary = stored.with_suffix(stored.suffix + ".part")
        remaining = size
        try:
            with temporary.open("wb") as output:
                while remaining:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError("La subida se interrumpió antes de terminar. Inténtalo otra vez.")
                    output.write(chunk)
                    remaining -= len(chunk)
            temporary.replace(stored)
            # Keep the user's original filename in the library while storing a collision-safe copy.
            result = self.app.add_files([str(stored)])
            if not result["added"]:
                raise ValueError(result["skipped"][0]["error"])
            item = result["added"][0]
            with self.app.lock:
                entry = self.app.library[item["id"]]
                entry["name"] = name
                entry["mime"] = MIME.get(Path(name).suffix.lower(), mimetypes.guess_type(name)[0] or "application/octet-stream")
                atomic_json(DATA / "library.json", list(self.app.library.values()))
            return self.json({"ok": True, "added": [self.app.public_media(entry)]})
        except (OSError, ValueError, TypeError) as exc:
            temporary.unlink(missing_ok=True)
            stored.unlink(missing_ok=True)
            return self.json({"error": str(exc)[:300]}, 400)


def pick_files():
    import tkinter as tk
    from tkinter import filedialog
    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        paths = filedialog.askopenfilenames(parent=root, title="Cine Local · Elige tus videos originales", filetypes=[("Videos", "*.mp4 *.m4v *.mov *.webm *.mkv *.avi *.mpeg *.mpg *.ts *.m2ts *.mts *.wmv *.ogv *.3gp"), ("Todos los archivos", "*.*")])
        sys.stdout.buffer.write(json.dumps(list(paths), ensure_ascii=False).encode("utf-8"))
        sys.stdout.buffer.flush()
    finally:
        root.destroy()


def prevent_sleep_while_playing(app, stopped):
    """Keep the Windows system awake during active playback; let the display sleep."""
    if os.name != "nt":
        return
    import ctypes
    set_execution_state = ctypes.windll.kernel32.SetThreadExecutionState
    keeping_awake = False
    try:
        while not stopped.wait(3):
            with app.lock:
                now = time.time()
                needed = any(item["active"] and (item["playing"] or item["buffering"]) and now - item["lastSeen"] < 15 for item in app.receivers.values())
            if needed != keeping_awake:
                set_execution_state(0x80000001 if needed else 0x80000000)
                keeping_awake = needed
    finally:
        set_execution_state(0x80000000)


def main():
    parser = argparse.ArgumentParser(description="Cine Local · Video original en tu LG por red local")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--pick", action="store_true")
    args = parser.parse_args()
    if args.pick:
        pick_files()
        return
    app = App(args.port)
    server = None
    for port in range(args.port, min(args.port + 11, 65536)):
        try:
            server = ThreadingHTTPServer((args.host, port), Handler)
            app.port = port
            break
        except OSError:
            continue
    if server is None:
        raise SystemExit("No hay un puerto libre. Cierra la otra instancia o usa --port 8800.")
    server.daemon_threads = True
    server.app = app
    runtime = {"app": "cine-local", "pid": os.getpid(), **app.server_info()}
    atomic_json(DATA / "runtime.json", runtime)
    print("Cine Local listo: " + app.local_url, flush=True)
    print("Abre el panel local para ver el enlace del televisor.", flush=True)
    power_stopped = threading.Event()
    power_thread = threading.Thread(target=prevent_sleep_while_playing, args=(app, power_stopped), daemon=True)
    power_thread.start()
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        app.subtitles.close()
        if app.media_process:
            app.media_process.terminate()
        power_stopped.set()
        power_thread.join(timeout=1)
        server.server_close()
        try:
            saved = json.loads((DATA / "runtime.json").read_text(encoding="utf-8"))
            if saved.get("pid") == os.getpid():
                (DATA / "runtime.json").unlink(missing_ok=True)
        except (OSError, ValueError):
            pass


if __name__ == "__main__":
    main()
