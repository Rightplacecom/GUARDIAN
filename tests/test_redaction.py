from backend import main as engine


RULES = engine.load_rules()


def test_redacts_sensitive_values_without_leaking_private_key_body() -> None:
    prompt = (
        "Email guardian.user@example.invalid and password: fake-pass. "
        "Key: -----BEGIN PRIVATE KEY-----\n"
        "synthetic-private-key-material\n"
        "-----END PRIVATE KEY-----"
    )
    findings = engine.detect_sensitive_data(prompt, RULES)
    redacted = engine.redact_prompt(prompt, findings)

    assert "guardian.user@example.invalid" not in redacted
    assert "fake-pass" not in redacted
    assert "synthetic-private-key-material" not in redacted
    assert redacted.count("[SENSITIVE_DATA]") >= 3
