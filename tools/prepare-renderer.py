"""Install the pinned upstream open-source Chromium Linux snapshot for local rendering."""
import argparse
from pathlib import Path
import shutil
import stat
import zipfile

from prepare import ROOT, download

REV = "1761093"
COMMIT = "73859eb3073cb22e02974474a1e5153882180404"
DIGEST = "a9ca9a6ee184fdc126264ef682c3cea027c107e15415e6fa88279fb9185c2d4f"
LICENSE_DIGEST = "368cca1106be99d39ecd32a38d8305585d802a475effb66380b91ffc9bcf709b"


def prepare(cache, output):
    cache.mkdir(parents=True, exist_ok=True)
    url = f"https://storage.googleapis.com/chromium-browser-snapshots/Linux_x64/{REV}/chrome-linux.zip"
    archive = download(cache, f"chromium-linux-{REV}.zip", url, DIGEST, "sha256")
    license_file = download(cache, "CHROMIUM-LICENSE",
                            f"https://raw.githubusercontent.com/chromium/chromium/{COMMIT}/LICENSE",
                            LICENSE_DIGEST, "sha256")
    output.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as packed:
        for entry in packed.infolist():
            name = Path(entry.filename)
            if not name.parts or name.parts[0] != "chrome-linux" or ".." in name.parts:
                raise ValueError("Unexpected Chromium archive path")
            target = output.joinpath(*name.parts[1:])
            if entry.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            mode = entry.external_attr >> 16
            if not stat.S_ISREG(mode):
                raise ValueError("Unexpected Chromium archive entry type")
            target.parent.mkdir(parents=True, exist_ok=True)
            with packed.open(entry) as reader, target.open("wb") as writer:
                shutil.copyfileobj(reader, writer)
            target.chmod(0o755 if mode & 0o111 else 0o644)
    shutil.copyfile(license_file, output / "LICENSE")
    print(f"Prepared Chromium {REV} ({COMMIT}) at {output}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".downloads")
    args = parser.parse_args()
    prepare(args.cache, ROOT / "workers/linux-x64/chromium")
