"""
vast.py

Builds the VAST the ad server returns (contract 2 in CONTRACTS.md) from the
hand_ids.json the bridge wrote. It never opens the video: everything about
the ad comes from that JSON, and the media URLs from the caller.

  build(hand_ids, media, schemes, eidr=None)  the VAST for one verified ad; eidr is the
                                              programme's, from the ad call (contract 2)
  empty()                                     the VAST for "no ad": what we answer when the
                                              bridge left no output, so the ad must not be served

The HAND IDs go in twice. <Extension type="hand-id"> is the readable form.
<Extension type="creative_signaling"> is the one MediaTailor copies into the
stitched playlist (as custom_vast_data, see contract 3): it is the only part
of a VAST that reaches the player on the SSAI path.
"""

import base64
import json
import xml.etree.ElementTree as ET

VERSION = "4.2"
AD_SYSTEM = "ads-identity-demo"
AD_ID_REGISTRY = "ad-id.org"
EXTENSION_TYPE = "hand-id"
SIGNALING_TYPE = "creative_signaling"  # the name MediaTailor looks for
XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'


def duration(seconds):
    """78.047 -> "00:01:18.047" (HH:MM:SS.mmm). Not rounded to whole seconds:
    vast-2-sgai copies it into the asset list's DURATION, and a rounded value
    can be longer than the ad."""
    ms = int(round(seconds * 1000))
    total, ms = divmod(ms, 1000)
    return f"{total // 3600:02d}:{total % 3600 // 60:02d}:{total % 60:02d}.{ms:03d}"


def hand_type(key):
    """"type02" -> "02"."""
    if not key.startswith("type") or not key[4:].isdigit():
        raise ValueError(f"unexpected HAND ID key: {key}")
    return key[4:]


def _serialize(root):
    ET.indent(root, space="  ")
    return XML_DECLARATION + ET.tostring(root, encoding="unicode") + "\n"


def signaling(hand, schemes, eidr=None):
    """The HAND IDs, and the programme's EIDR when there is one, as an SVTA2053
    payload, base64: the same shape as contract 3's X-AD-CREATIVE-SIGNALING,
    without the Ad-ID (MediaTailor writes that identifier itself, from the
    Creative's id). schemes is ids.json's svta2053.schemes."""
    identifiers = []
    for key in sorted(hand):
        hand_type(key)
        if not schemes.get(key):
            raise ValueError(f"no SVTA2053 scheme for {key} in ids.json")
        identifiers.append({"scheme": schemes[key], "value": hand[key]})
    if eidr:
        if not schemes.get("eidr"):
            raise ValueError("no SVTA2053 scheme for eidr in ids.json")
        identifiers.append({"scheme": schemes["eidr"], "value": eidr})
    payload = {"version": 1, "identifiers": identifiers}
    return base64.b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()


def empty():
    return _serialize(ET.Element("VAST", version=VERSION))


def build(hand_ids, media, schemes, eidr=None):
    """
    hand_ids  the parsed hand_ids.json
    media     {"mp4": url, "hls": url, "width": int, "height": int}
    schemes   ids.json's svta2053.schemes
    eidr      the programme's EIDR, from the ad call (whoever places the ad sends it), or None
    """
    ad_id = hand_ids["ad_id"]
    hand = hand_ids["hand"]
    for required in ("type01", "type02"):
        if not hand.get(required):
            raise ValueError(f"hand_ids.json has no {required}")
    seconds = hand_ids["source"]["duration"]
    if not seconds:
        raise ValueError("hand_ids.json has no duration")
    size = {"width": str(media["width"]), "height": str(media["height"])}

    root = ET.Element("VAST", version=VERSION)
    inline = ET.SubElement(ET.SubElement(root, "Ad", id=ad_id), "InLine")
    ET.SubElement(inline, "AdSystem").text = AD_SYSTEM
    ET.SubElement(inline, "AdTitle").text = f"HAND ID demo ad {ad_id}"
    # Empty: the demo has nothing to track, but VAST asks for the element and
    # MediaTailor refuses the whole answer without it.
    ET.SubElement(inline, "Impression")

    # id: MediaTailor takes the Ad-ID it signals from here, not from
    # UniversalAdId. Without it the identifier's value is empty.
    creative = ET.SubElement(ET.SubElement(inline, "Creatives"), "Creative", id=ad_id)
    ET.SubElement(creative, "UniversalAdId", idRegistry=AD_ID_REGISTRY).text = ad_id
    linear = ET.SubElement(creative, "Linear")
    ET.SubElement(linear, "Duration").text = duration(seconds)
    files = ET.SubElement(linear, "MediaFiles")
    ET.SubElement(files, "MediaFile", delivery="progressive", type="video/mp4", **size).text = media["mp4"]
    ET.SubElement(files, "MediaFile", delivery="streaming", type="application/x-mpegURL", **size).text = media["hls"]

    extensions = ET.SubElement(inline, "Extensions")
    extension = ET.SubElement(extensions, "Extension", type=EXTENSION_TYPE)
    for key in sorted(hand):
        ET.SubElement(extension, "HandId", type=hand_type(key)).text = hand_ids["resolver"] + hand[key]

    # In a CDATA node, as MediaTailor's documentation shows it. ElementTree
    # writes none, so it is put in after serializing; base64 needs no escaping.
    b64 = signaling(hand, schemes, eidr)
    ET.SubElement(extensions, "Extension", type=SIGNALING_TYPE).text = b64
    return _serialize(root).replace(f">{b64}</Extension>", f"><![CDATA[{b64}]]></Extension>")
