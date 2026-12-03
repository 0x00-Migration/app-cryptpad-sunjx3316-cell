"""Prepare the pinned upstream application and its private Node worker at build time."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM = ROOT / "upstream"
PIN = "3b3bb6b28d570f747e03920d720fef152b8d26d4"
NODE = "24.19.0"
OFFICE = [
    ("v9", "v9.2.0.119+5", "onlyoffice-editor", "onlyoffice-editor.zip",
     "1f1184fb04cf72a7eb2a49a9740074b5419486c79e1fd713e1f8c09b8594a826050ae941fed6ac6a96807ba73cc751d7c807bd7e6b73de9e4f8e74cd5ed04cfa"),
    ("x2t", "v7.3+1", "onlyoffice-x2t-wasm", "x2t.zip",
     "ab0c05b0e4c81071acea83f0c6a8e75f5870c360ec4abc4af09105dd9b52264af9711ec0b7020e87095193ac9b6e20305e446f2321a541f743626a598e5318c1"),
]
NODE_ARCHIVES = {
    "windows": ("win-x64.zip", "57f71ab3652e797d84acddc79c81cc9ff1c6ddb2a1974cdb83f00fee9bff4c73"),
    "linux": ("linux-x64.tar.xz", "14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647"),
}


def run(*argv, cwd=ROOT, **kwargs):
    return subprocess.run(argv, cwd=cwd, check=True, **kwargs)


def digest(file, algorithm):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).hexdigest()


def download(cache, name, url, checksum, algorithm):
    file = cache / name
    if file.exists() and digest(file, algorithm) == checksum:
        return file
    partial = file.with_suffix(file.suffix + ".part")
    run("curl.exe" if os.name == "nt" else "curl",
        "--fail", "--location", "--retry", "3", "--output", partial, url)
    if digest(partial, algorithm) != checksum:
        raise ValueError(f"Checksum mismatch for {name}")
    os.replace(partial, file)
    return file


def install_node(stage, cache, target):
    suffix, checksum = NODE_ARCHIVES[target]
    name = f"node-v{NODE}-{suffix}"
    archive = download(cache, name, f"https://nodejs.org/dist/v{NODE}/{name}", checksum, "sha256")
    if target == "windows":
        with zipfile.ZipFile(archive) as bundle:
            for src, dest in (("node.exe", "node.exe"), ("LICENSE", "NODE-LICENSE")):
                with bundle.open(f"node-v{NODE}-win-x64/{src}") as reader, (stage / dest).open("wb") as writer:
                    shutil.copyfileobj(reader, writer)
    else:
        with tarfile.open(archive) as bundle:
            for src, dest in (("bin/node", "node"), ("LICENSE", "NODE-LICENSE")):
                with bundle.extractfile(f"node-v{NODE}-linux-x64/{src}") as reader, (stage / dest).open("wb") as writer:
                    shutil.copyfileobj(reader, writer)
        (stage / "node").chmod(0o755)


def adapt_netflux(service):
    # The official release ships a generated worker bundle as well as the AMD
    # build. Wrap only the pinned Netflux WebSocket factory in each artifact.
    source = (ROOT / "adapter/browser-socket.mjs").read_text(encoding="utf8")
    factory = source.replace("export function openCryptPadSocket", "function openCryptPadSocket")
    for relative in ("www/common/worker.bundle.min.js", "www/components/netflux-websocket/netflux-client.js"):
        file = service / relative
        content = file.read_text(encoding="utf8")
        old = "new globalThis.WebSocket("
        if content.count(old) != 1:
            raise ValueError(f"Unknown Netflux factory in {relative}")
        file.write_text(";(function () {\n" + factory + "\n" +
                        content.replace(old, "openCryptPadSocket(") + "\n}).call(globalThis);\n", encoding="utf8")


def prepare(cache, target):
    head = run("git", "rev-parse", "HEAD", cwd=UPSTREAM, capture_output=True, text=True).stdout.strip()
    if head != PIN:
        raise ValueError("Expected upstream commit " + PIN + ". Run git submodule update --init.")
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".cp-build-") as temp:
        stage = Path(temp)
        app = stage / "cryptpad"
        app.mkdir()
        archive = stage / "upstream.tar"
        # Export tracked files from Git, independent of local install data, test accounts and config.
        run("git", "archive", "--format=tar", "--output", archive, PIN, "--", "www", "customize.dist",
            "lib", "src", "config/config.example.js", "server.js", "package.json", "package-lock.json",
            "LICENSE", "LICENSES", "scripts", cwd=UPSTREAM)
        # acdev packages accept regular assets. Export the linked upstream file
        # identically on both targets, retaining its bytes and original license.
        with tarfile.open(archive) as source:
            members = source.getmembers()
            source.extractall(app, members=[m for m in members if not m.issym()], filter="data")
            for member in (m for m in members if m.issym()):
                dest = app / member.name
                target_file = (dest.parent / member.linkname).resolve()
                if not target_file.is_relative_to(app):
                    raise ValueError(f"Unexpected external symlink: {member.name}")
                shutil.copyfile(target_file, dest)
        archive.unlink()
        for patch in sorted((ROOT / "patches").glob("*.patch")):
            run("git", "apply", "--directory=" + app.relative_to(ROOT).as_posix(), patch)
        env = os.environ.copy()
        env.update(GIT_CONFIG_COUNT="2", GIT_CONFIG_KEY_0="url.https://github.com/.insteadOf",
                   GIT_CONFIG_VALUE_0="ssh://git@github.com/", GIT_CONFIG_KEY_1="url.https://github.com/.insteadOf",
                   GIT_CONFIG_VALUE_1="git@github.com:")
        npm = "npm.cmd" if os.name == "nt" else "npm"
        run(npm, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", cwd=app, env=env)
        # npm's optional command shims are for development-time CLIs. Node
        # resolves the original package entries directly in this application.
        for shims in (app / "node_modules").rglob(".bin"):
            if shims.is_dir() and shims.parent.name == "node_modules":
                shutil.rmtree(shims)
        run("node", "scripts/copy-components.js", cwd=app)
        adapt_netflux(app)
        for folder, version, repo, name, checksum in OFFICE:
            url = f"https://github.com/cryptpad/{repo}/releases/download/{version}/{name}"
            archive = download(cache, name, url, checksum, "sha512")
            destination = app / "www/common/onlyoffice/dist" / folder
            destination.mkdir(parents=True)
            with zipfile.ZipFile(archive) as bundle:
                bundle.extractall(destination)
            (destination / ".version").write_text(version + "\n")
        install_node(stage, cache, target)
        worker_dir = ROOT / "workers" / (target + "-x64")
        worker_dir.mkdir(parents=True, exist_ok=True)
        node_name = "node.exe" if target == "windows" else "node"
        os.replace(stage / node_name, worker_dir / node_name)
        (stage / "versions.json").write_text(json.dumps({
            "cryptpad": PIN, "node": NODE, "target": target, "arch": "x64",
            "onlyoffice": OFFICE[0][1], "x2t": OFFICE[1][1],
        }) + "\n")
        output = ROOT / "runtime"
        output.mkdir(exist_ok=True)
        for item in stage.iterdir():
            dest = output / item.name
            if dest.is_dir():
                shutil.rmtree(dest)
            os.replace(item, dest)
        print("Prepared", output, "for", target, "x64", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".downloads")
    parser.add_argument("--target", choices=NODE_ARCHIVES, default=platform.system().lower())
    args = parser.parse_args()
    prepare(args.cache.resolve(), args.target)
