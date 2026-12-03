"""Package all upstream files in verified ZIP volumes, including hidden files and nested npm dependencies."""
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

from prepare import ROOT, digest


def pack(runtime, destination):
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".cp-build-") as tmp:
        out = Path(tmp)
        chunks, size, count = [], 0, 0
        archive = None
        try:
            for file in sorted(runtime.rglob("*")):
                if not file.is_file():
                    continue
                length = file.stat().st_size
                if archive is None or (size + length > 32 * 1024 * 1024 or count >= 1500):
                    if archive:
                        archive.close()
                    name = f"files-{len(chunks):03d}.zip"
                    chunks.append(name)
                    archive = ZipFile(out / name, "w", compression=ZIP_DEFLATED, compresslevel=2)
                    size, count = 0, 0
                archive.write(file, file.relative_to(runtime).as_posix())
                size += length
                count += 1
        finally:
            if archive:
                archive.close()
        files = [{"name": name, "sha256": digest(out / name, "sha256")} for name in chunks]
        index = json.dumps({"format": 1, "files": files}, separators=(",", ":")).encode()
        (out / "manifest.json").write_bytes(index)
        (out / "manifest.sha256").write_text(hashlib.sha256(index).hexdigest() + "\n", encoding="ascii")
        jszip = runtime / "cryptpad/node_modules/jszip"
        shutil.copyfile(jszip / "dist/jszip.min.js", out / "jszip.cjs")
        shutil.copyfile(jszip / "LICENSE.markdown", out / "JSZIP-LICENSE.md")
        destination.mkdir(exist_ok=True)
        for src in out.iterdir():
            src.replace(destination / src.name)
        for stale in destination.glob("files-*.zip"):
            if stale.name not in chunks:
                stale.unlink()
        print(f"Prepared {len(files)} archive volumes for the native package", flush=True)


if __name__ == "__main__":
    pack(ROOT / "runtime", ROOT / "payload")
