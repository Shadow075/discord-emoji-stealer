"""Build and validate discord-emoji-stealer.xpi from extension/."""
from pathlib import Path
import json
import zipfile

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
OUT_XPI = ROOT / "discord-emoji-stealer.xpi"


def main() -> None:
    manifest_path = EXT_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # Verify required references in manifest.json exist
    refs = []
    for path in manifest.get("icons", {}).values():
        refs.append(path)
    action = manifest.get("action", {})
    if action.get("default_popup"):
        refs.append(action["default_popup"])
    for path in action.get("default_icon", {}).values():
        refs.append(path)
    for path in manifest.get("background", {}).get("scripts", []):
        refs.append(path)

    for rel in refs:
        full = EXT_DIR / rel
        if not full.is_file():
            raise FileNotFoundError(f"Missing file referenced by manifest.json: {rel}")

    files = sorted(p for p in EXT_DIR.rglob("*") if p.is_file())
    if OUT_XPI.exists():
        OUT_XPI.unlink()

    with zipfile.ZipFile(OUT_XPI, mode="w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for file_path in files:
            arcname = file_path.relative_to(EXT_DIR).as_posix()
            zf.write(file_path, arcname=arcname)

    # Validate archive integrity
    with zipfile.ZipFile(OUT_XPI, mode="r") as zf:
        bad = zf.testzip()
        if bad is not None:
            raise RuntimeError(f"Corrupt entry in XPI: {bad}")
        names = zf.namelist()
        if "manifest.json" not in names:
            raise RuntimeError("manifest.json must be at archive root")
        print(f"Built {OUT_XPI.name} ({OUT_XPI.stat().st_size} bytes, {len(names)} files):")
        for n in names:
            print(f"  - {n}")


if __name__ == "__main__":
    main()
