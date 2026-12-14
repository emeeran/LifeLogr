"""Frozen-build child-process env: the bundle's LD_LIBRARY_PATH must not leak
into tesseract/ffmpeg (it broke OCR with an OPENSSL version mismatch)."""

from app.core.frozen_env import restore_system_library_path


def test_noop_when_not_frozen():
    env = {"LD_LIBRARY_PATH": "/tmp/_MEI1", "LD_LIBRARY_PATH_ORIG": "/opt/lib"}
    assert restore_system_library_path(env, frozen=False) is False
    assert env["LD_LIBRARY_PATH"] == "/tmp/_MEI1"


def test_restores_user_original_value():
    env = {"LD_LIBRARY_PATH": "/tmp/_MEI1:/opt/lib", "LD_LIBRARY_PATH_ORIG": "/opt/lib"}
    assert restore_system_library_path(env, frozen=True) is True
    assert env["LD_LIBRARY_PATH"] == "/opt/lib"


def test_drops_bundle_path_when_user_had_none():
    env = {"LD_LIBRARY_PATH": "/tmp/_MEI1", "PATH": "/usr/bin"}
    assert restore_system_library_path(env, frozen=True) is True
    assert "LD_LIBRARY_PATH" not in env
    assert env["PATH"] == "/usr/bin"


def test_unchanged_env_reports_false():
    assert restore_system_library_path({"PATH": "/usr/bin"}, frozen=True) is False
