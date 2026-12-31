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
  getHeadSha,
  gitPushBranch,
  removeWorktree,
  resetWorktreeClean,
  createWorktree,
  verifyBeforePush,
} from "./git-ops.mjs";
import {
  GitHubAuthError,
  GitHubClient,
  GitHubRateLimitError,
} from "./github-client.mjs";
import { acquireLock, releaseLock } from "./lock.mjs";
import { redactText } from "./redact.mjs";
import {
  buildCommentMarker,
  formatPrBody,
  formatReportComment,
} from "./report.mjs";
import {
  clearRateLimit,
  findActiveTaskState,
  getTaskArtifactDir,
  readRateLimit,
  readTaskState,
  writeRateLimitAtomic,
  writeTaskStateAtomic,
} from "./state.mjs";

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
} = {}) {
  const config = loadConfigFile(configPath);
  const stopFile = path.join(config.stateDir, "STOP");
  if (fs.existsSync(stopFile)) {
    stdout.write("STOP file present in stateDir; exiting 0 without work.\n");
    return 0;
  }

  const rateLimit = readRateLimit(config.stateDir);
  if (rateLimit && rateLimit.retryAtMs > nowMs()) {
    stdout.write(
      `GitHub rate limit active until ${new Date(rateLimit.retryAtMs).toISOString()}; exiting 0.\n`,
    );
    return 0;
  }
  if (rateLimit && !dryRun) {
    clearRateLimit(config.stateDir);
  }

  const lock = dryRun ? { acquired: true, dryRun: true } : acquireLock(config.stateDir);
  if (!lock.acquired) {
    stdout.write(
      `Lock held by active PID ${String(lock.holderPid ?? "unknown")}; exiting 0.\n`,
    );
    return 0;
  }

  let token = "";
  try {
    token = readTokenFile(config.tokenFile);
    const extraSecrets = [token];
    const client = new GitHubClient({
      repo: config.repo,
      token,
      dryRun,
      fetchImpl,
      nowMs,
    });

    const selfUser = await client.getSelfUser();
    const selfUserId = selfUser?.id;

    const postCommentOnce = async (issueNumber, taskId, step, body) => {
      if (dryRun) {
        stdout.write(`[dry-run] would post comment ${taskId}:${step} on #${issueNumber}\n`);
        return;
      }
      const marker = buildCommentMarker(taskId, step);
      const exists = await client.hasSelfMarkerComment(issueNumber, selfUserId, marker);
      if (!exists) {
        await client.createIssueComment(issueNumber, body);
      }
    };

    const blockTask = async (state, { reason, ownerAction, step = "blocked" }) => {
      const updated = writeTaskStateAtomic(
        config.stateDir,
        {
          ...state,
          state: "BLOCKED",
          blockedReason: reason,
          blockedOwnerAction: ownerAction,
        },
        extraSecrets,
      );
      const body = formatReportComment({
        taskId: updated.taskId,
        step,
        state: "BLOCKED",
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
      await postCommentOnce(updated.issueNumber, updated.taskId, step, body);
      return 0;
    };

    const runVerifyPushAndPr = async (state, statusResult) => {
      let current = writeTaskStateAtomic(
        config.stateDir,
        {
          ...state,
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
      gitPushBranch({
        worktreeDir: current.worktreeDir,
        branch: current.branch,
        token,
      });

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
      );
      return 0;
    };

    const executeAgyStep = async (state, { prompt, statusPath, roundLabel }) => {
      const startMs = Date.now();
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
      const durationMs = agyRes.durationMs ?? Date.now() - startMs;
      const updatedState = {
        ...state,
        durations: [...(state.durations ?? []), { step: roundLabel, durationMs }],
      };

      if (agyRes.authOrQuotaError) {
        return {
          ok: false,
          handled: await blockTask(updatedState, {
            reason: "agy authentication or quota error",
            ownerAction: "Check agy authentication/quota on Machine 2; never switch accounts.",
            step: `blocked-agy-auth-${roundLabel}`,
          }),
        };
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
        return {
          ok: false,
          handled: await blockTask(updatedState, {
            reason: validation.reason,
            ownerAction: "Status JSON failed validation (task/branch/state/commit mismatch).",
            step: `blocked-status-${roundLabel}`,
          }),
        };
      }

      return { ok: true, state: updatedState, status: validation.status };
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

    // 1. Check for an active task to resume, or claim the oldest eligible issue.
    let state = findActiveTaskState(config.stateDir);
    const openIssues = await client.listOpenIssuesByLabel(config.label);

    if (!state) {
      const eligible = filterEligibleIssues(openIssues, config.allowedAuthorIds);
      for (const issue of eligible) {
        const parsed = parseIssueBrief(issue.body);
        if (!parsed.ok) {
          const bodyHash = hashIssueBody(issue.body);
          const step = `malformed-${bodyHash.slice(0, 12)}`;
          if (dryRun) {
            stdout.write(`[dry-run] would report malformed brief on #${issue.number}: ${parsed.error}\n`);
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
          );
          continue;
        }

        const existing = readTaskState(config.stateDir, parsed.taskId);
        if (existing) {
          continue;
        }

        if (dryRun) {
          stdout.write(
            `[dry-run] would claim task ${parsed.taskId} (#${issue.number}) branch ${parsed.branch}\n`,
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
            bodySha256: hashIssueBody(issue.body),
            state: "CLAIMED",
            fixRound: 0,
            prNumber: null,
            prUrl: null,
            headSha: null,
            worktreeDir: null,
            blockedReason: null,
            blockedOwnerAction: null,
            openQuestions: [],
            lastStatus: null,
            durations: [],
            createdAt: new Date().toISOString(),
          },
          extraSecrets,
        );
        break;
      }

      if (!state) {
        stdout.write("No eligible tasks in queue.\n");
        return 0;
      }
    } else if (dryRun) {
      stdout.write(`[dry-run] would resume task ${state.taskId} in state ${state.state}\n`);
      return 0;
    }

    // Check whether the issue body changed after claim.
    const linkedIssue = openIssues.find((i) => i.number === state.issueNumber);
    if (linkedIssue && hashIssueBody(linkedIssue.body) !== state.bodySha256) {
      return await blockTask(state, {
        reason: "Issue body changed after claim",
        ownerAction: "Review the changed brief and reset task state manually if intentional.",
        step: "blocked-body-changed",
      });
    }

    // 2. Execute single step for current state.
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
        { ...state, state: "RUNNING", worktreeDir },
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
        path.join(getTaskArtifactDir(config.stateDir, state.taskId), `ci-failure-round-${state.fixRound}.log`);
      return await runFixRound(state, failedLogPath);
    }

    if (state.state === "PR_OPEN" || state.state === "GREEN") {
      const pr = await client.getPull(state.prNumber);
      if (pr.merged || (typeof pr.merged_at === "string" && pr.merged_at.length > 0)) {
        const doneState = writeTaskStateAtomic(
          config.stateDir,
          { ...state, state: "DONE" },
          extraSecrets,
        );
        removeWorktree({ repoDir: config.repoDir, worktreeDir: doneState.worktreeDir });
        await postCommentOnce(
          doneState.issueNumber,
          doneState.taskId,
          "done",
          formatReportComment({
            taskId: doneState.taskId,
            step: "done",
            state: "DONE",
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
        );
        return 0;
      }

      if (pr.state === "closed") {
        return await blockTask(state, {
          reason: `PR #${state.prNumber} closed without merge`,
          ownerAction: `Inspect why PR #${state.prNumber} was closed without merge and resolve manually.`,
          step: "blocked-pr-closed",
        });
      }

      if (state.state === "GREEN") {
        stdout.write(`Task ${state.taskId} is GREEN; waiting for human merge on PR #${state.prNumber}.\n`);
        return 0;
      }

      const headSha = pr.head?.sha ?? state.headSha;
      const checkRuns = await client.listCheckRuns(headSha);
      const ciEval = evaluateCiChecks(checkRuns);
      if (ciEval.status === "pending") {
        stdout.write(`Task ${state.taskId} CI pending on ${headSha.slice(0, 7)}.\n`);
        return 0;
      }
      if (ciEval.status === "green") {
        const greenState = writeTaskStateAtomic(
          config.stateDir,
          { ...state, state: "GREEN", headSha },
          extraSecrets,
        );
        await postCommentOnce(
          greenState.issueNumber,
          greenState.taskId,
          "green",
          formatReportComment({
            taskId: greenState.taskId,
            step: "green",
            state: "GREEN",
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
        );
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
      stderr.write(`${redactText(err.message, token ? [token] : [])}\n`);
      return 0;
    }
    if (err instanceof GitHubAuthError) {
      stderr.write(`${redactText(err.message, token ? [token] : [])}\n`);
      return 1;
    }
    stderr.write(
      `agy-loop error: ${redactText(err instanceof Error ? err.message : String(err), token ? [token] : [])}\n`,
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
