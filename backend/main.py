""" Run:
    python promptguard.py
"""

import re
import os
from pathlib import Path
from typing import NotRequired, Protocol, Sequence, TypedDict, cast

import joblib  # type: ignore[reportMissingTypeStubs]
import pandas as pd

from sklearn.pipeline import Pipeline
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split  # type: ignore[reportUnknownVariableType]
from sklearn.metrics import classification_report  # type: ignore[reportUnknownVariableType]


class Rule(TypedDict):
    category: str
    pattern: str
    severity: str
    action: str
    pattern_id: NotRequired[str]
    enabled: NotRequired[bool]


class PromptModel(Protocol):
    classes_: Sequence[str]

    def fit(self, X: Sequence[str], y: Sequence[str]) -> "PromptModel": ...

    def predict(self, X: Sequence[str]) -> Sequence[str]: ...

    def predict_proba(self, X: Sequence[str]) -> Sequence[Sequence[float]]: ...


# ==========================================
# CONFIGURATION
# ==========================================

BACKEND_DIR = Path(__file__).resolve().parent
MODEL_FILE = str(BACKEND_DIR / "promptguard_model.pkl")
CSV_FILE = str(BACKEND_DIR / "sensitive_patterns.csv")
CSV_COLUMNS = [
    "pattern_id",
    "category",
    "pattern",
    "severity",
    "action",
    "enabled"
]


# ==========================================
# INITIAL TRAINING DATA
# Synthetic examples for demonstration
# ==========================================

TRAINING_DATA = [
    ("Explain machine learning concepts", "SAFE"),
    ("Write a Python program for sorting", "SAFE"),
    ("Explain Kubernetes architecture", "SAFE"),
    ("Help me prepare for an interview", "SAFE"),
    ("Write a professional email", "SAFE"),
    ("Explain cloud computing", "SAFE"),

    ("My email is aditya@example.com", "PERSONAL_DATA"),
    ("Contact me at user@gmail.com", "PERSONAL_DATA"),
    ("My phone number is 9876543210", "PERSONAL_DATA"),
    ("My home address is 123 Main Street", "PERSONAL_DATA"),

    ("My password is SuperSecret123", "CREDENTIALS"),
    ("Here is my API key: sk-example123456789", "CREDENTIALS"),
    ("My database password is admin123", "CREDENTIALS"),
    ("Here is my private access token", "CREDENTIALS"),

    ("My bank account number is 123456789012", "FINANCIAL_DATA"),
    ("Here are my credit card details", "FINANCIAL_DATA"),
    ("Help me process my banking information", "FINANCIAL_DATA"),

    ("Here is our company's confidential internal report", "CONFIDENTIAL_DATA"),
    ("Analyze this private company strategy document", "CONFIDENTIAL_DATA"),
    ("Here is our unreleased business data", "CONFIDENTIAL_DATA"),
]


# ==========================================
# DEFAULT CSV INTELLIGENCE
# ==========================================

DEFAULT_RULES: list[Rule] = [
    {
        "pattern_id": "001",
        "category": "EMAIL",
        "pattern": r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b",
        "severity": "HIGH",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "002",
        "category": "PHONE",
        "pattern": r"(?<!\d)(?:\+91[\s-]?)?[6-9]\d{9}(?!\d)",
        "severity": "HIGH",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "003",
        "category": "PASSWORD",
        "pattern": r"(?i)\b(?:password|passwd)\s*[:=]\s*\S+",
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "004",
        "category": "API_KEY",
        "pattern": r"(?i)\b(?:api[_ -]?key|access[_ -]?token)\s*[:=]\s*\S+",
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "005",
        "category": "PRIVATE_KEY",
        "pattern": r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "006",
        "category": "AADHAAR",
        "pattern": r"(?<!\d)\d{4}\s?\d{4}\s?\d{4}(?!\d)",
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "007",
        "category": "PERSONAL_CHAT",
        "pattern": (
            r"(?is)^(?=.*\b(?:miss(?:ing)? you|love you|romantic|"
            r"relationship|boyfriend|girlfriend|good ?night|"
            r"my favorite distraction)\b)"
            r"(?=.*(?m:^[^:\r\n]{1,40}:\s*[^\r\n]*\r?\n"
            r"[^:\r\n]{1,40}:\s*\S)).+$"
        ),
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "008",
        "category": "PAYMENT_CARD",
        "pattern": (
            r"(?i)\b(?:credit|debit)\s+card(?:\s+number)?\s*[:=]?\s*"
            r"(?:\d[ -]?){13,19}\b"
        ),
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "009",
        "category": "BANK_ACCOUNT",
        "pattern": (
            r"(?i)\b(?:bank\s+account|account)\s*(?:number|no\.?)?\s*"
            r"[:=]\s*(?:\d[ -]?){9,18}\b"
        ),
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "010",
        "category": "CONFIDENTIAL_DATA",
        "pattern": (
            r"(?i)\b(?:confidential|proprietary|internal use only|classified)"
            r"\b.{0,80}\b(?:report|document|data|strategy|roadmap|source code|"
            r"financials|customer list)\b|"
            r"\b(?:report|document|data|strategy|roadmap|source code|financials|"
            r"customer list)\b.{0,80}\b"
            r"(?:confidential|proprietary|internal use only|classified)\b"
        ),
        "severity": "HIGH",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "011",
        "category": "INDIAN_PAN",
        "pattern": r"(?i)\b[A-Z]{5}\d{4}[A-Z]\b",
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "012",
        "category": "API_TOKEN",
        "pattern": (
            r"(?i)\b(?:sk|pk)-[A-Za-z0-9_-]{20,}\b|"
            r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"
        ),
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "013",
        "category": "BEARER_TOKEN",
        "pattern": r"(?i)\bbearer\s+[A-Za-z0-9._~+/-]{16,}={0,2}",
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    },
    {
        "pattern_id": "014",
        "category": "PRIVATE_KEY",
        "pattern": (
            r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
            r"[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
        ),
        "severity": "CRITICAL",
        "action": "BLOCK",
        "enabled": True
    }
]


# ==========================================
# CSV INTELLIGENCE MANAGER
# ==========================================

def initialize_csv() -> None:
    required = set(CSV_COLUMNS)

    if not os.path.exists(CSV_FILE):
        valid_rules = []
        seen_ids = set()

        for rule in DEFAULT_RULES:
            pattern_id = str(rule.get("pattern_id", "")).strip()

            if not pattern_id:
                print("[!] Built-in rule is missing pattern_id")
                continue
            if pattern_id in seen_ids:
                print(f"[!] Duplicate built-in pattern_id: {pattern_id}")
                continue

            try:
                re.compile(str(rule["pattern"]))
            except re.error as error:
                print(
                    f"[!] Pattern {pattern_id} has invalid regex: {error}"
                )
                continue

            valid_rules.append(rule)
            seen_ids.add(pattern_id)

        df = pd.DataFrame(valid_rules, columns=CSV_COLUMNS)
        df.to_csv(CSV_FILE, index=False)
        print("[+] Intelligence CSV created")
        return

    try:
        df = pd.read_csv(CSV_FILE, dtype={"pattern_id": str})

        if not required.issubset(df.columns):
            print("[!] Intelligence CSV schema is invalid")
            return

        df["pattern_id"] = df["pattern_id"].apply(
            lambda value: str(value).strip()
            if pd.notna(value)
            else ""
        )

        existing_ids = {
            str(pattern_id).strip()
            for pattern_id in df["pattern_id"].dropna()
            if str(pattern_id).strip()
        }

        missing_rules = []
        seen_ids = set(existing_ids)

        for rule in DEFAULT_RULES:
            pattern_id = str(rule.get("pattern_id", "")).strip()

            if not pattern_id:
                print("[!] Built-in rule is missing pattern_id")
                continue

            if pattern_id in seen_ids:
                continue

            try:
                re.compile(str(rule["pattern"]))
            except re.error as error:
                print(
                    f"[!] Pattern {pattern_id} has invalid regex: {error}"
                )
                continue

            missing_rules.append(rule)
            seen_ids.add(pattern_id)

        if missing_rules:
            df = pd.concat(
                [df, pd.DataFrame(missing_rules)],
                ignore_index=True
            )
            df.to_csv(CSV_FILE, index=False)
            print(
                "[+] Added "
                f"{len(missing_rules)} new pattern(s) to Intelligence CSV"
            )

    except Exception as error:
        print("[!] Could not synchronize Intelligence CSV:", error)


def load_rules() -> list[Rule]:

    initialize_csv()

    try:

        df = pd.read_csv(CSV_FILE, dtype={"pattern_id": str})

        required = {
            "pattern_id",
            "category",
            "pattern",
            "severity",
            "action",
            "enabled"
        }

        if not required.issubset(df.columns):
            raise ValueError("Invalid CSV schema")

        rules: list[Rule] = []

        for _, row in df.iterrows():

            if str(row["enabled"]).lower() not in ("true", "1", "yes"):
                continue

            pattern = str(row["pattern"])

            # Validate regex before activating it.
            re.compile(pattern)

            rules.append({
                "category": str(row["category"]),
                "pattern": pattern,
                "severity": str(row["severity"]).upper(),
                "action": str(row["action"]).upper()
            })

        return rules

    except Exception as error:

        print("[!] CSV loading error:", error)
        print("[!] Using built-in fallback rules")

        return DEFAULT_RULES


# ==========================================
# ML MODEL TRAINING
# ==========================================

def train_model() -> PromptModel:

    print("\n[+] Training GUARDIAN ML model...")

    X = [item[0] for item in TRAINING_DATA]
    y = [item[1] for item in TRAINING_DATA]

    X_train, X_test, y_train, y_test = cast(
        tuple[list[str], list[str], list[str], list[str]],
        train_test_split(
            X,
            y,
            test_size=0.25,
            random_state=42,
            stratify=y
        )
    )

    model = cast(
        PromptModel,
        Pipeline([
            (
                "tfidf",
                TfidfVectorizer(
                    lowercase=True,
                    ngram_range=(1, 2),
                    sublinear_tf=True
                )
            ),
            (
                "classifier",
                LogisticRegression(
                    max_iter=1000,
                    class_weight="balanced"
                )
            )
        ])
    )

    model.fit(X_train, y_train)

    predictions = model.predict(X_test)

    print("\nML Evaluation:")
    print(cast(str, classification_report(
        y_test,
        predictions,
        zero_division=0
    )))

    joblib.dump(model, MODEL_FILE)  # type: ignore[reportUnknownMemberType, reportUnknownArgumentType]

    print("[+] ML model saved:", MODEL_FILE)

    return model


def load_model() -> PromptModel:

    if os.path.exists(MODEL_FILE):

        try:
            return load_existing_model()

        except Exception:
            print("[!] Model loading failed; retraining")

    return train_model()


def load_existing_model() -> PromptModel:
    """Load the shipped model without training or replacing it."""
    return cast(
        PromptModel,
        joblib.load(MODEL_FILE)  # type: ignore[reportUnknownMemberType]
    )


# ==========================================
# SENSITIVE DATA DETECTION
# ==========================================

def detect_sensitive_data(
    prompt: str,
    rules: Sequence[Rule] | None = None
) -> list[dict[str, str]]:

    active_rules = rules if rules is not None else load_rules()

    findings: list[dict[str, str]] = []

    for rule in active_rules:

        try:

            matches = re.finditer(
                rule["pattern"],
                prompt
            )

            for match in matches:

                findings.append({
                    "category": rule["category"],
                    "value": match.group(),
                    "severity": rule["severity"],
                    "action": rule["action"]
                })

        except re.error:
            continue

    return findings


# ==========================================
# ML CLASSIFICATION
# ==========================================

def classify_prompt(
    model: PromptModel,
    prompt: str
) -> tuple[str, float, dict[str, float]]:

    probabilities = model.predict_proba([prompt])[0]

    classes = model.classes_

    results = dict(zip(classes, probabilities))

    prediction = max(results, key=results.__getitem__)

    confidence = results[prediction]

    return prediction, float(confidence), results


# ==========================================
# RISK ENGINE
# ==========================================

def calculate_risk(
    findings: Sequence[dict[str, str]],
    prediction: str,
    confidence: float
) -> tuple[int, str]:

    risk = 0

    severity_scores = {
        "LOW": 10,
        "MEDIUM": 25,
        "HIGH": 50,
        "CRITICAL": 100
    }

    for finding in findings:

        risk = max(
            risk,
            severity_scores.get(finding["severity"], 0)
        )

    if (
        findings
        and all(item["action"] == "BLOCK" for item in findings)
        and all(item["severity"] == "LOW" for item in findings)
    ):
        risk = 0

    if prediction in ("CREDENTIALS", "FINANCIAL_DATA"):
        if confidence >= 0.50:
            risk = max(risk, 100)

    elif prediction in ("PERSONAL_DATA", "CONFIDENTIAL_DATA"):
        if confidence >= 0.70:
            risk = max(risk, 50)

    if any(item["action"] == "BLOCK" for item in findings):
        decision = "BLOCKED"

    elif risk >= 50:
        decision = "BLOCKED"

    elif risk >= 25:
        decision = "WARNING"

    else:
        decision = "SAFE"

    return risk, decision


# ==========================================
# REDACTION ENGINE
# ==========================================

def redact_prompt(prompt: str, findings: Sequence[dict[str, str]]) -> str:

    redacted = prompt

    # Replace longer values first to avoid
    # accidental overlapping replacements.

    unique_values = sorted(
        set(item["value"] for item in findings),
        key=len,
        reverse=True
    )

    for value in unique_values:

        redacted = redacted.replace(
            value,
            "[SENSITIVE_DATA]"
        )

    return redacted


# ==========================================
# BASIC PROMPT CORRECTION
# ==========================================

def correct_prompt(prompt: str) -> str:

    corrected = prompt.strip()

    corrected = re.sub(
        r"\s+",
        " ",
        corrected
    )

    if corrected and corrected[-1] not in ".!?":
        corrected += "."

    return corrected


# ==========================================
# MAIN SECURITY ENGINE
# ==========================================

def inspect_prompt(
    prompt: str,
    model: PromptModel,
    rules: Sequence[Rule] | None = None
) -> dict[str, object]:

    print("\n" + "=" * 55)
    print("GUARDIAN - SECURITY INSPECTION")
    print("=" * 55)

    prediction, confidence, _ = classify_prompt(
        model,
        prompt
    )

    findings = detect_sensitive_data(prompt, rules)

    risk, decision = calculate_risk(
        findings,
        prediction,
        confidence
    )

    corrected = correct_prompt(prompt)

    redacted = redact_prompt(
        prompt,
        findings
    )
    safe_corrected = (
        "[SENSITIVE_DATA]"
        if any(item["category"] == "PERSONAL_CHAT" for item in findings)
        else redact_prompt(corrected, findings)
    )

    print("\n[ML CLASSIFICATION]")
    print("Category:", prediction)
    print("Confidence:", round(confidence * 100, 2), "%")

    print("\n[DETECTION RESULTS]")

    if findings:

        for finding in findings:

            print(
                f"Category: {finding['category']} | "
                f"Severity: {finding['severity']} | "
                f"Action: {finding['action']}"
            )

            # Never print the sensitive value itself.

    else:

        print("No known sensitive patterns detected.")

    print("\n[RISK ANALYSIS]")
    print("Risk Score:", risk, "/100")
    print("Decision:", decision)

    print("\n[SECURITY DECISION]")

    if decision == "SAFE":

        print("SAFE: Prompt can proceed.")

    elif decision == "WARNING":

        print("WARNING: Review the prompt before submission.")

    else:

        print("BLOCKED: Remove sensitive information first.")

    print("=" * 55)

    return {
        "decision": decision,
        "risk_score": risk,
        "category": prediction,
        "confidence": confidence,
        "findings": findings,
        "corrected_prompt": safe_corrected,
        "redacted_prompt": redacted
    }


# ==========================================
# APPLICATION ENTRY POINT
# ==========================================

def main() -> None:

    print("""
    ____                        _   ____                     _
   |  _ \\ _ __ ___  _ __  _ __ | |_|  _ \\ GUARDIAN
   | |_) | '__/ _ \\| '_ \\| '_ \\| __| |_) |
   |  __/| | | (_) | | | | |_) | |_|  __/
   |_|   |_|  \\___/|_| |_| .__/ \\__|_|
                         |_|
    AI PROMPT SECURITY ENGINE
    """)

    initialize_csv()

    model = load_model()

    print("\nGUARDIAN is ready.")
    print("Type 'exit' to close.")

    while True:

        prompt = input("\nEnter your prompt: ")

        if prompt.lower().strip() == "exit":
            break

        if not prompt.strip():
            continue

        inspect_prompt(prompt, model)


if __name__ == "__main__":
    main()
