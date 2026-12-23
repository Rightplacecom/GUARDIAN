from fastapi.testclient import TestClient

from backend import guardian_api


EXTENSION_ORIGIN = f"chrome-extension://{'a' * 32}"


def post_prompt(client: TestClient, prompt: str):
    return client.post(
        "/inspect",
        json={"prompt": prompt},
        headers={"Origin": EXTENSION_ORIGIN},
    )


def test_health_reports_loaded_components() -> None:
    with TestClient(guardian_api.app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {
        "api_status": "ok",
        "model_status": "ready",
        "rule_engine_status": "ready",
    }


def test_inspect_returns_safe_finding_metadata_only() -> None:
    prompt = "Email guardian.user@example.invalid"
    with TestClient(guardian_api.app) as client:
        response = post_prompt(client, prompt)

    assert response.status_code == 200
    result = response.json()
    assert result["decision"] == "BLOCKED"
    assert result["risk_score"] >= 50
    assert result["findings"][0]["category"] == "EMAIL"
    assert all("value" not in finding for finding in result["findings"])
    assert "guardian.user@example.invalid" not in response.text


def test_blank_and_malformed_requests_are_rejected() -> None:
    with TestClient(guardian_api.app) as client:
        blank = post_prompt(client, "   ")
        malformed = client.post(
            "/inspect",
            content="{",
            headers={
                "Content-Type": "application/json",
                "Origin": EXTENSION_ORIGIN,
            },
        )
    assert blank.status_code == 422
    assert malformed.status_code == 422


def test_inspection_requires_extension_origin() -> None:
    with TestClient(guardian_api.app) as client:
        response = client.post("/inspect", json={"prompt": "hello"})
    assert response.status_code == 403


def test_inspection_accepts_extension_when_id_is_not_configured(monkeypatch) -> None:
    monkeypatch.delenv("GUARDIAN_EXTENSION_ID", raising=False)
    with TestClient(guardian_api.app) as client:
        response = post_prompt(client, "Explain binary search.")
    assert response.status_code == 200


def test_unavailable_model_fails_closed() -> None:
    with TestClient(guardian_api.app) as client:
        original_model = guardian_api.app.state.model
        guardian_api.app.state.model = None
        try:
            response = post_prompt(client, "Explain binary search.")
        finally:
            guardian_api.app.state.model = original_model
    assert response.status_code == 503
