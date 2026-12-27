"""Crea docs/ (la versión en línea) a partir de web/, sin cambiar el diseño."""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent
WEB, OUT = ROOT / "web", ROOT / "docs"


def change(text, old, new, count=1):
    if text.count(old) != count:
        raise SystemExit("La interfaz cambió; revisa: " + old)
    return text.replace(old, new)


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    shutil.copytree(WEB, OUT, ignore=shutil.ignore_patterns("tv.*", "original.png"))
    shutil.copy(ROOT / "web-online" / "local.js", OUT / "local.js")
    (OUT / ".nojekyll").write_text("")
    page = (OUT / "index.html").read_text(encoding="utf-8")
    page = page.replace('href="/', 'href="./').replace('src="/', 'src="./')
    page = change(page, "</body>", '  <script src="./local.js"></script>\n</body>')
    (OUT / "index.html").write_text(page, encoding="utf-8", newline="\n")
    style = OUT / "catalogo" / "catalogo.css"
    style.write_text(style.read_text(encoding="utf-8").replace("url(/catalogo/", "url("), encoding="utf-8", newline="\n")
    manifest = OUT / "manifest.webmanifest"
    manifest.write_text(manifest.read_text(encoding="utf-8").replace('"/', '"./'), encoding="utf-8", newline="\n")
    app = (OUT / "app.js").read_text(encoding="utf-8")
    app = change(app, "`/poster/${item.id}?frame=1`", "CineWeb.poster(item.id,true)")
    app = change(app, "`/poster/${item.id}?v=${item.posterVersion || 0}`", "CineWeb.poster(item.id)")
    app = change(app, "`/media/${item.id}?token=${state.server.code}#t=", "`${CineWeb.media(item.id)}#t=")
    app = change(app, "`/media/${id}?token=${token}`", "CineWeb.media(id)")
    app = change(app, "`/subtitles/${id}.vtt?token=${token}&v=${encodeURIComponent(item.subtitles.version || '')}`", "CineWeb.subtitles(id)")
    app = change(app, "`/api/subtitles/download?id=${encodeURIComponent(item.id)}&format=srt`", "CineWeb.subtitles(item.id,true)")
    app = change(app, "    if (!item || item.damaged) return;\n    if (item.preparing)", "    if (!item || item.damaged) return;\n    if (!CineWeb.ready(id,() => playHere(id))) return;\n    if (item.preparing)")
    (OUT / "app.js").write_text(app, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
