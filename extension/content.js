"use strict";

(() => {
  if (globalThis.__guardianContentInstalled) return;
  globalThis.__guardianContentInstalled = true;

  const MAX_PROMPT_LENGTH = 12000;
  const submissionGate = globalThis.GuardianSubmissionGate;
  if (!submissionGate) return;
  const bypassedElements = new WeakSet();
  const previewTimers = new WeakMap();
  const previewSequence = new WeakMap();
  let lastPromptField = null;
  let panelHost = null;
  let panelRoot = null;

  const FIELD_SELECTOR = [
    "textarea",
    'input:not([type]), input[type="text"], input[type="search"]',
    '[contenteditable="true"]',
    '[role="textbox"]'
  ].join(",");
  const SEND_SELECTOR = [
    "button[type='submit']",
    "[role='button']",
    "button[data-testid*='send' i]",
    "[aria-label*='send' i]",
    "[data-tooltip*='send' i]"
  ].join(",");

  function isPromptField(node) {
    if (!(node instanceof Element) || !node.matches(FIELD_SELECTOR)) return false;
    if (node.getAttribute("aria-disabled") === "true" || node.disabled) return false;
    const type = node.getAttribute("type");
    if (type && ["password", "email", "number", "file", "hidden"].includes(type.toLowerCase())) {
      return false;
    }
    return true;
  }

  function readPrompt(field) {
    if (field.isContentEditable || field.getAttribute("contenteditable") === "true") {
      return field.innerText || field.textContent || "";
    }
    return field.value || "";
  }

  function writePrompt(field, value) {
    if (field.isContentEditable || field.getAttribute("contenteditable") === "true") {
      field.innerText = value;
    } else {
      const prototype = field.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(field, value);
      else field.value = value;
    }
    field.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertReplacementText",
      data: value
    }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function findPromptField(container) {
    if (container) {
      const within = isPromptField(container) ? container : container.querySelector(FIELD_SELECTOR);
      if (within && isPromptField(within)) return within;
    }
    if (lastPromptField && lastPromptField.isConnected) return lastPromptField;
    const fields = Array.from(document.querySelectorAll(FIELD_SELECTOR)).filter(isPromptField);
    return fields.length ? fields[fields.length - 1] : null;
  }

  function isSendControl(control) {
    const label = [
      control.getAttribute("aria-label"),
      control.getAttribute("data-testid"),
      control.getAttribute("data-tooltip"),
      control.getAttribute("title"),
      control.innerText
    ].filter(Boolean).join(" ").toLowerCase();
    return /\bsend\b/.test(label) || control.matches("button[type='submit']");
  }

  function findSendControl(field) {
    const form = field.closest("form");
    const candidates = form
      ? Array.from(form.querySelectorAll(SEND_SELECTOR))
      : Array.from(document.querySelectorAll(SEND_SELECTOR));
    return candidates.find((candidate) =>
      isSendControl(candidate) && !candidate.disabled
    ) || null;
  }

  function requestBackground(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error("GUARDIAN background is unavailable."));
          return;
        }
        resolve(response);
      });
    });
  }

  function getPanel() {
    if (panelRoot) return panelRoot;
    panelHost = document.createElement("div");
    panelHost.id = "guardian-prompt-guard";
    panelHost.style.cssText = "all:initial;position:fixed;z-index:2147483647";
    panelRoot = panelHost.attachShadow({ mode: "closed" });
    document.documentElement.appendChild(panelHost);
    return panelRoot;
  }

  function clearPanel() {
    if (panelRoot) panelRoot.replaceChildren();
  }

  function showStatus(title, body, decision) {
    const root = getPanel();
    root.replaceChildren();
    const style = document.createElement("style");
    style.textContent = `
      .toast { position:fixed; right:20px; bottom:20px; width:min(340px,calc(100vw - 40px));
        box-sizing:border-box; padding:14px 16px; border-radius:14px; color:#f5f8ff;
        background:#151c2d; border:1px solid #34415d; box-shadow:0 12px 40px #0006;
        font:13px/1.45 system-ui,sans-serif; }
      .toast strong { display:block; margin-bottom:3px; font-size:14px; }
      .toast.safe { border-color:#25b98a; } .toast.warning { border-color:#e9a23b; }
      .toast.blocked,.toast.error { border-color:#e75462; }
      .muted { color:#b9c3d5; }
    `;
    const card = document.createElement("div");
    card.className = `toast ${decision || "error"}`;
    card.setAttribute("role", "status");
    card.setAttribute("aria-live", "polite");
    const heading = document.createElement("strong");
    heading.textContent = title;
    const text = document.createElement("span");
    text.className = "muted";
    text.textContent = body;
    card.append(heading, text);
    root.append(style, card);
  }

  function showReview(result, field, control, form, options) {
    const root = getPanel();
    root.replaceChildren();
    const style = document.createElement("style");
    style.textContent = `
      .backdrop { position:fixed; inset:0; display:grid; place-items:center; padding:20px;
        box-sizing:border-box; background:#0b1020b8; font:14px/1.5 system-ui,sans-serif; }
      .dialog { box-sizing:border-box; width:min(440px,100%); padding:22px; border-radius:18px;
        color:#f4f6fb; background:#151c2d; border:1px solid #394663; box-shadow:0 22px 70px #0008; }
      .eyebrow { color:#9caed0; font-size:11px; font-weight:700; letter-spacing:.13em; text-transform:uppercase; }
      h2 { margin:6px 0 2px; font-size:22px; } p { margin:8px 0 14px; color:#c2ccdc; }
      .score { display:inline-flex; margin:4px 0 10px; padding:5px 10px; border-radius:999px;
        background:#252f46; font-weight:700; }
      ul { padding-left:19px; margin:6px 0 18px; color:#d5dbea; }
      .actions { display:flex; flex-wrap:wrap; gap:9px; }
      button { min-height:40px; padding:0 13px; border:1px solid #3b4862; border-radius:10px;
        background:#202a3f; color:#f4f6fb; font:600 13px system-ui,sans-serif; cursor:pointer; }
      button.primary { background:#7559ed; border-color:#7559ed; }
      button.danger { background:#5a2632; border-color:#86404b; }
      button:disabled { opacity:.45; cursor:not-allowed; }
      .safe { border-color:#25b98a; } .warning { border-color:#e9a23b; }
      .blocked,.error { border-color:#e75462; }
    `;
    const backdrop = document.createElement("div");
    backdrop.className = "backdrop";
    const dialog = document.createElement("section");
    dialog.className = `dialog ${result ? result.decision.toLowerCase() : "error"}`;
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "guardian-review-title");

    const eyebrow = document.createElement("div");
    eyebrow.className = "eyebrow";
    eyebrow.textContent = result ? "Prompt security review" : "Inspection unavailable";
    const title = document.createElement("h2");
    title.id = "guardian-review-title";
    title.textContent = result
      ? `${result.decision} · ${result.category}`
      : "Prompt not sent";
    const score = document.createElement("span");
    score.className = "score";
    score.textContent = result ? `Risk score ${result.risk_score}/100` : "Fail-closed protection";
    const explanation = document.createElement("p");
    explanation.textContent = result
      ? (result.findings.length
        ? "Review the detected categories. Matched values are never shown here."
        : `The local classifier identified a possible ${result.category} risk.`)
      : "GUARDIAN could not verify this prompt. Start the local backend and retry.";

    dialog.append(eyebrow, title, score, explanation);
    if (result && result.findings.length) {
      const list = document.createElement("ul");
      const uniqueReasons = [...new Set(result.findings.map((item) =>
        `${item.category} · ${item.severity}: ${item.reason}`
      ))].slice(0, 4);
      for (const reason of uniqueReasons) {
        const item = document.createElement("li");
        item.textContent = reason;
        list.append(item);
      }
      dialog.append(list);
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel submission";
    cancel.addEventListener("click", clearPanel);
    actions.append(cancel);

    if (!result) {
      const retry = document.createElement("button");
      retry.className = "primary";
      retry.textContent = "Retry inspection";
      retry.addEventListener("click", async () => {
        retry.disabled = true;
        await inspectForSubmission(field, control, form, options.redactionUsed);
      });
      actions.append(retry);
    } else {
      const currentPrompt = readPrompt(field);
      const canRedact = options.allowRedaction !== false &&
        result.redacted_prompt !== currentPrompt;
      if (canRedact) {
        const redact = document.createElement("button");
        redact.className = "primary";
        redact.textContent = "Redact and review";
        redact.addEventListener("click", async () => {
          writePrompt(field, result.redacted_prompt);
          await inspectForSubmission(field, control, form, true);
        });
        actions.append(redact);
      }
      if (result.decision === "WARNING") {
        const send = document.createElement("button");
        send.className = "danger";
        send.textContent = "Send anyway";
        send.addEventListener("click", () => resumeSubmission(field, control, form));
        actions.append(send);
      }
    }

    dialog.append(actions);
    backdrop.append(dialog);
    root.append(style, backdrop);
    const firstButton = actions.querySelector("button");
    if (firstButton) firstButton.focus();
  }

  function resumeSubmission(field, control, form) {
    clearPanel();
    if (control && control.isConnected) {
      bypassedElements.add(control);
      if (form) bypassedElements.add(form);
      control.click();
      return;
    }
    if (form && form.isConnected && typeof form.requestSubmit === "function") {
      bypassedElements.add(form);
      form.requestSubmit();
      return;
    }
    showStatus(
      "Prompt not sent",
      "GUARDIAN could not identify the site's send control. Use the send button to try again.",
      "error"
    );
  }

  async function inspectForSubmission(field, control, form, redactionUsed) {
    const prompt = readPrompt(field);
    if (!prompt.trim() || prompt.length > MAX_PROMPT_LENGTH) {
      showReview(null, field, control, form, { redactionUsed });
      return;
    }
    try {
      const response = await requestBackground({
        type: "guardian:inspect",
        prompt,
        preview: false
      });
      if (response && response.disabled) {
        resumeSubmission(field, control, form);
        return;
      }
      if (!response || !response.ok || !response.result) {
        showReview(null, field, control, form, { redactionUsed });
        return;
      }
      const result = response.result;
      showStatus(
        `${result.decision} · ${result.category}`,
        `Risk score ${result.risk_score}/100 · ${result.findings.length} pattern(s)`,
        result.decision.toLowerCase()
      );
      if (result.decision === "SAFE") {
        resumeSubmission(field, control, form);
      } else {
        showReview(result, field, control, form, {
          allowRedaction: !redactionUsed,
          redactionUsed
        });
      }
    } catch {
      showReview(null, field, control, form, { redactionUsed });
    }
  }

  async function interceptSubmission(event, field, control, form) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!submissionGate.enter(field)) return;
    previewSequence.set(field, (previewSequence.get(field) || 0) + 1);
    const timer = previewTimers.get(field);
    if (timer) clearTimeout(timer);
    try {
      await inspectForSubmission(field, control, form, false);
    } finally {
      submissionGate.leave(field);
    }
  }

  function schedulePreview(field) {
    lastPromptField = field;
    const previous = previewTimers.get(field);
    if (previous) clearTimeout(previous);
    const sequence = (previewSequence.get(field) || 0) + 1;
    previewSequence.set(field, sequence);
    const timer = setTimeout(async () => {
      const prompt = readPrompt(field);
      if (!prompt.trim() || prompt.length > MAX_PROMPT_LENGTH) return;
      try {
        const response = await requestBackground({
          type: "guardian:inspect",
          prompt,
          preview: true
        });
        if (previewSequence.get(field) !== sequence || !response || response.disabled) return;
        if (!response.ok || !response.result) {
          showStatus(
            "GUARDIAN unavailable",
            "This prompt will not be sent unless inspection succeeds.",
            "error"
          );
          return;
        }
        const result = response.result;
        showStatus(
          `${result.decision} · ${result.category}`,
          `Risk score ${result.risk_score}/100 · ${result.findings.length} pattern(s)`,
          result.decision.toLowerCase()
        );
      } catch {
        if (previewSequence.get(field) === sequence) {
          showStatus(
            "GUARDIAN unavailable",
            "This prompt will not be sent unless inspection succeeds.",
            "error"
          );
        }
      }
    }, 850);
    previewTimers.set(field, timer);
  }

  document.addEventListener("focusin", (event) => {
    if (isPromptField(event.target)) lastPromptField = event.target;
  }, true);

  document.addEventListener("input", (event) => {
    if (isPromptField(event.target)) schedulePreview(event.target);
  }, true);

  document.addEventListener("keydown", (event) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      !isPromptField(event.target)
    ) return;
    const field = event.target;
    const form = field.closest("form");
    void interceptSubmission(event, field, findSendControl(field), form);
  }, true);

  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest(SEND_SELECTOR);
    if (!control || !isSendControl(control)) return;
    if (bypassedElements.has(control)) {
      bypassedElements.delete(control);
      return;
    }
    const form = control.closest("form");
    const field = findPromptField(form);
    if (!field) return;
    void interceptSubmission(event, field, control, form);
  }, true);

  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (bypassedElements.has(form)) {
      bypassedElements.delete(form);
      return;
    }
    const field = findPromptField(form);
    if (!field) return;
    void interceptSubmission(event, field, findSendControl(field), form);
  }, true);

  const observer = new MutationObserver(() => {
    if (lastPromptField && !lastPromptField.isConnected) lastPromptField = null;
  });
  observer.observe(document, { childList: true, subtree: true });
})();
