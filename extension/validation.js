"use strict";

function isValidInspection(data) {
  return Boolean(
    data &&
    ["SAFE", "WARNING", "BLOCKED"].includes(data.decision) &&
    Number.isInteger(data.risk_score) &&
    data.risk_score >= 0 &&
    data.risk_score <= 100 &&
    typeof data.category === "string" &&
    data.category.length <= 80 &&
    Number.isFinite(data.confidence) &&
    data.confidence >= 0 &&
    data.confidence <= 1 &&
    Array.isArray(data.findings) &&
    data.findings.every((item) =>
      item &&
      typeof item.category === "string" &&
      typeof item.severity === "string" &&
      typeof item.action === "string" &&
      typeof item.reason === "string" &&
      !Object.prototype.hasOwnProperty.call(item, "value")
    ) &&
    typeof data.corrected_prompt === "string" &&
    typeof data.redacted_prompt === "string"
  );
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { isValidInspection };
}
