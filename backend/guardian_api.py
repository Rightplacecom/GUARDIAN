"""Local-only HTTP API for GUARDIAN prompt inspection."""

from __future__ import annotations

import logging
import os
import re
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

from backend import main as engine


LOGGER = logging.getLogger("guardian.api")
MAX_PROMPT_LENGTH = 12_000
EXTENSION_ID_PATTERN = re.compile(r"^[a-p]{32}$")
FINDING_REASONS = {
    "EMAIL": "Email address detected.",
    "PHONE": "Indian mobile number detected.",
    "PASSWORD": "Password-like credential detected.",
    "API_KEY": "Labeled API key or access token detected.",
    "API_TOKEN": "API token pattern detected.",
    "BEARER_TOKEN": "Bearer token detected.",
    "PRIVATE_KEY": "Private key block detected.",
    "AADHAAR": "Aadhaar-like 12-digit number detected.",
    "INDIAN_PAN": "Indian PAN identifier detected.",
    "PAYMENT_CARD": "Payment card number detected.",
    "BANK_ACCOUNT": "Bank account number detected.",
    "CONFIDENTIAL_DATA": "Confidential or proprietary material indicated.",
    "PERSONAL_CHAT": "Personal conversation content matched a configured rule.",
}


def extension_origin() -> str | None:
    extension_id = os.environ.get("GUARDIAN_EXTENSION_ID", "").strip()
    if not EXTENSION_ID_PATTERN.fullmatch(extension_id):
        return None
    return f"chrome-extension://{extension_id}"


class InspectRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=MAX_PROMPT_LENGTH)

    @field_validator("prompt")
    @classmethod
    def reject_blank_prompt(cls, prompt: str) -> str:
        if not prompt.strip():
            raise ValueError("prompt must not be blank")
        return prompt


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.model = None
    app.state.rules = []
    app.state.model_status = "unavailable"
    app.state.rule_engine_status = "unavailable"

    try:
        if not os.path.isfile(engine.MODEL_FILE):
            raise FileNotFoundError("model artifact is missing")
        app.state.model = engine.load_existing_model()
        app.state.model_status = "ready"
    except Exception as error:
        LOGGER.error("Model unavailable (%s).", type(error).__name__)

    try:
        app.state.rules = engine.load_rules()
        app.state.rule_engine_status = "ready" if app.state.rules else "unavailable"
    except Exception as error:
        LOGGER.error("Rule engine unavailable (%s).", type(error).__name__)

    yield


app = FastAPI(
    title="GUARDIAN Local Prompt Security API",
    version="1.0.0",
    lifespan=lifespan,
)

allowed_origin = extension_origin()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[allowed_origin] if allowed_origin else [],
    allow_origin_regex=None if allowed_origin else r"^chrome-extension://[a-p]{32}$",
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


async def require_extension_origin(request: Request) -> None:
    expected_origin = extension_origin()
    request_origin = request.headers.get("origin")
    if expected_origin:
        authorized = request_origin == expected_origin
    else:
        authorized = bool(
            request_origin
            and request_origin.startswith("chrome-extension://")
            and EXTENSION_ID_PATTERN.fullmatch(request_origin.removeprefix("chrome-extension://"))
        )
    if not authorized:
        raise HTTPException(
            status_code=403,
            detail="GUARDIAN extension origin is not authorized.",
        )


@app.get("/health")
async def health() -> dict[str, str]:
    model_status = getattr(app.state, "model_status", "unavailable")
    rule_status = getattr(app.state, "rule_engine_status", "unavailable")
    overall_status = (
        "ok" if model_status == "ready" and rule_status == "ready" else "degraded"
    )
    return {
        "api_status": overall_status,
        "model_status": model_status,
        "rule_engine_status": rule_status,
    }


@app.post("/inspect", dependencies=[Depends(require_extension_origin)])
async def inspect(
    request: InspectRequest,
    http_request: Request,
) -> dict[str, object]:
    model = getattr(http_request.app.state, "model", None)
    rules = getattr(http_request.app.state, "rules", [])
    if model is None or not rules:
        raise HTTPException(
            status_code=503,
            detail="GUARDIAN inspection engine is unavailable.",
        )

    try:
        prediction, confidence, _ = engine.classify_prompt(model, request.prompt)
        findings = engine.detect_sensitive_data(request.prompt, rules)
        risk_score, decision = engine.calculate_risk(
            findings,
            str(prediction),
            float(confidence),
        )
        corrected_prompt = engine.correct_prompt(request.prompt)
        redacted_prompt = engine.redact_prompt(request.prompt, findings)
        if any(finding["category"] == "PERSONAL_CHAT" for finding in findings):
            corrected_prompt = "[SENSITIVE_DATA]"
        else:
            corrected_prompt = engine.redact_prompt(corrected_prompt, findings)

        safe_findings = [
            {
                "category": finding["category"],
                "severity": finding["severity"],
                "action": finding["action"],
                "reason": FINDING_REASONS.get(
                    finding["category"], "Sensitive-data rule matched."
                ),
            }
            for finding in findings
        ]
    except Exception as error:
        LOGGER.error("Prompt inspection failed (%s).", type(error).__name__)
        raise HTTPException(
            status_code=500,
            detail="GUARDIAN could not inspect this prompt.",
        ) from error

    category = safe_findings[0]["category"] if safe_findings else str(prediction)
    return {
        "decision": decision,
        "risk_score": risk_score,
        "category": category,
        "confidence": float(confidence),
        "findings": safe_findings,
        "corrected_prompt": corrected_prompt,
        "redacted_prompt": redacted_prompt,
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "backend.guardian_api:app",
        host="127.0.0.1",
        port=8765,
        access_log=False,
        log_level="warning",
    )
