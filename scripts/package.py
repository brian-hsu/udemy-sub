"""Package the unpacked extension and its license notices."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json

root = Path(__file__).resolve().parents[1]
source = root / "extension"
version = json.loads((source / "manifest.json").read_text(encoding="utf-8"))["version"]
output = root / "dist" / f"udemy-dual-subtitles-{version}.zip"
runtime_types = {
    "background": {".js"},
    "content": {".css", ".js"},
    "export": {".css", ".html", ".js"},
    "icons": {".png"},
    "native": {".mjs"},
    "popup": {".css", ".html", ".js"},
}

output.parent.mkdir(exist_ok=True)
with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
    for name in ("LICENSE", "NOTICE.md"):
        archive.write(root / name, name)
    for path in sorted(source.rglob("*")):
        relative = path.relative_to(source)
        if path.is_symlink() or not path.is_file() or any(part.startswith(".") for part in relative.parts):
            continue
        if relative.as_posix() in {"manifest.json", "shared.js"} or path.suffix in runtime_types.get(relative.parts[0], ()):
            archive.write(path, relative)
print(output)
