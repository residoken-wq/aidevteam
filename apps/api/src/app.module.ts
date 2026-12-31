import { Inject, Module, type DynamicModule, type OnApplicationShutdown, type Type } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { createPool, type Pool } from "@aidevteam/db";
import { AuthController } from "./auth/auth.controller";
import { AuthService } from "./auth/auth.service";
import { HttpGithubOAuthClient, type GithubOAuthClient } from "./auth/github-client";
import { PasskeyController } from "./auth/passkey.controller";
import { PasskeyService } from "./auth/passkey.service";
import { SimpleWebAuthnVerifier, type WebAuthnVerifier } from "./auth/webauthn-verifier";
import type { AppConfig } from "./config";
import type { ProviderSecretResolverDeps } from "./providers/provider-secret-resolver";
import { AuditController } from "./audit/audit.controller";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { OrgController } from "./org/org.controller";
import { MembersController } from "./org/members.controller";
import { ProjectStatsController } from "./projects/project-stats.controller";
import { ProjectsController } from "./projects/projects.controller";
import { ProviderAccountsController } from "./provider-accounts/provider-accounts.controller";
import { ProviderAccountSecretService } from "./provider-accounts/provider-account-secret.service";
import { ProviderSecretNotificationService } from "./providers/provider-secret-notifications";
import type { EmailTransport } from "./notifications/email-sender";
import { WorkersController } from "./workers/workers.controller";
import { AgentMonitorController } from "./agent-monitor/agent-monitor.controller";
import { AgentMonitorService } from "./agent-monitor/agent-monitor.service";
import { AgentsController } from "./agents/agents.controller";
import { AgentModelsController } from "./agents/agent-models.controller";
import { TaskSearchController } from "./tasks/task-search.controller";
import { TasksController } from "./tasks/tasks.controller";
import { ProjectTaskDependenciesController, TaskDependenciesController } from "./tasks/task-dependencies.controller";
import { TaskContractController } from "./tasks/task-contract.controller";
import { ProjectContractsController } from "./tasks/project-contracts.controller";
import { TaskActivityController } from "./tasks/task-activity.controller";
import { TaskPullRequestsController } from "./tasks/task-pull-requests.controller";
import { TaskPrReviewsController } from "./tasks/task-pr-reviews.controller";
import { RunAgentController } from "./runs/run-agent.controller";
import { RunsController } from "./runs/runs.controller";
import { RunDispatchService } from "./runs/run-dispatch.service";
import { FixLoopService } from "./runs/fix-loop.service";
import { RunQueue } from "./runs/run-queue.service";
import { WorkerApiController } from "./runs/worker-api.controller";
import { WorkerRunService, type WorkerRunDeps } from "./runs/worker-run.service";
import { RunWorker } from "./runs/run-worker.service";
import { defaultMockRunner, type MockRunner } from "./runs/mock-runner";
import { PlatformOrgsController } from "./platform/platform-orgs.controller";
import { DashboardController } from "./dashboard/dashboard.controller";
import { PortfolioController } from "./portfolio/portfolio.controller";
import { PortfolioService } from "./portfolio/portfolio.service";
import { RunMetricsController } from "./run-metrics/run-metrics.controller";
import { RunMetricsService } from "./run-metrics/run-metrics.service";
import { UsageAnalyticsController } from "./usage-analytics/usage-analytics.controller";
import { UsageAnalyticsService } from "./usage-analytics/usage-analytics.service";
import { BudgetsController } from "./budgets/budgets.controller";
import { BudgetsService } from "./budgets/budgets.service";
import { ApprovalsController } from "./approvals/approvals.controller";
import { ApprovalQueuesService } from "./approvals/approval-queues.service";
import { PendingReleasesService } from "./approvals/pending-releases.service";
import { ApprovalReceiptsExportController } from "./release-calendar/approval-receipts-export.controller";
import { ReleaseCalendarController } from "./release-calendar/release-calendar.controller";
import { ReleaseCalendarService } from "./release-calendar/release-calendar.service";
import { OwnerInboxController } from "./owner-inbox/owner-inbox.controller";
import { OwnerInboxService } from "./owner-inbox/owner-inbox.service";
import { EpicsController, MilestonesController, SprintsController } from "./planning";
import { ProjectGithubController } from "./github/project-github.controller";
import { WebhookController } from "./github/webhook.controller";
import { WebhookService } from "./github/webhook.service";
import { GithubCheckRunService } from "./github/check-run.service";
import {
  GithubInstallationRepoSyncService,
  type InstallationRepoSyncClient,
} from "./github/installation-repo-sync.service";
import { GithubIssueService } from "./github/issue.service";
import { SupportEmbedController } from "./support/support-embed.controller";
import { SupportEmbedService } from "./support/support-embed.service";
import { SupportProductsController } from "./support/support-products.controller";
import { KbRetrievalService } from "./support/kb/kb-retrieval.service";
import { SupportKbController } from "./support/kb/support-kb.controller";
import { SupportKbProposalsController } from "./support/kb/support-kb-proposals.controller";
import { SupportKbProposalsService } from "./support/kb/support-kb-proposals.service";
import { SupportTicketsController } from "./support/tickets/support-tickets.controller";
import { SupportAnswerService, type SupportAnswerServiceOptions } from "./support/tickets/support-answer.service";
import { SupportTicketsService } from "./support/tickets/support-tickets.service";
import { SupportEvidenceController } from "./support/evidence/support-evidence.controller";
import { SupportEvidenceService } from "./support/evidence/support-evidence.service";
import { DocsDraftController } from "./docs/docs-draft.controller";
import { DocsDraftService, type DocsDraftServiceOptions } from "./docs/docs-draft.service";
import { resolveSupportSecret, type SupportSecretResolverFn } from "./support/secret-resolver";
import { RateLimitService } from "./rate-limit";
import { PolicyModule } from "./policy/policy.module";
import { PoolTimeoutExceptionFilter } from "./pool-timeout.filter";
import { RbacGuard } from "./rbac/rbac.guard";
import { RbacService } from "./rbac/rbac.service";
import {
  APP_CONFIG,
  DB_POOL,
  DOCS_DRAFT_OPTIONS,
  GITHUB_CHECKS_FETCH,
  GITHUB_CHECKS_PRIVATE_KEY,
  GITHUB_CLIENT,
  GITHUB_ISSUE_FETCH,
  GITHUB_ISSUE_PRIVATE_KEY,
  GITHUB_REPO_SYNC_CLIENT,
  GITHUB_REPO_SYNC_FETCH,
  GITHUB_REPO_SYNC_PRIVATE_KEY,
  MOCK_RUNNER,
  PROVIDER_SECRET_EMAIL_TRANSPORT,
  SENTRY_EVIDENCE_FETCH,
  SUPPORT_ANSWER_OPTIONS,
  SUPPORT_SECRET_RESOLVER,
  WEBAUTHN_VERIFIER,
  WORKER_RUN_DEPS,
} from "./tokens";

export const APP_CONTROLLERS: Type[] = [
  HealthController,
  AuthController,
  PasskeyController,
  OrgController,
  MembersController,
  AuditController,
  ProjectStatsController,
  ProjectsController,
  ProviderAccountsController,
  WorkersController,
  AgentMonitorController,
  AgentsController,
  AgentModelsController,
  TaskSearchController,
  TasksController,
  TaskDependenciesController,
  ProjectTaskDependenciesController,
  TaskContractController,
  ProjectContractsController,
  TaskActivityController,
  TaskPullRequestsController,
  TaskPrReviewsController,
  RunsController,
  RunAgentController,
  WorkerApiController,
  PlatformOrgsController,
  DashboardController,
  PortfolioController,
  RunMetricsController,
  UsageAnalyticsController,
  BudgetsController,
  ApprovalsController,
  ApprovalReceiptsExportController,
  ReleaseCalendarController,
  OwnerInboxController,
  EpicsController,
  MilestonesController,
  SprintsController,
  ProjectGithubController,
  WebhookController,
  SupportProductsController,
  SupportKbController,
  SupportKbProposalsController,
  SupportTicketsController,
  SupportEvidenceController,
  SupportEmbedController,
  DocsDraftController,
];

export interface AppOptions {
  config: AppConfig;
  /** Tests inject a fake GitHub client; production uses the HTTP client. */
  githubClient?: GithubOAuthClient;
  /** Tests inject a fake fetch for GitHub App issue creation. */
  githubIssueFetch?: typeof fetch;
  /** Pre-loaded PEM key from createApp; avoids reading disk twice. */
  githubIssuesPrivateKey?: string | null;
  /** Tests inject a fake fetch for GitHub App check run creation. */
  githubChecksFetch?: typeof fetch;
  /** Pre-loaded PEM key from createApp; avoids reading disk twice. */
  githubChecksPrivateKey?: string | null;
  /** Tests may inject a pool; otherwise one is created from config.databaseUrl (lazy, connects on first query). */
  pool?: Pool;
  /** Test-only: extra controllers (e.g. a route without an access rule, to prove default deny). */
  extraControllers?: Type[];
  mockRunner?: MockRunner;
  /** Test-only: override support secret resolver (e.g. for file:/run/secrets/support-* on Windows). */
  supportSecretResolver?: SupportSecretResolverFn;
  /** Test-only: override fetch for Sentry evidence connector (P8-06C). */
  sentryEvidenceFetch?: typeof fetch;
  /** Tests inject a fake fetch for GitHub App installation repo sync (UXR-16). */
  githubRepoSyncFetch?: typeof fetch;
  /** Tests inject a preloaded PEM key for GitHub App installation repo sync. */
  githubRepoSyncPrivateKey?: string | null;
  /** Tests inject a mock client for GitHub App installation repo sync. */
  githubRepoSyncClient?: InstallationRepoSyncClient | null;
  /** D6-4b: GitHub token provider, GitHub client and Claude proposer for remote runs (built in createApp). */
  workerRunDeps?: WorkerRunDeps | null;
  /** SDK-1 test hooks: secret resolver environment and fetch for the LLM proxy (production uses process.env/fetch). */
  llmProxySecretResolverDeps?: ProviderSecretResolverDeps;
  llmProxyFetch?: typeof fetch;
  /** SEC-2 test hook: override WebAuthn verifier at boundary (production uses @simplewebauthn/server). */
  webauthnVerifier?: WebAuthnVerifier;
  /** SEC-3 test hook: override SMTP transport for provider secret change notifications. */
  providerSecretEmailTransport?: EmailTransport | null;
  /** P9-01B test hook: mock Claude client / custom pricing table for DocsDraftService. */
  docsDraftOptions?: DocsDraftServiceOptions;
  /** P8-03B test hook: mock Claude client / custom pricing table / rate limit for SupportAnswerService. */
  supportAnswerOptions?: SupportAnswerServiceOptions;
}

class PoolCloser implements OnApplicationShutdown {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}

@Module({})
export class AppModule {
  static forRoot(options: AppOptions): DynamicModule {
    const ownsPool = !options.pool;
    return {
      module: AppModule,
      imports: [PolicyModule.forRoot({ config: options.config })],
      controllers: [...APP_CONTROLLERS, ...(options.extraControllers ?? [])],
      providers: [
        { provide: APP_CONFIG, useValue: options.config },
        { provide: DB_POOL, useValue: options.pool ?? createPool(options.config.databaseUrl) },
        {
          provide: GITHUB_CLIENT,
          useValue: options.githubClient ?? new HttpGithubOAuthClient(options.config.github.clientId, options.config.github.clientSecret),
        },
        {
          provide: GITHUB_ISSUE_FETCH,
          useValue: options.githubIssueFetch ?? globalThis.fetch,
        },
        {
          provide: GITHUB_ISSUE_PRIVATE_KEY,
          useValue: options.githubIssuesPrivateKey ?? null,
        },
        {
          provide: GITHUB_CHECKS_FETCH,
          useValue: options.githubChecksFetch ?? globalThis.fetch,
        },
        {
          provide: GITHUB_CHECKS_PRIVATE_KEY,
          useValue: options.githubChecksPrivateKey ?? null,
        },
        {
          provide: GITHUB_REPO_SYNC_FETCH,
          useValue: options.githubRepoSyncFetch ?? globalThis.fetch,
        },
        {
          provide: GITHUB_REPO_SYNC_PRIVATE_KEY,
          useValue: options.githubRepoSyncPrivateKey ?? null,
        },
        {
          provide: GITHUB_REPO_SYNC_CLIENT,
          useValue: options.githubRepoSyncClient ?? null,
        },
        {
          provide: MOCK_RUNNER,
          useValue: options.mockRunner ?? defaultMockRunner,
        },
        { provide: WORKER_RUN_DEPS, useValue: options.workerRunDeps ?? null },
        {
          provide: SUPPORT_SECRET_RESOLVER,
          useValue: options.supportSecretResolver ?? ((ref: string) => resolveSupportSecret(ref)),
        },
        {
          provide: SENTRY_EVIDENCE_FETCH,
          useValue: options.sentryEvidenceFetch ?? globalThis.fetch,
        },
        {
          provide: WEBAUTHN_VERIFIER,
          useValue: options.webauthnVerifier ?? new SimpleWebAuthnVerifier(),
        },
        {
          provide: PROVIDER_SECRET_EMAIL_TRANSPORT,
          useValue: options.providerSecretEmailTransport ?? null,
        },
        {
          provide: DOCS_DRAFT_OPTIONS,
          useValue: options.docsDraftOptions ?? {},
        },
        {
          provide: SUPPORT_ANSWER_OPTIONS,
          useValue: options.supportAnswerOptions ?? {},
        },
        AuthService,
        PasskeyService,
        ProviderSecretNotificationService,
        ProviderAccountSecretService,
        HealthService,
        RbacService,
        RateLimitService,
        WebhookService,
        GithubIssueService,
        GithubCheckRunService,
        GithubInstallationRepoSyncService,
        RunDispatchService,
        FixLoopService,
        RunQueue,
        WorkerRunService,
        RunWorker,
        PendingReleasesService,
        ApprovalQueuesService,
        ReleaseCalendarService,
        OwnerInboxService,
        AgentMonitorService,
        PortfolioService,
        RunMetricsService,
        UsageAnalyticsService,
        BudgetsService,
        SupportEmbedService,
        KbRetrievalService,
        SupportKbProposalsService,
        SupportTicketsService,
        SupportAnswerService,
        SupportEvidenceService,
        DocsDraftService,
        // Global default-deny guard: every route must declare @Public, @Authenticated or @RequirePermission.
        { provide: APP_GUARD, useClass: RbacGuard },
        // Map pg-pool checkout timeout errors to HTTP 503 + Retry-After: 5; all other errors preserve BaseExceptionFilter behavior.
        { provide: APP_FILTER, useClass: PoolTimeoutExceptionFilter },
        ...(ownsPool ? [PoolCloser] : []),
      ],
    };
  }
}
