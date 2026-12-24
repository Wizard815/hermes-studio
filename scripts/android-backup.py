#!/usr/bin/env python3
"""Backs up an Android device over adb, shows the backup, and copies it onto a device.

    python3 android-backup.py backup  [folder]   # copy everything adb can read, then check it
    python3 android-backup.py check   <folder>   # is the copy on this computer still complete?
    python3 android-backup.py view    <folder>   # open the backup in a browser
    python3 android-backup.py restore <folder>   # put files and apps onto a device

Add --serial NAME when more than one device is connected (`adb devices` lists them).
Needs Python 3.8+ and adb, nothing else. Docs: docs/android-backup.md
"""
import argparse
import datetime
import hashlib
import html
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import urllib.parse
import webbrowser
from pathlib import Path

INTERNAL = "/storage/emulated/0"
CARD = re.compile(r"^[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}$")
PACKAGE = re.compile(r"^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$")
# Lists a tablet or phone keeps outside its files. For reading only; restore does not use them.
LISTS = {
    "contacts": "content://com.android.contacts/data",
    "calendar": "content://com.android.calendar/events",
    "messages": "content://sms",
    "calls": "content://call_log/calls",
}
REPORTS = {
    "device": "getprop",
    "settings-system": "settings list system",
    "settings-secure": "settings list secure",
    "settings-global": "settings list global",
    "packages": "dumpsys package packages",
    "accounts": "dumpsys account",
}


class Failure(Exception):
    pass


class Adb:
    def __init__(self, binary, serial):
        self.binary, self.serial = binary, serial

    def args(self, *rest):
        return [self.binary, "-s", self.serial, *rest]

    def run(self, *rest, check=True, timeout=None):
        try:
            done = subprocess.run(self.args(*rest), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
        except subprocess.TimeoutExpired:
            return subprocess.CompletedProcess(rest, 1, b"", b"the device did not answer in time")
        if check and done.returncode:
            raise Failure((done.stderr or done.stdout).decode("utf-8", "replace").strip() or f"adb {rest[0]} failed")
        return done

    def out(self, command, check=False):
        """Raw output of a command on the device. exec-out mixes in stderr, so that is dropped."""
        return self.run("exec-out", f"({command}) 2>/dev/null", check=check).stdout

    def text(self, command):
        return self.out(command).decode("utf-8", "replace").replace("\r\n", "\n").strip()


def find_adb(explicit):
    if explicit:
        return explicit
    here = Path(__file__).resolve().parent
    roots = [os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT")]
    names = ["adb.exe"] if os.name == "nt" else ["adb"]
    for name in names:
        for folder in [here, here / "platform-tools", *(Path(r) / "platform-tools" for r in roots if r)]:
            if (folder / name).is_file():
                return str(folder / name)
    found = shutil.which("adb")
    if not found:
        raise Failure("adb was not found. Install Android platform-tools, or pass --adb PATH.")
    return found


def connect(options):
    binary = find_adb(options.adb)
    listed = subprocess.run([binary, "devices"], stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout.decode("utf-8", "replace")
    devices = dict(line.split("\t", 1) for line in listed.splitlines() if "\t" in line)
    if options.serial:
        serial = options.serial
        if serial not in devices:
            raise Failure(f"{serial} is not connected. adb sees: {', '.join(devices) or 'nothing'}")
    elif len(devices) == 1:
        serial = next(iter(devices))
    elif devices:
        # Never guess: the wrong one could be a wall tablet.
        raise Failure("More than one device is connected. Pick one with --serial:\n  " + "\n  ".join(devices))
    else:
        raise Failure("No device found. Plug it in and turn on USB debugging.")
    if devices[serial].strip() != "device":
        raise Failure(f"{serial} is '{devices[serial].strip()}'. Unlock it and tap Allow on its screen.")
    adb = Adb(binary, serial)
    model = adb.text("getprop ro.product.model") or "Android"
    print(f"Device: {model} ({serial})")
    return adb, model


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def local_name(name, used):
    """A device path as a safe path on this computer: Windows can't store every Android name."""
    parts = []
    for part in name.split("/"):
        if part in ("", "."):
            continue
        clean = re.sub(r'[<>:"|?*\\\x00-\x1f]', "_", part)
        if part == ".." or clean.rstrip(". ") == "":
            clean = "_"
        if os.name == "nt":
            clean = clean.rstrip(". ")
        if re.match(r"(?i)^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", clean):
            clean = "_" + clean
        parts.append(clean)
    path = "/".join(parts) or "_"
    # Android tells "A.txt" from "a.txt"; Windows and macOS don't.
    stem, suffix = os.path.splitext(path)
    count = 1
    while path.lower() in used:
        count += 1
        path = f"{stem} ({count}){suffix}"
    used.add(path.lower())
    return path


def device_hashes(adb, root):
    """sha256 of every readable file under root, as the device sees it."""
    found = {}
    raw = adb.out(f"cd {shlex.quote(root)} && find . -type f -print0 | xargs -0 sha256sum")
    for line in raw.decode("utf-8", "surrogateescape").split("\n"):
        match = re.match(r"^\\?([0-9a-f]{64}) [ *](.+?)\r?$", line)
        if match:
            found[match.group(2)[2:]] = match.group(1)
    return found


def device_files(adb, root):
    raw = adb.out(f"cd {shlex.quote(root)} && find . -type f -print0")
    return {name[2:] for name in raw.decode("utf-8", "surrogateescape").split("\0") if name.startswith("./")}


def closed_folders(adb, root):
    """Folders adb may not open. Files inside them can't even be listed."""
    raw = adb.out(f"cd {shlex.quote(root)} && find . -type d 2>&1 >/dev/null").decode("utf-8", "replace")
    return [m.group(1) for m in re.finditer(r"^find: '?\./(.+?)'?: .*$", raw, re.M)]


def copy_volume(adb, root, label, target):
    """Streams the volume as one tar and writes it out as plain files."""
    print(f"Copying {label} ...", flush=True)
    files, used, size = {}, set(), 0
    process = subprocess.Popen(adb.args("exec-out", f"cd {shlex.quote(root)} && tar cf - . 2>/dev/null"), stdout=subprocess.PIPE)
    try:
        with tarfile.open(fileobj=process.stdout, mode="r|", errors="surrogateescape") as archive:
            for member in archive:
                name = member.name[2:] if member.name.startswith("./") else member.name
                if not member.isfile():
                    continue
                local = local_name(name.encode("utf-8", "surrogateescape").decode("utf-8", "replace"), used)
                path = target / local
                path.parent.mkdir(parents=True, exist_ok=True)
                digest = hashlib.sha256()
                source = archive.extractfile(member)
                with open(path, "wb") as handle:
                    for block in iter(lambda: source.read(1 << 20), b""):
                        digest.update(block)
                        handle.write(block)
                os.utime(path, (member.mtime, member.mtime))
                files[name] = {"path": local, "size": member.size, "sha256": digest.hexdigest()}
                size += member.size
                if len(files) % 500 == 0:
                    print(f"  {len(files)} files, {human(size)}", flush=True)
    except tarfile.TarError as error:
        # An empty or cut-off stream. What arrived is kept; the check below reports the rest.
        print(f"  the copy stopped early: {error}")
    finally:
        process.stdout.close()
        process.wait()
    print(f"  {len(files)} files, {human(size)}")
    return files


def copy_apps(adb, folder):
    names = [line[8:] for line in adb.text("pm list packages -3").splitlines() if line.startswith("package:")]
    apps, failed = {}, []
    print(f"Copying {len(names)} installed apps ...", flush=True)
    for package in sorted(filter(PACKAGE.match, names)):
        paths = [line[8:] for line in adb.text(f"pm path {package}").splitlines() if line.startswith("package:")]
        target = folder / "apps" / package
        target.mkdir(parents=True, exist_ok=True)
        parts = []
        try:
            for index, remote in enumerate(paths):
                part = re.sub(r"[^A-Za-z0-9._-]", "_", remote.rsplit("/", 1)[-1]) or f"{index}.apk"
                adb.run("pull", remote, str(target / part))
                want = adb.text(f"sha256sum {shlex.quote(remote)}").split(" ")[0]
                got = sha256(target / part)
                if want != got:
                    raise Failure("the copy differs from the device")
                parts.append({"path": f"apps/{package}/{part}", "sha256": got})
            if not parts:
                raise Failure("no app file found")
        except Failure as error:
            failed.append(f"{package}: {error}")
            continue
        version = re.search(r"versionName=(\S+)", adb.text(f"dumpsys package {package}"))
        apps[package] = {"version": version.group(1) if version else "", "files": parts}
    return apps, failed


def human(size):
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024


def write_json(path, value):
    path.write_text(json.dumps(value, indent=1, ensure_ascii=True), encoding="utf-8")


def backup(options):
    adb, model = connect(options)
    stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    folder = Path(options.folder or f"android-backup-{re.sub(r'[^A-Za-z0-9_-]', '_', model)}-{stamp}").resolve()
    if folder.exists() and any(folder.iterdir()):
        raise Failure(f"{folder} already has something in it. Choose a new folder.")
    folder.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        folder.chmod(0o700)

    entries = adb.text("ls /storage").split()
    volumes = [("internal", INTERNAL, "internal storage")]
    volumes += [(f"sdcard-{name}", f"/storage/{name}", f"SD card {name}") for name in entries if CARD.match(name)]
    manifest = {"format": 1, "model": model, "serial": adb.serial, "made": stamp, "complete": False, "volumes": {}, "problems": [], "closed": [], "unread": []}
    problems = manifest["problems"]
    for key, root, label in volumes:
        if not adb.text(f"ls -d {root}/. && echo ok").endswith("ok"):
            problems.append(f"{label}: can't be opened (is the device unlocked?)")
            continue
        files = copy_volume(adb, root, label, folder / "files" / key)
        print("  comparing with the device ...", flush=True)
        there, hashes = device_files(adb, root), device_hashes(adb, root)
        for name in sorted(there - set(files)):
            problems.append(f"{label}: not copied: {printable(name)}")
        for name, entry in files.items():
            if hashes.get(name) != entry["sha256"] and name in there:
                problems.append(f"{label}: changed or unreadable during the copy: {printable(name)}")
        for name in closed_folders(adb, root):
            # Apps' own folders are closed on newer Android. Anything else closed is unexpected.
            (manifest["closed"] if name.startswith("Android/") else problems).append(f"{label}: folder can't be opened: {name}")
        manifest["volumes"][key] = {"root": root, "label": label, "files": {printable(n): e for n, e in files.items()}}

    manifest["apps"], failed = copy_apps(adb, folder)
    problems += [f"app {line}" for line in failed]
    (folder / "info").mkdir(exist_ok=True)
    print("Saving settings, contacts, calendar and messages for reading ...", flush=True)
    for name, command in REPORTS.items():
        (folder / "info" / f"{name}.txt").write_text(adb.text(command), encoding="utf-8")
    for name, uri in LISTS.items():
        done = adb.run("shell", f"content query --uri {uri}", check=False, timeout=180)
        body = done.stdout.decode("utf-8", "replace").replace("\r\n", "\n").strip()
        errors = done.stderr.decode("utf-8", "replace").strip()
        if done.returncode or errors or not (body.startswith("Row:") or body.startswith("No result")):
            body = "Could not be read: " + (errors or body or "no answer").splitlines()[0]
            # Many devices keep calls or texts from adb. Said out loud, but it isn't a failed copy.
            manifest["unread"].append(name)
        (folder / "info" / f"{name}.txt").write_text(body, encoding="utf-8")

    manifest["complete"] = True
    write_json(folder / "backup.json", manifest)
    write_index(folder, manifest)
    total = sum(len(v["files"]) for v in manifest["volumes"].values())
    print(f"\nSaved {total} files and {len(manifest['apps'])} apps in {folder}")
    print("Not included: logins and data inside apps, saved Wi-Fi passwords, the PIN, and the accounts themselves.")
    if manifest["unread"]:
        print(f"This device wouldn't show adb its: {', '.join(manifest['unread'])}.")
    if manifest["closed"]:
        print(f"Also not included: {len(manifest['closed'])} app folder(s) under Android/ that adb may not open (listed in backup.json).")
    if problems:
        print(f"\nNOT FULLY VERIFIED. {len(problems)} thing(s) to look at before you wipe:")
        for line in problems[:20]:
            print("  -", line)
        if len(problems) > 20:
            print(f"  ... and {len(problems) - 20} more, in backup.json")
        return 2
    print("VERIFIED: every file adb can see was copied and matches the device.")
    return 0


def printable(name):
    return name.encode("utf-8", "surrogateescape").decode("utf-8", "replace")


def load(folder):
    path = Path(folder).resolve()
    try:
        manifest = json.loads((path / "backup.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise Failure(f"{path} is not a finished backup: {error}")
    if manifest.get("format") != 1 or not manifest.get("complete"):
        raise Failure(f"{path} is not a finished backup.")
    return path, manifest


def saved_file(folder, *parts):
    """A path from backup.json, kept inside the backup folder."""
    path = folder.joinpath(*parts).resolve()
    if folder not in path.parents:
        raise Failure(f"backup.json points outside the backup: {path}")
    return path


def check(options):
    folder, manifest = load(options.folder)
    bad, count = [], 0
    entries = [(("files", key, e["path"]), e["sha256"]) for key, v in manifest["volumes"].items() for e in v["files"].values()]
    entries += [((part["path"],), part["sha256"]) for app in manifest["apps"].values() for part in app["files"]]
    for parts, want in entries:
        count += 1
        path = saved_file(folder, *parts)
        if not path.is_file() or sha256(path) != want:
            bad.append(str(path))
    for line in bad[:20]:
        print("  - missing or changed:", line)
    print(f"{count - len(bad)} of {count} files are intact.")
    if manifest["problems"]:
        print(f"{len(manifest['problems'])} problem(s) were already noted when the backup was made (backup.json).")
    return 1 if bad or manifest["problems"] else 0


def write_index(folder, manifest):
    esc = html.escape
    link = lambda path: esc(urllib.parse.quote(path), quote=True)
    rows = []
    for key, volume in manifest["volumes"].items():
        items = []
        for name, entry in sorted(volume["files"].items(), key=lambda item: item[0].lower()):
            path = f"files/{key}/{entry['path']}"
            picture = re.search(r"(?i)\.(jpe?g|png|gif|webp|bmp)$", entry["path"])
            image = f'<img loading="lazy" alt="" src="{link(path)}">' if picture else ""
            items.append(f'<li>{image}<a href="{link(path)}">{esc(name)}</a> <small>{human(entry["size"])}</small></li>')
        rows.append(f"<h2>{esc(volume['label'])} ({len(items)} files)</h2><ul>{''.join(items) or '<li>Empty</li>'}</ul>")
    apps = "".join(f"<li>{esc(name)} <small>{esc(app['version'])}</small></li>" for name, app in manifest["apps"].items())
    infos = "".join(f'<li><a href="info/{name}.txt">{name}</a></li>' for name in [*LISTS, *REPORTS])
    problems = "".join(f"<li>{esc(line)}</li>" for line in manifest["problems"])
    state = f"<h2>Not verified: {len(manifest['problems'])} to look at</h2><ul>{problems}</ul>" if problems else "<p>Verified: every file adb could see was copied and matched the device.</p>"
    (folder / "index.html").write_text(f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>{esc(manifest['model'])} backup</title><style>
body{{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color-scheme:light dark}}
li{{margin:.3rem 0;overflow-wrap:anywhere}}img{{height:64px;margin-right:.6rem;vertical-align:middle}}small{{opacity:.7}}input{{font:inherit;width:100%;padding:.5rem;box-sizing:border-box}}</style>
<h1>{esc(manifest['model'])}</h1><p>Backed up {esc(manifest['made'])}, serial {esc(manifest['serial'])}</p>{state}
<label>Find a file or app<input type="search" id="q"></label>{''.join(rows)}
<h2>Apps ({len(manifest['apps'])})</h2><ul>{apps or '<li>None</li>'}</ul><h2>Settings and lists</h2><ul>{infos}</ul>
<script>q.oninput=()=>{{const t=q.value.toLowerCase();for(const li of document.querySelectorAll('li'))li.hidden=!li.textContent.toLowerCase().includes(t)}}</script></html>
""", encoding="utf-8", errors="replace")


def view(options):
    folder, manifest = load(options.folder)
    write_index(folder, manifest)
    page = folder / "index.html"
    print(page)
    if not options.no_open:
        webbrowser.open(page.as_uri())
    return 0


def restore(options):
    folder, manifest = load(options.folder)
    adb, model = connect(options)
    want_files, want_apps = options.files or not options.apps, options.apps or not options.files
    cards = [name for name in adb.text("ls /storage").split() if CARD.match(name)]
    print(f"This copies the backup of {manifest['model']} ({manifest['made']}) onto {model} ({adb.serial}).")
    if not options.yes and input("Go ahead? Type yes: ").strip().lower() != "yes":
        print("Nothing was changed.")
        return 1
    failed = []
    if want_files:
        for key, volume in manifest["volumes"].items():
            root = INTERNAL
            if key != "internal":
                root = f"/storage/{cards[0]}" if len(cards) == 1 else f"{INTERNAL}/Restored SD card"
            failed += push_volume(adb, folder, key, volume, root, options.overwrite)
    if want_apps:
        failed += install_apps(adb, folder, manifest["apps"])
    for line in failed[:30]:
        print("  -", line)
    print(f"Done, with {len(failed)} problem(s)." if failed else "Done: everything arrived and matches the backup.")
    return 1 if failed else 0


def push_volume(adb, folder, key, volume, root, overwrite):
    # Android/ belongs to apps that may not be installed here, so it stays in the backup only.
    files = {n: e for n, e in volume["files"].items() if n.split("/")[0] != "Android" and ".." not in n.split("/")}
    if not files:
        return []
    print(f"Copying {len(files)} files to {root} ...", flush=True)
    adb.out(f"mkdir -p {shlex.quote(root)}")
    there = device_hashes(adb, root)
    failed, groups, pushed = [], {}, {}
    for name, entry in files.items():
        if there.get(name) == entry["sha256"]:
            continue
        if name in there and not overwrite:
            failed.append(f"left alone, a different file is already there (--overwrite replaces it): {name}")
            continue
        pushed[name] = entry
        parent, base = name.rsplit("/", 1) if "/" in name else ("", name)
        source = saved_file(folder, "files", key, entry["path"])
        # adb keeps the local file name, so a name this computer had to change goes on its own.
        group = (parent, None) if source.name == base else (parent, base)
        groups.setdefault(group, []).append(str(source))
    for (parent, base), sources in groups.items():
        remote = f"{root}/{parent}" if parent else root
        adb.out(f"mkdir -p {shlex.quote(remote)}")
        for start in range(0, len(sources), 40):
            target = f"{remote}/{base}" if base else f"{remote}/"
            done = adb.run("push", *sources[start:start + 40], target, check=False)
            if done.returncode:
                failed.append(f"{target}: {done.stderr.decode('utf-8', 'replace').strip().splitlines()[-1:]}")
    if pushed:
        there = device_hashes(adb, root)
        failed += [f"did not arrive whole: {name}" for name, entry in pushed.items() if there.get(name) != entry["sha256"]]
    return failed


def install_apps(adb, folder, apps):
    failed = []
    present = {line[8:] for line in adb.text("pm list packages").splitlines()}
    for package, app in apps.items():
        if package in present:
            print(f"  {package}: already installed, left alone")
            continue
        parts = [str(saved_file(folder, part["path"])) for part in app["files"]]
        done = adb.run("install-multiple" if len(parts) > 1 else "install", *parts, check=False)
        output = (done.stdout + done.stderr).decode("utf-8", "replace").strip()
        if done.returncode or "Success" not in output:
            failed.append(f"app {package}: {output.splitlines()[-1] if output else 'install failed'}")
        else:
            print(f"  {package}: installed")
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, run in (("backup", backup), ("check", check), ("view", view), ("restore", restore)):
        sub = commands.add_parser(name)
        sub.set_defaults(run=run)
        sub.add_argument("folder", nargs="?" if name == "backup" else None)
        if name in ("backup", "restore"):
            sub.add_argument("--serial")
            sub.add_argument("--adb")
        if name == "view":
            sub.add_argument("--no-open", action="store_true", help="only write index.html")
        if name == "restore":
            sub.add_argument("--files", action="store_true", help="files only")
            sub.add_argument("--apps", action="store_true", help="apps only")
            sub.add_argument("--overwrite", action="store_true", help="replace files that differ")
            sub.add_argument("--yes", action="store_true", help="don't ask first")
    options = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    try:
        return options.run(options)
    except Failure as error:
        print(f"Stopped: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nStopped. An unfinished backup has no backup.json; delete it and start again.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
