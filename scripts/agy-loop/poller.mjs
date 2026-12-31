import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runAgy, validateStatusJson } from "./agy-runner.mjs";
import {
  buildBriefFileContent,
  filterEligibleIssues,
  hashIssueBody,
  parseIssueBrief,
} from "./brief.mjs";
import {
  buildFixBriefContent,
  evaluateCiChecks,
  prepareCiFailureLogFile,
} from "./ci.mjs";
import { loadConfigFile, parseCliArgs, readTokenFile } from "./config.mjs";
import {
  createWorktree,
  getHeadSha,
  gitPushBranch,
  removeWorktree,
  resetWorktreeClean,
  verifyBeforePush,
} from "./git-ops.mjs";
import {
  GitHubAuthError,
  GitHubClient,
  GitHubRateLimitError,
} from "./github-client.mjs";
import {
  prepareAndVerifyWorktreeGuard,
  verifyWorktreeGuardAfterRun,
} from "./guard.mjs";
import { acquireLock, releaseLock } from "./lock.mjs";
import { createPollerLogger, DEFAULT_MAX_LOG_BYTES } from "./logger.mjs";
import { redactText } from "./redact.mjs";
import {
  buildCommentMarker,
  formatPrBody,
  formatReportComment,
} from "./report.mjs";
import {
  clearRateLimit,
  findActiveWorkTaskState,
  findGreenTaskStates,
  getTaskArtifactDir,
  readRateLimit,
  readTaskState,
  writeRateLimitAtomic,
  writeTaskStateAtomic,
} from "./state.mjs";

const QUOTA_WAIT_MS = 60 * 60 * 1000;
const MAX_QUOTA_WAITS = 12;
const MAX_PUSH_FAILURES = 3;
const NON_FAST_FORWARD_RE =
  /non-fast-forward|\[rejected\].*\((?:non-fast-forward|fetch first)\)|tip of your current branch is behind/i;

function readStatusFile(worktreeDir, stateStatusPath, taskId) {
  if (fs.existsSync(stateStatusPath)) {
    return fs.readFileSync(stateStatusPath, "utf8");
  }
  const agentStatusPath = path.join(worktreeDir, ".agent", "status", `${taskId}.json`);
  if (fs.existsSync(agentStatusPath)) {
    return fs.readFileSync(agentStatusPath, "utf8");
  }
  return null;
}

/**
 * Executes a single poll/step iteration of the agy-loop poller and returns an exit code.
 */
export async function runPollerOnce({
  configPath,
  dryRun = false,
  fetchImpl = globalThis.fetch,
  runAgyImpl = null,
  execGitleaksImpl = null,
  stdout = process.stdout,
  stderr = process.stderr,
  nowMs = () => Date.now(),
  maxLogBytes = DEFAULT_MAX_LOG_BYTES,
} = {}) {
  const config = loadConfigFile(configPath);
  const logger = createPollerLogger({
    stateDir: config.stateDir,
    dryRun,
    maxLogBytes,
    nowMs,
  });

  const logOut = (msg) => {
    const clean = redactText(msg);
    stdout.write(`${clean}\n`);
    logger.log(clean);
  };
  const logErr = (msg, secrets = []) => {
    const clean = redactText(msg, secrets);
    stderr.write(`${clean}\n`);
    logger.log(clean);
  };

  const stopFile = path.join(config.stateDir, "STOP");
  if (fs.existsSync(stopFile)) {
    logOut("STOP file present in stateDir; exiting 0 without work.");
    return 0;
  }

  const rateLimit = readRateLimit(config.stateDir);
  if (rateLimit && rateLimit.retryAtMs > nowMs()) {
    logOut(
      `GitHub rate limit active until ${new Date(rateLimit.retryAtMs).toISOString()}; exiting 0.`,
    );
    return 0;
  }
  if (rateLimit && !dryRun) {
    clearRateLimit(config.stateDir);
  }

  const lock = dryRun ? { acquired: true, dryRun: true } : acquireLock(config.stateDir);
  if (!lock.acquired) {
    logOut(`Lock held by active PID ${String(lock.holderPid ?? "unknown")}; exiting 0.`);
    return 0;
  }

  let token = "";
  try {
    token = readTokenFile(config.tokenFile);
    const extraSecrets = [token];
    logger.setExtraSecrets(extraSecrets);

    const client = new GitHubClient({
      repo: config.repo,
      token,
      dryRun,
      fetchImpl,
      nowMs,
    });

    const selfUser = await client.getSelfUser();
    const selfUserId = selfUser?.id;

    const postCommentOnce = async (issueNumber, taskId, step, body, attempt = 1) => {
      if (dryRun) {
        stdout.write(
          `[dry-run] would post comment ${taskId}:a${attempt}:${step} on #${issueNumber}\n`,
        );
        return;
      }
      const marker = buildCommentMarker(taskId, step, attempt);
      const exists = await client.hasSelfMarkerComment(issueNumber, selfUserId, marker);
      if (!exists) {
        await client.createIssueComment(issueNumber, body);
      }
    };

    const blockTask = async (state, { reason, ownerAction, step = "blocked" }) => {
      const attempt = state.attempt ?? 1;
      const updated = writeTaskStateAtomic(
        config.stateDir,
        {
          ...state,
          attempt,
          state: "BLOCKED",
          notBefore: null,
          blockedReason: reason,
          blockedOwnerAction: ownerAction,
        },
        extraSecrets,
      );
      const body = formatReportComment({
        taskId: updated.taskId,
        step,
        state: "BLOCKED",
        branch: updated.branch,
        attempt,
        ac: updated.lastStatus?.ac ?? [],
        checks: updated.lastStatus?.checks ?? [],
        durations: updated.durations ?? [],
        fixRound: updated.fixRound ?? 0,
        maxFixRounds: config.maxFixRounds,
        prUrl: updated.prUrl,
        questions: updated.openQuestions ?? [],
        ownerAction,
        summary: reason,
        extraSecrets,
      });
      await postCommentOnce(updated.issueNumber, updated.taskId, step, body, attempt);
      logger.log(`Task ${updated.taskId} (attempt ${attempt}) BLOCKED (${step}): ${reason}`);
      return 0;
    };

    const runVerifyPushAndPr = async (state, statusResult) => {
      const attempt = state.attempt ?? 1;
      let current = writeTaskStateAtomic(
        config.stateDir,
        {
          ...state,
          attempt,
          state: "VERIFYING",
          lastStatus: statusResult ?? state.lastStatus,
          openQuestions: statusResult?.questions ?? state.openQuestions ?? [],
        },
        extraSecrets,
      );

      if (!current.worktreeDir || !fs.existsSync(current.worktreeDir)) {
        return await blockTask(current, {
          reason: "Worktree missing during verification",
          ownerAction: "Inspect stateDir/worktreeRoot and restart task if needed.",
          step: "blocked-verify",
        });
      }

      const verifyOpts = {
        worktreeDir: current.worktreeDir,
        expectedBranch: current.branch,
        allowedFiles: current.files,
        gitleaksBin: config.gitleaksBin,
      };
      if (execGitleaksImpl) {
        verifyOpts.execGitleaksImpl = execGitleaksImpl;
      }
      const verify = verifyBeforePush(verifyOpts);
      if (!verify.ok) {
        return await blockTask(current, {
          reason: verify.reason,
          ownerAction: `Fix verification failure (${verify.reason}) before pushing.`,
          step: "blocked-verify",
        });
      }

      const headSha = getHeadSha(current.worktreeDir);
      try {
        gitPushBranch({
          worktreeDir: current.worktreeDir,
          branch: current.branch,
          token,
        });
      } catch (pushErr) {
        const pushMsg = redactText(
          pushErr instanceof Error ? pushErr.message : String(pushErr),
          extraSecrets,
        );
        const isNonFastForward = NON_FAST_FORWARD_RE.test(pushMsg);
        const nextFailures = (current.consecutivePushFailures ?? 0) + 1;
        if (isNonFastForward || nextFailures >= MAX_PUSH_FAILURES) {
          return await blockTask(
            { ...current, consecutivePushFailures: nextFailures },
            {
              reason: isNonFastForward
                ? `git push rejected (non-fast-forward): ${pushMsg}`
                : `git push failed ${nextFailures} consecutive times: ${pushMsg}`,
              ownerAction: isNonFastForward
                ? "Remote branch diverged (non-fast-forward); inspect remote branch and resolve manually."
                : "Inspect git/network/auth push failure on Machine 2 and resolve manually.",
              step: "blocked-push",
            },
          );
        }
        writeTaskStateAtomic(
          config.stateDir,
          { ...current, consecutivePushFailures: nextFailures },
          extraSecrets,
        );
        logErr(
          `git push failed (${nextFailures}/${MAX_PUSH_FAILURES}) for ${current.taskId}: ${pushMsg}`,
          extraSecrets,
        );
        return 1;
      }

      const existingPrs = await client.listOpenPullsForBranch(current.branch);
      let pr = existingPrs[0] ?? null;
      if (!pr && current.prNumber) {
        pr = await client.getPull(current.prNumber);
      }
      if (!pr) {
        pr = await client.createPullRequest({
          title: `[${current.taskId}] ${current.branch}`,
          head: current.branch,
          base: "main",
          body: formatPrBody({
            taskId: current.taskId,
            issueNumber: current.issueNumber,
            branch: current.branch,
            status: current.lastStatus,
            changedPaths: verify.changedPaths,
            extraSecrets,
          }),
        });
      }

      current = writeTaskStateAtomic(
        config.stateDir,
        {
          ...current,
          state: "PR_OPEN",
          prNumber: pr.number,
          prUrl: pr.html_url,
          headSha,
          consecutivePushFailures: 0,
        },
        extraSecrets,
      );

      const stepName = current.fixRound > 0 ? `pr-open-r${current.fixRound}` : "pr-open";
      await postCommentOnce(
        current.issueNumber,
        current.taskId,
        stepName,
        formatReportComment({
          taskId: current.taskId,
          step: stepName,
          state: "PR_OPEN",
          branch: current.branch,
          attempt,
          ac: current.lastStatus?.ac ?? [],
          checks: current.lastStatus?.checks ?? [],
          durations: current.durations ?? [],
          fixRound: current.fixRound ?? 0,
          maxFixRounds: config.maxFixRounds,
          prUrl: current.prUrl,
          questions: current.openQuestions ?? [],
          summary: `PR #${pr.number} opened/updated at ${headSha.slice(0, 7)}.`,
          extraSecrets,
        }),
        attempt,
      );
      logger.log(`Task ${current.taskId} PR #${pr.number} opened/updated at ${headSha.slice(0, 7)}.`);
      return 0;
    };

    const executeAgyStep = async (state, { prompt, statusPath, roundLabel }) => {
      const guardBefore = prepareAndVerifyWorktreeGuard({
        repoDir: config.repoDir,
        worktreeDir: state.worktreeDir,
      });
      if (!guardBefore.ok) {
        return {
          ok: false,
          handled: await blockTask(state, {
            reason: guardBefore.reason,
            ownerAction:
              "Ensure .agents/hooks.json, .agent/AGENT_PROTOCOL.md, .agent/bin/agy-settings.json, and .agent/bin/agy-guard.js are present, valid, and git-ignored in repoDir.",
            step: `blocked-guard-${roundLabel}`,
          }),
        };
      }

      const startMs = nowMs();
      logger.log(`Starting agy for ${state.taskId} (attempt ${state.attempt ?? 1}, step ${roundLabel}).`);
      const agyRes = runAgyImpl
        ? await runAgyImpl({
            agyBin: config.agyBin,
            prompt,
            model: config.agyModel,
            settingsPath: config.agySettings,
            timeoutMinutes: config.taskTimeoutMinutes,
            cwd: state.worktreeDir,
            statusPath,
          })
        : await runAgy({
            agyBin: config.agyBin,
            prompt,
            model: config.agyModel,
            settingsPath: config.agySettings,
            timeoutMinutes: config.taskTimeoutMinutes,
            cwd: state.worktreeDir,
            extraSecrets,
          });
      const durationMs = agyRes.durationMs ?? Math.max(0, nowMs() - startMs);
      const updatedState = {
        ...state,
        durations: [...(state.durations ?? []), { step: roundLabel, durationMs }],
      };

      const guardAfter = verifyWorktreeGuardAfterRun(guardBefore);
      if (!guardAfter.ok) {
        return {
          ok: false,
          handled: await blockTask(updatedState, {
            reason: guardAfter.reason,
            ownerAction:
              "Guard or protocol files changed during agy execution; inspect repoDir and worktree before restarting.",
            step: `blocked-guard-tamper-${roundLabel}`,
          }),
        };
      }

      const isAuthError = Boolean(agyRes.authError);
      const isQuotaError = !isAuthError && Boolean(agyRes.quotaError);

      if (isAuthError) {
        return {
          ok: false,
          handled: await blockTask(updatedState, {
            reason: "agy authentication error",
            ownerAction: "Check agy authentication on Machine 2; never switch accounts.",
            step: `blocked-agy-auth-${roundLabel}`,
          }),
        };
      }

      if (isQuotaError) {
        const currentWaits = updatedState.quotaWaits ?? 0;
        if (currentWaits >= MAX_QUOTA_WAITS) {
          return {
            ok: false,
            handled: await blockTask(
              { ...updatedState, quotaWaits: currentWaits + 1 },
              {
                reason: `agy quota/rate-limit persisted after ${MAX_QUOTA_WAITS} waits`,
                ownerAction: "Check agy quota on Machine 2; never switch accounts.",
                step: `blocked-agy-quota-${roundLabel}`,
              },
            ),
          };
        }

        const nextWaits = currentWaits + 1;
        const notBefore = nowMs() + QUOTA_WAIT_MS;
        const isFix = state.state === "FIXING";
        if (!isFix) {
          removeWorktree({ repoDir: config.repoDir, worktreeDir: updatedState.worktreeDir });
        }
        writeTaskStateAtomic(
          config.stateDir,
          {
            ...updatedState,
            state: isFix ? "FIXING" : "CLAIMED",
            worktreeDir: isFix ? updatedState.worktreeDir : null,
            notBefore,
            quotaWaits: nextWaits,
          },
          extraSecrets,
        );
        logOut(
          `agy quota wait ${nextWaits}/${MAX_QUOTA_WAITS} for ${updatedState.taskId}; retry after ${new Date(notBefore).toISOString()}.`,
        );
        return { ok: false, handled: 0 };
      }

      if (agyRes.timedOut || agyRes.outputTooLarge || agyRes.exitCode !== 0) {
        return {
          ok: false,
          handled: await blockTask(updatedState, {
            reason: `agy failed (exit=${agyRes.exitCode}, timedOut=${Boolean(agyRes.timedOut)}, outputTooLarge=${Boolean(agyRes.outputTooLarge)})`,
            ownerAction: "Inspect agy execution output and resolve manually.",
            step: `blocked-agy-${roundLabel}`,
          }),
        };
      }

      const rawStatus = readStatusFile(state.worktreeDir, statusPath, state.taskId);
      if (!rawStatus) {
        return {
          ok: false,
          handled: await blockTask(updatedState, {
            reason: "Missing agent status JSON file",
            ownerAction: "Ensure agent writes status JSON matching HEAD commit before exiting.",
            step: `blocked-status-${roundLabel}`,
          }),
        };
      }

      const headSha = getHeadSha(state.worktreeDir);
      const validation = validateStatusJson({
        rawText: rawStatus,
        expectedTaskId: state.taskId,
        expectedBranch: state.branch,
        expectedHeadSha: headSha,
      });
      if (!validation.valid) {
        if (validation.agentReported && validation.status) {
          return {
            ok: false,
            handled: await blockTask(
              {
                ...updatedState,
                lastStatus: validation.status,
                openQuestions: validation.status.questions ?? [],
              },
              {
                reason: validation.reason,
                ownerAction:
                  "Agent reported blocked/failed; review its summary and open questions in this report.",
                step: `blocked-status-${roundLabel}`,
              },
            ),
          };
        }
        return {
          ok: false,
          handled: await blockTask(updatedState, {
            reason: validation.reason,
            ownerAction: "Status JSON failed validation (task/branch/state/commit mismatch).",
            step: `blocked-status-${roundLabel}`,
          }),
        };
      }

      return {
        ok: true,
        state: { ...updatedState, notBefore: null, quotaWaits: 0 },
        status: validation.status,
      };
    };

    const runFixRound = async (state, failedLogPath) => {
      if (!state.worktreeDir || !fs.existsSync(state.worktreeDir)) {
        return await blockTask(state, {
          reason: "Worktree missing for fix round",
          ownerAction: "Clean up task state and re-run.",
          step: `blocked-fix-r${state.fixRound}`,
        });
      }
      resetWorktreeClean(state.worktreeDir);
      const artifactDir = getTaskArtifactDir(config.stateDir, state.taskId);
      fs.mkdirSync(artifactDir, { recursive: true });
      const statusPath = path.join(artifactDir, "status.json");
      if (fs.existsSync(statusPath)) fs.unlinkSync(statusPath);

      const fixBriefPath = path.join(artifactDir, `fix-brief-round-${state.fixRound}.md`);
      fs.writeFileSync(
        fixBriefPath,
        buildFixBriefContent({
          taskId: state.taskId,
          branch: state.branch,
          files: state.files,
          round: state.fixRound,
          maxFixRounds: config.maxFixRounds,
          failedLogPath,
          statusFilePath: statusPath,
        }),
        "utf8",
      );

      const res = await executeAgyStep(state, {
        prompt: `Read and follow instructions in ${fixBriefPath}`,
        statusPath,
        roundLabel: `fix-r${state.fixRound}`,
      });
      if (!res.ok) return res.handled;
      return await runVerifyPushAndPr(res.state, res.status);
    };

    // 1. Check every GREEN task for PR merged/closed so GREEN tasks never stall the queue.
    const greenTasks = findGreenTaskStates(config.stateDir);
    for (const greenTask of greenTasks) {
      const pr = await client.getPull(greenTask.prNumber);
      if (pr.merged || (typeof pr.merged_at === "string" && pr.merged_at.length > 0)) {
        if (dryRun) {
          stdout.write(
            `[dry-run] would mark GREEN task ${greenTask.taskId} DONE (PR #${greenTask.prNumber} merged)\n`,
          );
          continue;
        }
        const doneState = writeTaskStateAtomic(
          config.stateDir,
          { ...greenTask, state: "DONE" },
          extraSecrets,
        );
        removeWorktree({ repoDir: config.repoDir, worktreeDir: doneState.worktreeDir });
        const attempt = doneState.attempt ?? 1;
        await postCommentOnce(
          doneState.issueNumber,
          doneState.taskId,
          "done",
          formatReportComment({
            taskId: doneState.taskId,
            step: "done",
            state: "DONE",
            branch: doneState.branch,
            attempt,
            ac: doneState.lastStatus?.ac ?? [],
            checks: doneState.lastStatus?.checks ?? [],
            durations: doneState.durations ?? [],
            fixRound: doneState.fixRound ?? 0,
            maxFixRounds: config.maxFixRounds,
            prUrl: doneState.prUrl,
            questions: doneState.openQuestions ?? [],
            summary: `PR #${doneState.prNumber} merged.`,
            extraSecrets,
          }),
          attempt,
        );
        logger.log(`GREEN task ${doneState.taskId} PR #${doneState.prNumber} merged -> DONE.`);
      } else if (pr.state === "closed") {
        if (dryRun) {
          stdout.write(
            `[dry-run] would mark GREEN task ${greenTask.taskId} BLOCKED (PR #${greenTask.prNumber} closed)\n`,
          );
          continue;
        }
        await blockTask(greenTask, {
          reason: `PR #${greenTask.prNumber} closed without merge`,
          ownerAction: `Inspect why PR #${greenTask.prNumber} was closed without merge and resolve manually.`,
          step: "blocked-pr-closed",
        });
      } else {
        logOut(
          `Task ${greenTask.taskId} is GREEN; waiting for human merge on PR #${greenTask.prNumber}.`,
        );
      }
    }

    // 2. Resume the one active non-GREEN task (CLAIMED/RUNNING/VERIFYING/PR_OPEN/FIXING), or claim next issue.
    let state = findActiveWorkTaskState(config.stateDir);
    const openIssues = await client.listOpenIssuesByLabel(config.label);

    if (!state) {
      const eligible = filterEligibleIssues(openIssues, config.allowedAuthorIds);
      for (const issue of eligible) {
        const parsed = parseIssueBrief(issue.body);
        if (!parsed.ok) {
          const bodyHash = hashIssueBody(issue.body);
          const step = `malformed-${bodyHash.slice(0, 12)}`;
          if (dryRun) {
            stdout.write(
              `[dry-run] would report malformed brief on #${issue.number}: ${parsed.error}\n`,
            );
            continue;
          }
          await postCommentOnce(
            issue.number,
            `ISSUE-${issue.number}`,
            step,
            formatReportComment({
              taskId: `ISSUE-${issue.number}`,
              step,
              state: "BLOCKED",
              ownerAction: `Fix issue brief format (${parsed.error}).`,
              summary: `Malformed brief: ${parsed.error}`,
              extraSecrets,
            }),
            1,
          );
          continue;
        }

        const existing = readTaskState(config.stateDir, parsed.taskId);
        const bodyHash = hashIssueBody(issue.body);
        let nextAttempt = 1;
        if (existing) {
          const canRestartBlocked =
            existing.state === "BLOCKED" &&
            !existing.prNumber &&
            bodyHash !== existing.bodySha256;
          if (!canRestartBlocked) {
            continue;
          }
          nextAttempt = (existing.attempt ?? 1) + 1;
        }

        if (dryRun) {
          stdout.write(
            `[dry-run] would claim task ${parsed.taskId} (#${issue.number}) branch ${parsed.branch} attempt ${nextAttempt}\n`,
          );
          return 0;
        }

        state = writeTaskStateAtomic(
          config.stateDir,
          {
            taskId: parsed.taskId,
            issueNumber: issue.number,
            branch: parsed.branch,
            files: parsed.files,
            bodySha256: bodyHash,
            state: "CLAIMED",
            attempt: nextAttempt,
            fixRound: 0,
            quotaWaits: 0,
            notBefore: null,
            consecutivePushFailures: 0,
            prNumber: null,
            prUrl: null,
            headSha: null,
            worktreeDir: null,
            blockedReason: null,
            blockedOwnerAction: null,
            openQuestions: [],
            lastStatus: null,
            lastFailedLogPath: null,
            durations: [],
            createdAt: new Date().toISOString(),
          },
          extraSecrets,
        );

        await postCommentOnce(
          state.issueNumber,
          state.taskId,
          "claimed",
          formatReportComment({
            taskId: state.taskId,
            step: "claimed",
            state: "CLAIMED",
            branch: state.branch,
            attempt: state.attempt,
            maxFixRounds: config.maxFixRounds,
            summary: `Claimed task ${state.taskId} on branch \`${state.branch}\` (attempt ${state.attempt}).`,
            extraSecrets,
          }),
          state.attempt,
        );
        logger.log(
          `Claimed task ${state.taskId} (#${state.issueNumber}) branch ${state.branch} attempt ${state.attempt}.`,
        );
        break;
      }

      if (!state) {
        logOut("No eligible tasks in queue.");
        return 0;
      }
    } else {
      if (typeof state.notBefore === "number" && state.notBefore > nowMs()) {
        logOut(
          `Task ${state.taskId} waiting for quota retry until ${new Date(state.notBefore).toISOString()}; exiting 0.`,
        );
        return 0;
      }
      if (dryRun) {
        stdout.write(`[dry-run] would resume task ${state.taskId} in state ${state.state}\n`);
        return 0;
      }
    }

    // 3. Check whether the issue was closed/unlabelled or its body changed after claim.
    const linkedIssue = openIssues.find((i) => i.number === state.issueNumber);
    if (
      (state.state === "CLAIMED" || state.state === "RUNNING" || state.state === "FIXING") &&
      !linkedIssue
    ) {
      return await blockTask(state, {
        reason: "issue closed or label removed",
        ownerAction:
          "Reopen the issue and ensure the required label is present; edit the issue body to start a new attempt if no PR exists.",
        step: "blocked-issue-unavailable",
      });
    }

    if (linkedIssue && hashIssueBody(linkedIssue.body) !== state.bodySha256) {
      const newHash = hashIssueBody(linkedIssue.body);
      return await blockTask(
        { ...state, bodySha256: newHash },
        {
          reason: "Issue body changed after claim",
          ownerAction:
            "Review the changed brief; edit the issue body again to trigger a new attempt (if no PR exists) or reset task state manually.",
          step: "blocked-body-changed",
        },
      );
    }

    // 4. Execute single step for current state.
    if (state.state === "CLAIMED" || state.state === "RUNNING") {
      const artifactDir = getTaskArtifactDir(config.stateDir, state.taskId);
      const statusPath = path.join(artifactDir, "status.json");

      if (state.state === "RUNNING" && state.worktreeDir && fs.existsSync(state.worktreeDir)) {
        const existingStatus = readStatusFile(state.worktreeDir, statusPath, state.taskId);
        if (existingStatus) {
          const headSha = getHeadSha(state.worktreeDir);
          const check = validateStatusJson({
            rawText: existingStatus,
            expectedTaskId: state.taskId,
            expectedBranch: state.branch,
            expectedHeadSha: headSha,
          });
          if (check.valid) {
            return await runVerifyPushAndPr(state, check.status);
          }
        }
      }

      const worktreeDir = createWorktree({
        repoDir: config.repoDir,
        worktreeRoot: config.worktreeRoot,
        branch: state.branch,
        taskId: state.taskId,
        token,
        fetchOrigin: true,
      });
      state = writeTaskStateAtomic(
        config.stateDir,
        { ...state, state: "RUNNING", worktreeDir, notBefore: null },
        extraSecrets,
      );

      fs.mkdirSync(artifactDir, { recursive: true });
      if (fs.existsSync(statusPath)) fs.unlinkSync(statusPath);
      const briefPath = path.join(artifactDir, "brief.md");
      fs.writeFileSync(
        briefPath,
        buildBriefFileContent({
          taskId: state.taskId,
          branch: state.branch,
          files: state.files,
          body: linkedIssue?.body ?? "",
          statusFilePath: statusPath,
        }),
        "utf8",
      );

      const res = await executeAgyStep(state, {
        prompt: `Read and follow instructions in ${briefPath}`,
        statusPath,
        roundLabel: "initial",
      });
      if (!res.ok) return res.handled;
      return await runVerifyPushAndPr(res.state, res.status);
    }

    if (state.state === "VERIFYING") {
      return await runVerifyPushAndPr(state, state.lastStatus);
    }

    if (state.state === "FIXING") {
      const failedLogPath =
        state.lastFailedLogPath ??
        path.join(
          getTaskArtifactDir(config.stateDir, state.taskId),
          `ci-failure-round-${state.fixRound}.log`,
        );
      return await runFixRound(state, failedLogPath);
    }

    if (state.state === "PR_OPEN") {
      const pr = await client.getPull(state.prNumber);
      if (pr.merged || (typeof pr.merged_at === "string" && pr.merged_at.length > 0)) {
        const doneState = writeTaskStateAtomic(
          config.stateDir,
          { ...state, state: "DONE" },
          extraSecrets,
        );
        removeWorktree({ repoDir: config.repoDir, worktreeDir: doneState.worktreeDir });
        const attempt = doneState.attempt ?? 1;
        await postCommentOnce(
          doneState.issueNumber,
          doneState.taskId,
          "done",
          formatReportComment({
            taskId: doneState.taskId,
            step: "done",
            state: "DONE",
            branch: doneState.branch,
            attempt,
            ac: doneState.lastStatus?.ac ?? [],
            checks: doneState.lastStatus?.checks ?? [],
            durations: doneState.durations ?? [],
            fixRound: doneState.fixRound ?? 0,
            maxFixRounds: config.maxFixRounds,
            prUrl: doneState.prUrl,
            questions: doneState.openQuestions ?? [],
            summary: `PR #${doneState.prNumber} merged.`,
            extraSecrets,
          }),
          attempt,
        );
        logger.log(`Task ${doneState.taskId} PR #${doneState.prNumber} merged -> DONE.`);
        return 0;
      }

      if (pr.state === "closed") {
        return await blockTask(state, {
          reason: `PR #${state.prNumber} closed without merge`,
          ownerAction: `Inspect why PR #${state.prNumber} was closed without merge and resolve manually.`,
          step: "blocked-pr-closed",
        });
      }

      const headSha = pr.head?.sha ?? state.headSha;
      const checkRuns = await client.listCheckRuns(headSha);
      const ciEval = evaluateCiChecks(checkRuns);
      if (ciEval.status === "pending") {
        logOut(`Task ${state.taskId} CI pending on ${headSha.slice(0, 7)}.`);
        return 0;
      }
      if (ciEval.status === "green") {
        const greenState = writeTaskStateAtomic(
          config.stateDir,
          { ...state, state: "GREEN", headSha },
          extraSecrets,
        );
        const attempt = greenState.attempt ?? 1;
        await postCommentOnce(
          greenState.issueNumber,
          greenState.taskId,
          "green",
          formatReportComment({
            taskId: greenState.taskId,
            step: "green",
            state: "GREEN",
            branch: greenState.branch,
            attempt,
            ac: greenState.lastStatus?.ac ?? [],
            checks: ciEval.details,
            durations: greenState.durations ?? [],
            fixRound: greenState.fixRound ?? 0,
            maxFixRounds: config.maxFixRounds,
            prUrl: greenState.prUrl,
            questions: greenState.openQuestions ?? [],
            summary: "All required CI checks passed; ready for human review and merge.",
            extraSecrets,
          }),
          attempt,
        );
        logger.log(`Task ${greenState.taskId} CI green -> GREEN (PR #${greenState.prNumber}).`);
        return 0;
      }

      // CI is red
      if ((state.fixRound ?? 0) >= config.maxFixRounds) {
        return await blockTask(state, {
          reason: `CI failed after ${state.fixRound} fix rounds`,
          ownerAction: `Review failing CI logs on PR #${state.prNumber} and fix manually.`,
          step: "blocked-max-fix",
        });
      }

      if (!linkedIssue) {
        return await blockTask(state, {
          reason: "issue closed or label removed",
          ownerAction: "Reopen the issue and ensure the required label is present before resuming fix rounds.",
          step: "blocked-issue-unavailable",
        });
      }

      const nextRound = (state.fixRound ?? 0) + 1;
      const logChunks = [];
      for (const jobId of ciEval.failedJobIds) {
        logChunks.push(await client.getJobLog(jobId));
      }
      const failedLogPath = prepareCiFailureLogFile({
        stateDir: config.stateDir,
        taskId: state.taskId,
        round: nextRound,
        rawLog: logChunks.join("\n"),
        extraSecrets,
      });

      const fixingState = writeTaskStateAtomic(
        config.stateDir,
        {
          ...state,
          state: "FIXING",
          fixRound: nextRound,
          lastFailedLogPath: failedLogPath,
        },
        extraSecrets,
      );
      return await runFixRound(fixingState, failedLogPath);
    }

    return 0;
  } catch (err) {
    if (err instanceof GitHubRateLimitError) {
      if (!dryRun) {
        writeRateLimitAtomic(config.stateDir, err.retryAtMs);
      }
      logErr(err.message, token ? [token] : []);
      return 0;
    }
    if (err instanceof GitHubAuthError) {
      logErr(err.message, token ? [token] : []);
      return 1;
    }
    logErr(
      `agy-loop error: ${err instanceof Error ? err.message : String(err)}`,
      token ? [token] : [],
    );
    return 1;
  } finally {
    if (!dryRun) {
      releaseLock(lock);
    }
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const cli = parseCliArgs(argv);
    return await runPollerOnce({
      configPath: cli.configPath,
      dryRun: cli.dryRun,
    });
  } catch (err) {
    process.stderr.write(`agy-loop CLI error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await main();
  process.exitCode = code;
}
