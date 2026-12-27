"""Crea un ZIP limpio de Cine Local: sin películas, código de TV, portadas ni datos personales."""
from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parent
FILES = ["*.py", "*.ps1", "*.cmd", "*.txt", "LEEME.md", "web/**/*", "catalogo-react/*", "catalogo-react/src/**/*"]


def main():
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / "Downloads" / "Cine-Local.zip"
    names = sorted({x for pattern in FILES for x in ROOT.glob(pattern) if x.is_file()})
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as package:
        for path in names:
            package.write(path, "Cine-Local/" + path.relative_to(ROOT).as_posix())
    print("%s (%d archivos, %.1f MB)" % (target, len(names), target.stat().st_size / 1e6))


if __name__ == "__main__":
    main()
