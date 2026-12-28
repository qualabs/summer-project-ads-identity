"""
demo_ads.py

The demo's ads, from the one list there is: demo_ads in ids.json.

  "demo_ads": {"legit": {"changed": null}, "tampered": {"changed": "type04"}}

The name is the ad's ?ad=<name> and its folder in out/ad/ and out/bridge/.
changed is the type of the HAND ID altered on the way (never an ID: those
come only from the manifest), or null for an ad nobody altered.

ad-packaging/package_ad.py packages every ad of the list, sgai/make_sgai.py
writes a playlist for each, and infra/mediatailor.tf makes a stream of each.
"""

import re

LEGIT = "legit"  # always there, unaltered: the other ads play its segments
TYPES = ("type01", "type02", "type04")
# What the ad server takes as ?ad= (adserver/server.py), in lower case only:
# names are folders, and macOS and Windows don't tell Ad from ad.
NAME = re.compile(r"[a-z0-9_-]{1,64}")
# Folders that are not a named ad: the ad server's default one, and the
# programme's bridge output (out/bridge/content/).
RESERVED = ("default", "content")


def is_name(name):
    return isinstance(name, str) and bool(NAME.fullmatch(name)) and name not in RESERVED


def read(ids):
    """ids: ids.json's content. {name: the HAND type changed, or None}, in the list's order."""
    ads = ids.get("demo_ads")
    if not isinstance(ads, dict):
        raise ValueError("ids.json has no demo_ads")
    for name, entry in ads.items():
        if not is_name(name):
            raise ValueError(f"demo_ads in ids.json: {name!r} can't be an ad's name (up to 64 lowercase letters, "
                             f"digits, _ or -, and not {' or '.join(RESERVED)})")
        if not isinstance(entry, dict) or set(entry) != {"changed"} or entry["changed"] not in (None, *TYPES):
            raise ValueError(f'demo_ads in ids.json: {name} must be {{"changed": null}} or one of {", ".join(TYPES)}')
    if LEGIT not in ads or ads[LEGIT]["changed"] is not None:
        raise ValueError(f'demo_ads in ids.json needs "{LEGIT}": {{"changed": null}}')
    return {name: entry["changed"] for name, entry in ads.items()}
