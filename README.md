# GUARDIAN — PromptGuard AI

GUARDIAN is a local-first Chrome extension and Python service that checks AI prompts for sensitive information before submission. It combines the project's existing TF-IDF / Logistic Regression model with configurable CSV regular-expression rules. Prompts are sent only to the backend on `127.0.0.1`; there are no paid APIs, cloud services, or accounts.

> **Compatibility note:** Static interception is configured for ChatGPT (`chatgpt.com` and the legacy `chat.openai.com`), Gemini, and Claude. Chat websites change their editor markup; test the current site UI after installation. Other HTTP(S) sites can be enabled individually from the popup. GUARDIAN fails closed when an enabled inspection cannot be completed.

## Features

- Inspect prompts after a short typing pause and again at submission time.
- Intercept Enter, Send controls, and form submissions on configured sites.
- Allow safe prompts, ask for review on warnings, block explicit BLOCK rules, and offer redaction.
- Display category, risk, and rule reasons without displaying matched values.
- Keep decision counters and recent metadata in Chrome's local storage; prompt text is not stored.
- Load the shipped model and CSV rules once when the backend starts.
- Keep the API bound to loopback and require the configured Chrome extension origin for inspections.
- Support an opt-in per-site permission for other compatible AI chat pages.
- Provide dark/light popup themes and backend status.

## Architecture

```text
AI chat page
    │ content.js (typing preview + submit interception)
    ▼
Manifest V3 service worker (validates sender and response)
    │ HTTP on 127.0.0.1:8765; exact extension-origin check
    ▼
FastAPI (backend/guardian_api.py)
    ├── shipped model (backend/promptguard_model.pkl)
    └── cached CSV rules (backend/sensitive_patterns.csv)
    ▼
SAFE → submit | WARNING → review | BLOCKED → stop / redact and re-check
```

Prompt content is held in memory only for inspection and the active page. It is not written to extension storage or application logs. Inspection happens over local HTTP, not through an external service.

## Project layout

```text
GUARDIAN/
├── backend/
│   ├── guardian_api.py
│   ├── main.py
│   ├── promptguard_model.pkl
│   ├── requirements.txt
│   └── sensitive_patterns.csv
├── extension/
│   ├── manifest.json
│   ├── background.js
│   ├── content.js
│   ├── submission-gate.js
│   ├── validation.js
│   ├── popup.html
│   ├── popup.css
│   ├── popup.js
│   └── icons/
├── tests/
├── main.py                 # original CLI compatibility entry point
├── sensitive_patterns.csv  # original source asset
├── start_guardian.bat
└── README.md
```

The backend directory contains copies of the supplied model and CSV so the API is self-contained. The root `main.py` remains a compatibility entry point for the original CLI/import usage.

## Technology

- Chrome Extension Manifest V3, JavaScript, HTML5, CSS3, Chrome Storage and Scripting APIs
- Python, FastAPI, Uvicorn, Pydantic
- Existing scikit-learn TF-IDF / Logistic Regression model, joblib, pandas, and CSV regex rules
- pytest and Node's built-in test runner

All dependencies are free/open-source. GUARDIAN does not require paid APIs, hosting, databases, or authentication services.

## Windows installation

### 1. Set up Python

Install Python 3.10 or newer (the shipped scikit-learn version must be compatible with the Python environment). From the repository directory, run:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

The existing model is loaded as provided; the API does not retrain or overwrite it. `backend\promptguard_model.pkl` must remain beside `backend\main.py`. The model is a trusted local pickle artifact; do not replace it with an untrusted file.

### 2. Load the Chrome extension

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select the repository's `extension` folder.
4. Copy the extension ID shown on its card. The API uses this ID to accept `/inspect` requests only from this extension origin.

### 3. Start the local backend

Double-click `start_guardian.bat`, or in PowerShell:

```powershell
$env:GUARDIAN_EXTENSION_ID = "<the ID shown on chrome://extensions>"
.\.venv\Scripts\python.exe -m backend.guardian_api
```

The batch file optionally asks for the extension ID and binds Uvicorn to `127.0.0.1:8765`. For the simplest local setup, leave the ID blank; `/inspect` accepts requests only from a syntactically valid Chrome extension origin. For stricter access, enter the ID shown on `chrome://extensions`, which restricts inspections to that exact extension. Keep the terminal open while using the extension. A healthy local check is available at `http://127.0.0.1:8765/health`; it reports API, model, and rules status.

### 4. Verify the extension

Open the extension popup. It should show **CONNECTED** and **Protection is on**. On a supported AI site, enter a harmless prompt and verify its risk indicator; then test with synthetic example values only. A sensitive submission should be stopped until cancelled, redacted, or explicitly overridden when the result is only a warning.

On another HTTP(S) chat site, open the popup and choose **Enable site**. This requests host access for only that origin. Revoke the grant from the popup with **Disable site** or from Chrome's extension site-access settings.

## API

### `GET /health`

Returns `api_status`, `model_status`, and `rule_engine_status`. The endpoint does not return prompt data.

### `POST /inspect`

Request body:

```json
{"prompt": "Explain a general programming concept"}
```

The prompt must contain 1–12,000 non-whitespace characters. Responses include `decision`, `risk_score`, `category`, `confidence`, sanitized `findings`, `corrected_prompt`, and `redacted_prompt`. Finding objects contain category, severity, action, and a reason, but never the matched value.

Risk bands: 0–24 SAFE; 25–49 WARNING; 50–100 BLOCKED. An enabled rule with action `BLOCK` always blocks regardless of the numeric score. Detection combines deterministic rules with the existing model; the classifier alone is not the security boundary.

## Tests

From the repository root:

```powershell
.\.venv\Scripts\python.exe -m pytest -q
node --test tests\test_extension.js
```

The automated checks cover safe text, email, Indian phone numbers, Aadhaar-like identifiers, passwords, API keys, private-key blocks, payment/account data, confidential-material indicators, risk policy, redaction, API validation/authorization, unavailable models, malformed API responses, and the duplicate-submission gate.

### Manual browser checks

Automated tests do not establish that a changing third-party website's current UI has working selectors. After installing, manually test each current supported site:

1. Submit a harmless prompt and confirm it is sent once.
2. Enter a synthetic email/phone or fake credential, confirm the warning shows category/reason but not the value, then cancel.
3. Choose redaction and confirm the sanitized text is re-inspected before sending.
4. Stop the local backend, try to submit, and confirm the prompt is not sent.
5. Test Enter, the visible Send control, and dynamically rendered/reloaded chat input.

Do not use real credentials or personal data during testing. The UI can be verified on each site only by performing these checks in a real Chrome profile with that site's current interface.

## Troubleshooting

- **Backend offline:** Start the backend and check `/health`. The extension intentionally blocks submission if it cannot complete an inspection.
- **403 on `/inspect`:** Restart `start_guardian.bat` and enter the current extension ID from `chrome://extensions`. Reloading the unpacked extension or moving its folder can change its ID.
- **Model unavailable:** Confirm `backend\promptguard_model.pkl` exists and can be loaded in the installed scikit-learn environment. The API does not silently train a replacement.
- **Rules unavailable:** Check `backend\sensitive_patterns.csv` for the required columns (`pattern_id,category,pattern,severity,action,enabled`) and valid regular expressions. A missing CSV is initialized from built-in rules.
- **A site is not intercepted:** Confirm GUARDIAN is enabled and has site access. Site UI changes may need updated selectors; use the opt-in site permission only on pages where interception is desired.
- **No send button recognized:** GUARDIAN fails closed when it cannot identify a safe way to resume the site's submission. Use the site's visible send control after confirming it is covered or update the compatible site's markup handling.
- **Python dependency/model mismatch:** Use a fresh virtual environment and install the listed requirements; retain the supplied model artifact.

## Privacy and security

- The extension sends prompts only from the page to the local service at `127.0.0.1`; it has no analytics or third-party network endpoint.
- Inspection and prompt text are not persisted by GUARDIAN. Chrome local storage contains only protection preferences, counters, timestamps, categories, risk values, and site hostnames.
- Matched values are removed from API findings and never displayed in the dashboard. The rule engine uses matched values internally to produce a redacted prompt.
- The backend binds to loopback and requires the exact extension origin for inspections. CORS is restricted to that origin when the server starts. This mitigates browser-origin abuse but is not an authentication boundary against malicious software already running as the same local user.
- Disabling protection is an explicit user choice and allows normal site behavior without inspection. When protection is enabled, an unavailable or invalid inspection fails closed and tells the user the prompt was not sent.
- Regex and ML systems can have false positives and false negatives. Review redacted content and do not treat GUARDIAN as a substitute for organizational data-handling policy.
