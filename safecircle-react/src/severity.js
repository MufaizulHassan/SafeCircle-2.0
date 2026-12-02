const levels = ["low", "medium", "high", "critical"];

export function mergeSeverity(previous, incoming) {
  if (!levels.includes(incoming?.severity)) return previous;
  if (!incoming.severity_source || !previous || previous.emergencyId !== incoming.emergencyId) return incoming;
  const difference = levels.indexOf(incoming.severity) - levels.indexOf(previous.severity);
  if (difference < 0 || (difference === 0 && incoming.severity_source === "incident_peak" && !incoming.text)) return previous;
  return incoming;
}

export function severityLabel(result) {
  if (result?.severity_source === "safety_floor") return "Safety rule";
  if (result?.severity_source === "incident_peak") return "Highest active severity";
  if (result?.severity_source === "context") return "Context check";
  return Number.isFinite(result?.severity_score) || result?.severity_source === "model" ? "AI severity" : "Fallback severity";
}
