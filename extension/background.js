"use strict";

importScripts("validation.js");

const API_BASE = "http://127.0.0.1:8765";
const MAX_PROMPT_LENGTH = 12000;
const DEFAULT_STATS = Object.freeze({
  inspected: 0,
  blocked: 0,
  findings: 0,
  recent: [],
  lastRisk: 0,
  lastDecision: "SAFE",
  lastCategory: "No prompt inspected"
});

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(["enabled", "stats"]);
  const initial = {};
  if (typeof stored.enabled !== "boolean") initial.enabled = true;
  if (!stored.stats || typeof stored.stats !== "object") {
    initial.stats = { ...DEFAULT_STATS };
  }
  if (Object.keys(initial).length) await chrome.storage.local.set(initial);
});

function extensionPage(sender) {
  return Boolean(
    sender.id === chrome.runtime.id &&
    typeof sender.url === "string" &&
    sender.url.startsWith(`chrome-extension://${chrome.runtime.id}/`)
  );
}

async function authorizedContentScript(sender) {
  if (sender.id !== chrome.runtime.id || !sender.tab || !sender.url) return false;
  let page;
  try {
    page = new URL(sender.url);
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(page.protocol)) return false;
  return chrome.permissions.contains({
    origins: [`${page.origin}/*`]
  });
}

async function inspectPrompt(prompt) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${API_BASE}/inspect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt }),
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal
    });
    if (!response.ok) return { ok: false, error: "inspection_unavailable" };
    const payload = await response.json();
    if (!isValidInspection(payload)) {
      return { ok: false, error: "invalid_api_response" };
    }
    return { ok: true, result: payload };
  } catch {
    return { ok: false, error: "inspection_unavailable" };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function recordDecision(result, pageUrl) {
  const stored = await chrome.storage.local.get("stats");
  const previous = stored.stats && typeof stored.stats === "object"
    ? stored.stats
    : { ...DEFAULT_STATS };
  let hostname = "AI website";
  try {
    hostname = new URL(pageUrl).hostname;
  } catch {
    hostname = "AI website";
  }
  const entry = {
    decision: result.decision,
    category: result.category,
    riskScore: result.risk_score,
    hostname,
    timestamp: Date.now()
  };
  const stats = {
    inspected: (Number(previous.inspected) || 0) + 1,
    blocked: (Number(previous.blocked) || 0) + (result.decision === "BLOCKED" ? 1 : 0),
    findings: (Number(previous.findings) || 0) + result.findings.length,
    recent: [entry, ...(Array.isArray(previous.recent) ? previous.recent : [])].slice(0, 5),
    lastRisk: result.risk_score,
    lastDecision: result.decision,
    lastCategory: result.category
  };
  await chrome.storage.local.set({ stats });
}

async function getState() {
  const stored = await chrome.storage.local.get(["enabled", "stats", "theme"]);
  let backend = { api_status: "unavailable", model_status: "unavailable", rule_engine_status: "unavailable" };
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(`${API_BASE}/health`, {
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal
    });
    if (response.ok) {
      const value = await response.json();
      if (
        value &&
        ["ok", "degraded"].includes(value.api_status) &&
        ["ready", "unavailable"].includes(value.model_status) &&
        ["ready", "unavailable"].includes(value.rule_engine_status)
      ) {
        backend = value;
      }
    }
  } catch {
    backend.api_status = "offline";
  } finally {
    clearTimeout(timeoutId);
  }
  return {
    enabled: stored.enabled !== false,
    stats: stored.stats || { ...DEFAULT_STATS },
    theme: stored.theme === "light" ? "light" : "dark",
    backend
  };
}

async function handleMessage(message, sender) {
  if (!message || typeof message.type !== "string") {
    return { ok: false, error: "invalid_message" };
  }

  if (message.type === "guardian:get-state" && extensionPage(sender)) {
    return { ok: true, state: await getState() };
  }

  if (message.type === "guardian:set-enabled" && extensionPage(sender)) {
    if (typeof message.enabled !== "boolean") return { ok: false, error: "invalid_message" };
    await chrome.storage.local.set({ enabled: message.enabled });
    return { ok: true };
  }

  if (message.type === "guardian:set-theme" && extensionPage(sender)) {
    if (!["dark", "light"].includes(message.theme)) return { ok: false, error: "invalid_message" };
    await chrome.storage.local.set({ theme: message.theme });
    return { ok: true };
  }

  if (message.type === "guardian:inspect") {
    if (!(await authorizedContentScript(sender))) return { ok: false, error: "unauthorized" };
    if (typeof message.prompt !== "string" || !message.prompt.trim() || message.prompt.length > MAX_PROMPT_LENGTH) {
      return { ok: false, error: "invalid_prompt" };
    }
    const stored = await chrome.storage.local.get("enabled");
    if (stored.enabled === false) return { ok: true, disabled: true };
    const inspected = await inspectPrompt(message.prompt);
    if (inspected.ok && message.preview !== true) {
      await recordDecision(inspected.result, sender.url);
    }
    return inspected;
  }

  return { ok: false, error: "unauthorized" };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch(() => sendResponse({ ok: false, error: "inspection_unavailable" }));
  return true;
});
