"""
lambda_handler.py

The ad server as an AWS Lambda behind a Function URL: the public URL that
MediaTailor (SSAI) and vast-2-sgai (SGAI) call. Same answers as server.py,
which is the same code on localhost.

  handler = lambda_handler.handler

It has no local files, so both settings come from the environment (infra/
sets them):

  BRIDGE_OUTPUT   where the bridge output is, normally s3://bucket/bridge
  AD_MEDIA_BASE   where the packaged ad is served from
  AD_CANDIDATES   the ads the ad call's cast is compared with (server.py),
                  comma-separated; none when unset
"""

import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server  # noqa: E402
import source  # noqa: E402

_read_hand_ids = None


def respond(event, read_hand_ids, media_base, candidates=()):
    """event is a Function URL request (payload format 2.0)."""
    def reply(status, body, content_type):
        return {"statusCode": status, "headers": {"Content-Type": content_type, **server.HEADERS}, "body": body}

    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    if method != "GET":
        return reply(405, "method not allowed\n", server.TEXT)
    return reply(*server.answer(read_hand_ids, media_base, event.get("rawPath", "/"),
                                event.get("rawQueryString", ""), candidates=candidates))


def _ms(start, end):
    return round((end - start) * 1000)


def _reader():
    """The bridge output reader, created once per execution environment."""
    global _read_hand_ids
    if _read_hand_ids is None:
        started = time.perf_counter()
        _read_hand_ids = source.reader(os.environ["BRIDGE_OUTPUT"])
        print(f"timing: reader {_ms(started, time.perf_counter())} ms")
    return _read_hand_ids


def handler(event, context):
    read_hand_ids = _reader()
    started = time.perf_counter()
    candidates = server.candidates_of(os.environ.get("AD_CANDIDATES", ""))
    response = respond(event, read_hand_ids, os.environ["AD_MEDIA_BASE"], candidates)
    # MediaTailor gives up after ~3 s: say where a slow answer spent its time.
    print(f"timing: answer {_ms(started, time.perf_counter())} ms")
    return response


# Create the reader now, in the Lambda's init phase, not in the first request.
# For s3:// that is importing boto3 and making its client: ~2.6 s of a cold
# first request at 256 MB, past MediaTailor's ~3 s timeout (#170).
if "BRIDGE_OUTPUT" in os.environ:
    _reader()
