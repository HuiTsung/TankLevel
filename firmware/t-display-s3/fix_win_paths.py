"""Shorten Windows include/library paths to avoid GCC CreateProcess 32KB limit.

When multiple versions of framework-arduinoespressif32 coexist in PlatformIO,
the older 2.x framework directory gets a long version suffix, causing the
~200 ESP32-S3 SDK -I flags to exceed Windows' 32,767-character command limit.
"""

import ctypes
import os
import sys

Import("env", "projenv")  # noqa: F821


def _short_path(raw: str) -> str:
    if not raw or not os.path.exists(raw):
        return raw
    buf = ctypes.create_unicode_buffer(1024)
    length = ctypes.windll.kernel32.GetShortPathNameW(raw, buf, len(buf))
    if 0 < length < len(buf) and len(buf.value) < len(raw):
        return buf.value
    return raw


def _shorten_var(target_env, key: str) -> None:
    items = target_env.get(key)
    if not items:
        return
    shortened = []
    for item in items:
        expanded = target_env.subst(str(item))
        shortened.append(_short_path(expanded))
    target_env.Replace(**{key: shortened})


if sys.platform == "win32":
    for target in (env, projenv):  # noqa: F821
        _shorten_var(target, "CPPPATH")
        _shorten_var(target, "LIBPATH")
