# -*- coding: utf-8 -*-
import os
import pathlib
import sys
import tempfile

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
os.environ.setdefault("SMART_HOME_DB", str(pathlib.Path(tempfile.mkdtemp()) / "test.db"))
os.environ.setdefault("SMART_HOME_AUTH", "off")
os.environ.setdefault("SMART_HOME_SAMPLER", "off")
os.environ.setdefault("SMART_HOME_WEATHER_OFFLINE", "1")


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as c:
        yield c
