"""
Tests for hls.py: the attribute list of an HLS tag, which content/ and sgai/
both read.

  python -m unittest discover content
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import hls  # noqa: E402


class Attributes(unittest.TestCase):
    def test_names_and_values_without_the_quotes(self):
        line = ('#EXT-X-DATERANGE:ID="break-1",START-DATE="2026-01-01T00:00:06.000Z",'
                'DURATION=13.500,SCTE35-OUT=0xFC30')
        self.assertEqual(hls.attributes(line), {
            "ID": "break-1", "START-DATE": "2026-01-01T00:00:06.000Z",
            "DURATION": "13.500", "SCTE35-OUT": "0xFC30",
        })

    def test_a_comma_inside_quotes_stays_in_the_value(self):
        line = '#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=1280x720'
        self.assertEqual(hls.attributes(line), {
            "BANDWIDTH": "2000000", "CODECS": "avc1.64001f,mp4a.40.2", "RESOLUTION": "1280x720",
        })

    def test_an_equals_sign_and_a_comma_inside_quotes(self):
        # The interstitial's asset list: a URL with its own query
        line = '#EXT-X-DATERANGE:ID="b",X-ASSET-LIST="https://h.example/a?x=1,Y=2",X-RESUME-OFFSET=78.083'
        self.assertEqual(hls.attributes(line), {
            "ID": "b", "X-ASSET-LIST": "https://h.example/a?x=1,Y=2", "X-RESUME-OFFSET": "78.083",
        })


if __name__ == "__main__":
    unittest.main()
