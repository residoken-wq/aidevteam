import { escapeMentions, redactText } from "./redact.mjs";

export function buildCommentMarker(taskId, step, attempt = 1) {
  const safeAttempt = Number.isInteger(attempt) && attempt >= 1 ? attempt : 1;
  return `<!-- agy-loop:${taskId}:a${safeAttempt}:${step} -->`;
}

function safe(text, extraSecrets = []) {
  return escapeMentions(redactText(String(text ?? ""), extraSecrets));
}

/**
 * Formats the PR body (without GitHub closing keywords; states AI wrote the code and human must review).
 */
export function formatPrBody({
  taskId,
  issueNumber,
  branch,
  status,
  changedPaths = [],
  extraSecrets = [],
}) {
  const acLines = Array.isArray(status?.ac) && status.ac.length > 0
    ? status.ac.map((a) => `- ${safe(a.id ?? "AC", extraSecrets)}: ${safe(a.result ?? "UNKNOWN", extraSecrets)}${a.evidence ? ` (${safe(a.evidence, extraSecrets)})` : ""}`)
    : ["- (none reported)"];

  const checkLines = Array.isArray(status?.checks) && status.checks.length > 0
    ? status.checks.map((c) => `- \`${safe(c.cmd ?? "check", extraSecrets)}\`: exit ${String(c.exit_code ?? "?")}`)
    : ["- Pre-push verification passed (branch, clean tree, no merge commits, Files allowlist, gitleaks)"];

  const lines = [
    `## Task: ${safe(taskId, extraSecrets)}`,
    "",
    `- Related issue: #${issueNumber}`,
    `- Branch: \`${safe(branch, extraSecrets)}\``,
    "- **Notice:** AI wrote this code (`agy`); a human must review and merge this PR.",
    "",
    "### Acceptance Criteria",
    ...acLines,
    "",
    "### Checks",
    ...checkLines,
    "",
    "### Changed Files Verified",
    ...changedPaths.map((p) => `- \`${safe(p, extraSecrets)}\``),
    "",
  ];

  return escapeMentions(redactText(lines.join("\n"), extraSecrets));
}

/**
 * Formats a status/report comment for the GitHub issue with hidden idempotency marker and escaped `@`.
 */
export function formatReportComment({
  taskId,
  step,
  state,
  branch = null,
  attempt = 1,
  ac = [],
  checks = [],
  durations = [],
  fixRound = 0,
  maxFixRounds = 2,
  prUrl = null,
  questions = [],
  ownerAction = null,
  summary = null,
  extraSecrets = [],
}) {
  const marker = buildCommentMarker(taskId, step, attempt);
  const lines = [
    marker,
    `### AGY Loop Report — ${safe(taskId, extraSecrets)} (${safe(state, extraSecrets)})`,
    "",
  ];

  if (summary) {
    lines.push(`**Summary:** ${safe(summary, extraSecrets)}`, "");
  }

  lines.push(`- **Attempt:** ${Number.isInteger(attempt) && attempt >= 1 ? attempt : 1}`);
  if (branch) {
    lines.push(`- **Branch:** \`${safe(branch, extraSecrets)}\``);
  }
  lines.push(`- **PR:** ${prUrl ? safe(prUrl, extraSecrets) : "N/A"}`);
  lines.push(`- **Fix rounds:** ${fixRound}/${maxFixRounds}`);

  if (Array.isArray(durations) && durations.length > 0) {
    const totalMs = durations.reduce((acc, d) => acc + (Number(d.durationMs) || 0), 0);
    const parts = durations.map((d) => `${safe(d.step, extraSecrets)}=${Math.round((Number(d.durationMs) || 0) / 1000)}s`);
    lines.push(`- **Durations:** total ${Math.round(totalMs / 1000)}s (${parts.join(", ")})`);
  } else {
    lines.push("- **Durations:** 0s");
  }

  lines.push("", "**Acceptance Criteria:**");
  if (Array.isArray(ac) && ac.length > 0) {
    for (const item of ac) {
      lines.push(
        `- ${safe(item.id ?? "AC", extraSecrets)}: ${safe(item.result ?? "UNKNOWN", extraSecrets)}${item.evidence ? ` — ${safe(item.evidence, extraSecrets)}` : ""}`,
      );
    }
  } else {
    lines.push("- (none)");
  }

  lines.push("", "**Checks:**");
  if (Array.isArray(checks) && checks.length > 0) {
    for (const c of checks) {
      if (c.cmd) {
        lines.push(`- \`${safe(c.cmd, extraSecrets)}\`: exit ${String(c.exit_code ?? "?")}`);
      } else if (c.name) {
        lines.push(`- \`${safe(c.name, extraSecrets)}\`: ${safe(c.status ?? "", extraSecrets)} / ${safe(c.conclusion ?? "pending", extraSecrets)}`);
      }
    }
  } else {
    lines.push("- (none)");
  }

  if (Array.isArray(questions) && questions.length > 0) {
    lines.push("", "**Open Questions:**");
    for (const q of questions) {
      lines.push(`- ${safe(q.id ?? "Q", extraSecrets)}: ${safe(q.question ?? JSON.stringify(q), extraSecrets)}`);
    }
  }

  if (state === "BLOCKED") {
    lines.push(
      "",
      `**Owner action required:** ${safe(ownerAction || "Inspect the failure and resolve manually.", extraSecrets)}`,
    );
  }

  return escapeMentions(redactText(lines.join("\n"), extraSecrets));
}
