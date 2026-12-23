"use strict";

const $ = (selector) => document.querySelector(selector);
let currentState = null;
let activeTab = null;
let sitePattern = null;
let siteScriptId = null;
let siteSupported = false;
let siteHasPermission = false;

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error("Extension service is unavailable."));
        return;
      }
      resolve(response);
    });
  });
}

function showNotice(message) {
  const notice = $("#notice");
  notice.textContent = message;
  notice.hidden = false;
  window.setTimeout(() => { notice.hidden = true; }, 3500);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("#theme-toggle").setAttribute(
    "aria-label",
    theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
  );
}

function formatTime(timestamp) {
  if (!Number.isFinite(timestamp)) return "now";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(timestamp));
}

function renderRecent(entries) {
  const list = $("#recent-list");
  list.replaceChildren();
  const recent = Array.isArray(entries) ? entries.slice(0, 5) : [];
  $("#recent-count").textContent = `${recent.length} / 5`;
  if (!recent.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No prompts inspected in this session.";
    list.append(empty);
    return;
  }
  for (const entry of recent) {
    const row = document.createElement("div");
    row.className = "recent-item";
    const mark = document.createElement("span");
    mark.className = `decision-mark ${String(entry.decision || "").toLowerCase()}`;
    const content = document.createElement("div");
    content.className = "recent-main";
    const title = document.createElement("strong");
    title.textContent = `${entry.decision || "REVIEW"} · ${entry.category || "Unknown"}`;
    const subtitle = document.createElement("span");
    subtitle.textContent = entry.hostname || "AI website";
    const meta = document.createElement("span");
    meta.className = "recent-meta";
    meta.textContent = `${Number(entry.riskScore) || 0}/100 · ${formatTime(entry.timestamp)}`;
    content.append(title, subtitle);
    row.append(mark, content, meta);
    list.append(row);
  }
}

function renderState(state) {
  currentState = state;
  setTheme(state.theme);
  const enabled = state.enabled !== false;
  $("#protection-toggle").setAttribute("aria-checked", String(enabled));
  $("#protection-title").textContent = enabled ? "Protection is on" : "Protection is off";
  $("#protection-description").textContent = enabled
    ? "Prompts are inspected locally before sending."
    : "Prompts can be sent without GUARDIAN inspection.";
  $("#protection-indicator").classList.toggle("off", !enabled);
  $(".protection-card").classList.toggle("off", !enabled);

  const stats = state.stats || {};
  $("#metric-inspected").textContent = String(Number(stats.inspected) || 0);
  $("#metric-blocked").textContent = String(Number(stats.blocked) || 0);
  $("#metric-findings").textContent = String(Number(stats.findings) || 0);
  $("#risk-category").textContent = stats.lastCategory || "No prompt inspected";
  $("#risk-caption").textContent = stats.lastDecision
    ? `${stats.lastDecision} · ${stats.lastCategory || "No category"}`
    : "Your prompt risk summary appears here.";
  $("#risk-score strong").textContent = Number.isInteger(stats.lastRisk)
    ? String(stats.lastRisk)
    : "—";
  $("#risk-score").className = `risk-score ${String(stats.lastDecision || "").toLowerCase()}`;
  renderRecent(stats.recent);

  const backend = state.backend || {};
  const badge = $("#backend-badge");
  const ready = backend.api_status === "ok";
  const offline = backend.api_status === "offline";
  badge.className = `badge ${ready ? "ready" : offline ? "offline" : "degraded"}`;
  badge.textContent = ready ? "CONNECTED" : offline ? "OFFLINE" : "DEGRADED";
  $("#backend-detail").textContent = ready
    ? "Model and rules ready · 127.0.0.1"
    : offline
      ? "Start the local backend to inspect prompts."
      : `Model ${backend.model_status || "unavailable"} · rules ${backend.rule_engine_status || "unavailable"}`;
}

async function loadState() {
  try {
    const response = await send({ type: "guardian:get-state" });
    if (!response || !response.ok) throw new Error("Unable to load GUARDIAN state.");
    renderState(response.state);
  } catch {
    showNotice("Could not connect to the GUARDIAN service worker.");
  }
}

function makeSitePattern(url) {
  if (!["http:", "https:"].includes(url.protocol)) return null;
  return `${url.origin}/*`;
}

function makeSiteScriptId(hostname) {
  return `guardian_${hostname.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`.slice(0, 80);
}

async function configureSiteCard() {
  const card = $("#site-card");
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tabs[0] || null;
    if (!activeTab || !activeTab.url) return;
    const url = new URL(activeTab.url);
    sitePattern = makeSitePattern(url);
    if (!sitePattern) return;
    const supportedHosts = [
      "chatgpt.com",
      "chat.openai.com",
      "gemini.google.com",
      "claude.ai"
    ];
    siteSupported = supportedHosts.some((host) =>
      url.hostname === host || url.hostname.endsWith(`.${host}`)
    );
    if (siteSupported) {
      $("#site-title").textContent = `${url.hostname} is supported`;
      $("#site-description").textContent = "Prompt interception is available on this AI platform.";
      $("#site-toggle").hidden = true;
      card.hidden = false;
      return;
    }

    siteScriptId = makeSiteScriptId(url.hostname);
    const hasPermission = await chrome.permissions.contains({ origins: [sitePattern] });
    siteHasPermission = hasPermission;
    const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [siteScriptId] });
    $("#site-title").textContent = url.hostname;
    $("#site-description").textContent = hasPermission
      ? "GUARDIAN has permission to protect this website."
      : "Grant access only if this website has an AI prompt field.";
    $("#site-toggle").textContent = hasPermission && registered.length
      ? "Disable site"
      : hasPermission
        ? "Finish setup"
        : "Enable site";
    $("#site-toggle").hidden = false;
    card.hidden = false;
  } catch {
    card.hidden = true;
  }
}

async function toggleSite() {
  if (!sitePattern || !activeTab || !siteScriptId) return;
  const button = $("#site-toggle");
  button.disabled = true;
  try {
    if (siteHasPermission) {
      const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [siteScriptId] });
      if (!registered.length) {
        await chrome.scripting.registerContentScripts([{
          id: siteScriptId,
          matches: [sitePattern],
          js: ["submission-gate.js", "content.js"],
          runAt: "document_start",
          allFrames: false,
          persistAcrossSessions: true
        }]);
        if (activeTab.id !== undefined) {
          await chrome.scripting.executeScript({
            target: { tabId: activeTab.id },
            files: ["submission-gate.js", "content.js"]
          });
        }
        showNotice("GUARDIAN enabled for this website.");
        await configureSiteCard();
        return;
      }
      await chrome.scripting.unregisterContentScripts({ ids: [siteScriptId] });
      await chrome.permissions.remove({ origins: [sitePattern] });
      siteHasPermission = false;
      showNotice("Site access removed.");
    } else {
      const granted = await chrome.permissions.request({ origins: [sitePattern] });
      if (!granted) {
        showNotice("Site access was not granted.");
        return;
      }
      siteHasPermission = true;
      await chrome.scripting.registerContentScripts([{
        id: siteScriptId,
        matches: [sitePattern],
        js: ["submission-gate.js", "content.js"],
        runAt: "document_start",
        allFrames: false,
        persistAcrossSessions: true
      }]);
      if (activeTab.id !== undefined) {
        await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          files: ["submission-gate.js", "content.js"]
        });
      }
      showNotice("GUARDIAN enabled for this website.");
    }
    await configureSiteCard();
  } catch {
    showNotice("Could not change site access.");
  } finally {
    button.disabled = false;
  }
}

$("#protection-toggle").addEventListener("click", async () => {
  const enabled = !currentState || currentState.enabled === false;
  const response = await send({ type: "guardian:set-enabled", enabled });
  if (response && response.ok) await loadState();
  else showNotice("Could not update protection.");
});

$("#theme-toggle").addEventListener("click", async () => {
  const theme = currentState && currentState.theme === "light" ? "dark" : "light";
  const response = await send({ type: "guardian:set-theme", theme });
  if (response && response.ok) await loadState();
});

$("#site-toggle").addEventListener("click", toggleSite);

void loadState();
void configureSiteCard();
