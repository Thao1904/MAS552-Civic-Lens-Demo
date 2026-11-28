"""Read API keys from the secrets folder.

Keys are read straight from files and passed to clients explicitly. They are never copied into
environment variables or into this repository.

Two layouts are understood:
- on your computer, the secrets folder next to the repo holds the files by name, e.g.
  "Anthropic API Key.txt"
- on Cloud Run, Secret Manager mounts each secret in a folder of its own, so a file is found at
  <secrets folder>/<its name in lower case, words joined by dashes>/value, e.g.
  /secrets/anthropic-api-key/value (see .github/workflows/deploy-backend.yml); there the Supabase
  settings are three secrets of their own (supabase_project.py)
"""

import os
import re
from pathlib import Path

# The secrets folder sits next to the repo (City Science/secrets). Only its *path* can be
# overridden, e.g. when the folder is mounted into a container at a different location.
# (The default is worked out only when needed: in the Cloud Run container this file is
# /app/keys.py, which has no folder two levels up.)
_override = os.environ.get("CIVIC_LENS_SECRETS_DIR")
SECRETS_DIR = Path(_override) if _override else Path(__file__).resolve().parents[2] / "secrets"

# Matches a single `NAME="value"` line
_ASSIGNMENT = re.compile(r"""^\s*\w+\s*=\s*["']?(.*?)["']?\s*$""")


def mount_name(filename: str) -> str:
    """The folder a secret file is mounted in on Cloud Run: "TripoAI API Key.txt" →
    "tripoai-api-key"."""
    return re.sub(r"[^a-z0-9]+", "-", Path(filename).stem.lower()).strip("-")


def _read(filename: str) -> str | None:
    """The text of a secret file in either layout, or None if it isn't there."""
    for path in (SECRETS_DIR / filename, SECRETS_DIR / mount_name(filename) / "value"):
        if path.is_file():
            return path.read_text(encoding="utf-8-sig")
    return None


def read_key(filename: str) -> str | None:
    """Return the key stored in `filename`, or None if the file does not exist.

    The file may hold either the bare key or a single `NAME="value"` line.
    """
    text = _read(filename)
    if text is None:
        return None
    text = text.strip()
    match = _ASSIGNMENT.match(text)
    return match.group(1) if match else text


def read_settings(filename: str) -> dict[str, str]:
    """Return the `NAME="value"` lines in `filename` as a dict (empty if there is no file)."""
    text = _read(filename)
    if text is None:
        return {}
    settings = {}
    for line in text.splitlines():
        name, _, value = line.partition("=")
        if value:
            settings[name.strip()] = value.strip().strip("\"'")
    return settings
