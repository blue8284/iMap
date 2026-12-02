"""Shared pytest fixtures for iMap v2 API tests."""
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app.main import app  # noqa: E402


@pytest.fixture(scope="session")
def client_factory():
    """Return a factory creating independent TestClient sessions with lifespan initialized."""
    with TestClient(app) as base_client:
        yield lambda: TestClient(app)


def login_as(client: TestClient, username: str, passcode: str):
    res = client.post("/api/auth/login", json={"username": username, "passcode": passcode})
    assert res.status_code == 200, res.text
    return res.json()["user"]
