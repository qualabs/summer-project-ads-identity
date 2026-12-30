"""
hls.py

The attribute list of an HLS tag (RFC 8216, section 4.2), read the same way
by content/playlist.py and sgai/make_sgai.py. It imports nothing else, so
make_sgai.py uses it without the content's own dependencies (threefive).
"""

import re

# NAME=value. A quoted value can hold commas and equals signs (CODECS, or an
# interstitial's X-ASSET-LIST): the quoted form is tried first.
ATTRIBUTE = re.compile(r'([A-Z0-9-]+)=("[^"]*"|[^,]*)')


def attributes(line):
    """The attribute list of a tag as a dict, without the quotes."""
    return {k: v.strip('"') for k, v in ATTRIBUTE.findall(line.split(":", 1)[1])}
