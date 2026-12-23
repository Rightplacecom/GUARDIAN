from backend import main as engine


MODEL = engine.load_existing_model()
RULES = engine.load_rules()


def inspect(prompt: str) -> tuple[list[dict[str, str]], int, str]:
    findings = engine.detect_sensitive_data(prompt, RULES)
    prediction, confidence, _ = engine.classify_prompt(MODEL, prompt)
    risk, decision = engine.calculate_risk(findings, str(prediction), confidence)
    return findings, risk, decision


def categories(prompt: str) -> set[str]:
    findings, _, _ = inspect(prompt)
    return {finding["category"] for finding in findings}


def test_safe_prompt_is_safe() -> None:
    findings, risk, decision = inspect("Explain binary search with a short example.")
    assert findings == []
    assert risk < 25
    assert decision == "SAFE"


def test_detects_email() -> None:
    assert "EMAIL" in categories("Please contact me at guardian.user@example.invalid")


def test_detects_indian_phone_number() -> None:
    assert "PHONE" in categories("Call me at +91 9876543210")


def test_detects_aadhaar_number() -> None:
    assert "AADHAAR" in categories("Aadhaar: 1234 5678 9012")


def test_detects_password() -> None:
    assert "PASSWORD" in categories("password: fake-example-pass")


def test_detects_api_key() -> None:
    assert "API_KEY" in categories("api_key=local-test-key-123")


def test_detects_complete_private_key_block() -> None:
    prompt = (
        "-----BEGIN PRIVATE KEY-----\n"
        "synthetic-private-key-material\n"
        "-----END PRIVATE KEY-----"
    )
    findings = engine.detect_sensitive_data(prompt, RULES)
    assert any(
        finding["category"] == "PRIVATE_KEY"
        and "synthetic-private-key-material" in finding["value"]
        for finding in findings
    )


def test_detects_financial_information() -> None:
    assert "PAYMENT_CARD" in categories(
        "Credit card number: 4111 1111 1111 1111"
    )
    assert "BANK_ACCOUNT" in categories("Bank account number: 123456789012")


def test_detects_confidential_information() -> None:
    assert "CONFIDENTIAL_DATA" in categories(
        "Please analyze this confidential internal report."
    )


def test_explicit_block_rule_wins_at_low_numeric_risk() -> None:
    risk, decision = engine.calculate_risk(
        [{"severity": "LOW", "action": "BLOCK"}],
        "SAFE",
        0.9,
    )
    assert risk == 0
    assert decision == "BLOCKED"


def test_risk_thresholds_match_policy() -> None:
    warning_risk, warning = engine.calculate_risk(
        [{"severity": "MEDIUM", "action": "WARN"}],
        "SAFE",
        0.9,
    )
    blocked_risk, blocked = engine.calculate_risk(
        [{"severity": "HIGH", "action": "WARN"}],
        "SAFE",
        0.9,
    )
    assert (warning_risk, warning) == (25, "WARNING")
    assert (blocked_risk, blocked) == (50, "BLOCKED")
