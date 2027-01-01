import { z } from "zod";
import { ListQuerySchema, SlugSchema } from "./common";
import { HealthResponseSchema } from "./health";
import {
  ProjectCreateSchema,
  ProjectListQuerySchema,
  ProjectMemberAssignSchema,
  ProjectMemberResultSchema,
  ProjectMemberSchema,
  ProjectMemberUnassignSchema,
  ProjectSchema,
  ProjectStatsQuerySchema,
  ProjectStatsResponseSchema,
  ProjectUpdateSchema,
} from "./project";
import {
  PasskeyDeleteResponseSchema,
  PasskeyItemSchema,
  PasskeyListResponseSchema,
  PasskeyRegistrationVerifyRequestSchema,
  PasskeyStepUpVerifyRequestSchema,
  PasskeyStepUpVerifyResponseSchema,
  WebAuthnOptionsResponseSchema,
} from "./passkey";
import {
  ProviderAccountCreateSchema,
  ProviderAccountLicenseChangeSchema,
  ProviderAccountListQuerySchema,
  ProviderAccountSchema,
  ProviderAccountSecretClearResponseSchema,
  ProviderAccountSecretSetResponseSchema,
  ProviderAccountSecretSetSchema,
  ProviderAccountUpdateSchema,
  ProviderAccountUsageModeChangeSchema,
} from "./provider-account";
import {
  WorkerCreateSchema,
  WorkerListQuerySchema,
  WorkerSchema,
  WorkerUpdateSchema,
} from "./worker";
import {
  AgentConfigVersionListQuerySchema,
  AgentConfigVersionListResponseSchema,
  AgentCreateSchema,
  AgentListQuerySchema,
  AgentModelsResponseSchema,
  AgentSchema,
  AgentUpdateSchema,
} from "./agent";
import { AgentMonitorResponseSchema } from "./agent-monitor";
import {
  ProjectTaskDependenciesSchema,
  TaskActivityQuerySchema,
  TaskActivityResponseSchema,
  TaskCommentCreateSchema,
  TaskCommentSchema,
  TaskCreateSchema,
  TaskDependenciesSchema,
  TaskDependencyChangeSchema,
  TaskDependencyResultSchema,
  TaskListQuerySchema,
  TaskSchema,
  TaskSearchQuerySchema,
  TaskSearchResponseSchema,
  TaskTransitionSchema,
  TaskUpdateSchema,
} from "./task";
import {
  TaskContractResponseSchema,
  TaskContractSchema,
  TaskGithubIssueSchema,
  TaskPromptResponseSchema,
} from "./task-contract";
import {
  ApproveTaskContractRequestSchema,
  ProjectContractsQuerySchema,
  ProjectContractsResponseSchema,
} from "./project-contracts";
import { CreateGithubIssueRequestSchema } from "./github-issue";
import {
  AssistedBriefResponseSchema,
  CreateAssistedRunSchema,
  DispatchRunSchema,
  LinkAssistedPrSchema,
  RunListQuerySchema,
  RunPatchProposalsResponseSchema,
  RunSchema,
  RunsQuerySchema,
  RunsResponseSchema,
} from "./run";
import { RunMetricsQuerySchema, RunMetricsResponseSchema } from "./run-metrics";
import {
  RunEventsQuerySchema,
  RunEventsResponseSchema,
  RunEventsStreamQuerySchema,
  RunToolApprovalSchema,
  RunToolApprovalsResponseSchema,
  ToolApprovalDecisionRequestSchema,
  WorkerApiRunEventsRequestSchema,
  WorkerApiRunEventsResponseSchema,
  WorkerApiToolApprovalCreateRequestSchema,
  WorkerApiToolApprovalCreateResponseSchema,
  WorkerApiToolApprovalStatusResponseSchema,
  WorkerApiToolApprovalWaitQuerySchema,
} from "./run-agent";
import {
  OrgCreateSchema,
  OrgListQuerySchema,
  OrgSchema,
  OrgTimezoneSchema,
  OrgUpdateSchema,
} from "./org";
import { DashboardSchema } from "./dashboard";
import { PortfolioQuerySchema, PortfolioResponseSchema } from "./portfolio";
import { UsageAnalyticsResponseSchema, UsageQuerySchema } from "./usage-analytics";
import { OrgBudgetsResponseSchema } from "./budget";
import {
  ApprovalListQuerySchema,
  ApprovalListResponseSchema,
  ApprovalQueuesResponseSchema,
  ApprovalSchema,
  PendingReleasesResponseSchema,
} from "./approval";
import {
  ApprovalReceiptsExportJsonSchema,
  ApprovalReceiptsExportQuerySchema,
  AuditEventDtoSchema,
  AuditSearchQuerySchema,
  AuditSearchResponseSchema,
} from "./audit-explorer";
import {
  ReleaseCalendarQuerySchema,
  ReleaseCalendarResponseSchema,
} from "./release-calendar";
import { OwnerInboxResponseSchema } from "./owner-inbox";
import {
  MemberRoleChangeResultSchema,
  MemberRoleChangeSchema,
  MemberSchema,
} from "./member";
import {
  EpicCreateSchema,
  EpicListResponseSchema,
  EpicSchema,
  EpicUpdateSchema,
  MilestoneCreateSchema,
  MilestoneListResponseSchema,
  MilestoneSchema,
  MilestoneUpdateSchema,
  SprintCreateSchema,
  SprintListResponseSchema,
  SprintSchema,
  SprintTransitionSchema,
  SprintUpdateSchema,
} from "./planning";
import { ErrorIssueSchema, ErrorResponseSchema } from "./error";
import { GithubWebhookResponseSchema } from "./github-webhook";
import {
  WorkerApiClaimRequestSchema,
  WorkerApiClaimResponseSchema,
  WorkerApiCompleteRequestSchema,
  WorkerApiCompleteResponseSchema,
  WorkerApiProposePatchRequestSchema,
  WorkerApiProposePatchResponseSchema,
  WorkerApiPullRequestRequestSchema,
  WorkerApiPullRequestResponseSchema,
  WorkerApiRepoTokenRequestSchema,
  WorkerApiRepoTokenResponseSchema,
  WorkerApiHeartbeatRequestSchema,
  WorkerApiHeartbeatResponseSchema,
  WorkerApiRegisterRequestSchema,
  WorkerApiRegisterResponseSchema,
} from "./worker-api";
import {
  LinkableGithubReposResponseSchema,
  LinkableGithubReposSyncBodySchema,
  LinkableGithubReposSyncResultSchema,
  ProjectGithubConnectionStatusSchema,
  ProjectGithubQuerySchema,
  ProjectGithubRepoLinkBodySchema,
  ProjectGithubRepoLinkResultSchema,
  ProjectGithubResponseSchema,
} from "./github-project";
import { TaskPullRequestsResponseSchema } from "./task-branch";
import { PrReviewSchema, TaskPrReviewsResponseSchema } from "./pr-review";
import {
  SupportEmbedFramePolicyQuerySchema,
  SupportEmbedFramePolicyResponseSchema,
  SupportEmbedHandshakeRequestSchema,
  SupportEmbedHandshakeResponseSchema,
  SupportEmbedMessageCreateResponseSchema,
  SupportEmbedMessageCreateSchema,
  SupportEmbedMessageListQuerySchema,
  SupportEmbedMessageListResponseSchema,
  SupportProductCreateSchema,
  SupportProductEnvironmentCreateSchema,
  SupportProductEnvironmentDeleteResponseSchema,
  SupportProductEnvironmentListResponseSchema,
  SupportProductEnvironmentSchema,
  SupportProductEnvironmentUpdateSchema,
  SupportProductListQuerySchema,
  SupportProductListResponseSchema,
  SupportProductReleaseCreateSchema,
  SupportProductReleaseListQuerySchema,
  SupportProductReleaseListResponseSchema,
  SupportProductReleaseSchema,
  SupportProductSchema,
  SupportProductUpdateSchema,
} from "./support-gateway";
import {
  SupportKbDocumentCreateSchema,
  SupportKbDocumentListQuerySchema,
  SupportKbDocumentListResponseSchema,
  SupportKbDocumentSchema,
  SupportKbSearchQuerySchema,
  SupportKbSearchResponseSchema,
} from "./support-kb";
import {
  SupportKbProposalCreateSchema,
  SupportKbProposalListQuerySchema,
  SupportKbProposalListResponseSchema,
  SupportKbProposalRecordSchema,
} from "./support-kb-feedback";
import {
  SupportAdminTicketListQuerySchema,
  SupportAdminTicketListResponseSchema,
  SupportEmbedTicketListQuerySchema,
  SupportEmbedTicketListResponseSchema,
  SupportEmbedTicketSchema,
  SupportTicketCreateSchema,
} from "./support-ticket";
import {
  SupportTicketDuplicateLinkPutSchema,
  SupportTicketDuplicateLinkResponseSchema,
  SupportTicketDuplicateUnlinkResponseSchema,
  SupportAdminTicketDetailSchema,
} from "./support-ticket-duplicate-link";
import {
  SupportTicketFixVerificationCreateResponseSchema,
  SupportTicketFixVerificationCreateSchema,
  SupportTicketFixVerificationGetResponseSchema,
} from "./support-ticket-fix-verification";
import {
  SupportTicketHotfixLinkCreateSchema,
  SupportTicketHotfixLinkResponseSchema,
  SupportTicketHotfixUnlinkResponseSchema,
} from "./support-ticket-hotfix";
import {
  SupportTicketSeverityDecisionCreateSchema,
  SupportTicketSeverityDecisionResponseSchema,
} from "./support-ticket-severity-decision";
import {
  SupportTicketStatusChangeResponseSchema,
  SupportTicketStatusChangeSchema,
} from "./support-ticket-status";
import {
  SupportTicketStatusFeedbackPublishBodySchema,
  SupportTicketStatusFeedbackPublishResponseSchema,
  SupportTicketStatusFeedbackQuerySchema,
  SupportTicketStatusFeedbackResponseSchema,
} from "./support-status-feedback";
import {
  SupportAnswerSuggestRequestSchema,
  SupportAnswerSuggestResponseSchema,
} from "./support-answer";
import { SupportTicketSuggestionsResponseSchema } from "./support-ticket-suggestions";
import {
  SupportTicketTaskCreateResponseSchema,
  SupportTicketTaskCreateSchema,
} from "./support-ticket-task";
import {
  SupportProductConnectorConfigSchema,
  SupportSentryConnectorConfigPutSchema,
  SupportTicketEvidenceFetchRequestSchema,
  SupportTicketEvidenceLinkListResponseSchema,
  SupportTicketEvidenceLinkSchema,
} from "./support-evidence";
import {
  DocsDraftGenerateRequestSchema,
  DocsDraftListQuerySchema,
  DocsDraftListResponseSchema,
  DocsDraftReviewRequestSchema,
  DocsDraftSchema,
} from "./docs-draft";

export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";

export interface OpenApiOperationDef {
  method: HttpMethod;
  path: string;
  summary: string;
  permission?: string;
  request?: z.ZodType;
  /** The body may be omitted (e.g. SDK-1 claim: empty body = remote_coding). */
  requestOptional?: boolean;
  query?: z.ZodType;
  headers?: OpenApiParameter[];
  responses: Record<number | string, z.ZodType | null>;
}

export interface OpenApiParameter {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  description?: string;
  schema?: Record<string, unknown>;
}

export interface OpenApiOperationObject {
  summary: string;
  description?: string;
  operationId?: string;
  parameters?: OpenApiParameter[];
  requestBody?: {
    required?: boolean;
    content: {
      "application/json": {
        schema: Record<string, unknown>;
      };
    };
  };
  responses: Record<string, {
    description: string;
    content?: {
      "application/json": {
        schema: Record<string, unknown>;
      };
    };
  }>;
  "x-permission"?: string;
}

export interface OpenApiDocument {
  openapi: "3.1.0";
  info: {
    title: string;
    version: string;
    description: string;
  };
  paths: Record<string, Record<string, OpenApiOperationObject>>;
  components: {
    schemas: Record<string, Record<string, unknown>>;
  };
}

// Schemas for endpoints whose contracts were defined inline in controllers
export const MeMembershipSchema = z.object({
  slug: z.string(),
  name: z.string(),
  roles: z.array(z.string()),
});

export const MeResponseSchema = z.object({
  githubUserId: z.number().int(),
  githubLogin: z.string().nullable(),
  orgs: z.array(z.object({ slug: z.string(), roles: z.array(z.string()) })),
  memberships: z.array(MeMembershipSchema),
  activeOrg: z.object({
    slug: z.string(),
    timezone: OrgTimezoneSchema,
    roles: z.array(z.string()),
    permissions: z.array(z.string()),
  }).nullable(),
  platformPermissions: z.array(z.string()),
});

export const OrgCurrentResponseSchema = z.object({
  slug: z.string(),
  name: z.string(),
});

export const AuditEventSchema = AuditEventDtoSchema;

const makeListResponseSchema = <T extends z.ZodTypeAny>(itemSchema: T) =>
  z.object({
    items: z.array(itemSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  });

export const ProjectListResponseSchema = makeListResponseSchema(ProjectSchema);
export const ProviderAccountListResponseSchema = makeListResponseSchema(ProviderAccountSchema);
export const WorkerListResponseSchema = makeListResponseSchema(WorkerSchema);
export const AgentListResponseSchema = makeListResponseSchema(AgentSchema);
export const TaskListResponseSchema = makeListResponseSchema(TaskSchema);
export const RunListResponseSchema = makeListResponseSchema(RunSchema);
export const OrgListResponseSchema = makeListResponseSchema(OrgSchema);

/**
 * Registry of all API operations implemented in the application controllers.
 * 14 controllers, exactly 51 endpoints.
 */
export const API_OPERATIONS: OpenApiOperationDef[] = [
  // HealthController (/health)
  {
    method: "GET",
    path: "/health/live",
    summary: "Liveness probe (process up)",
    permission: "public",
    responses: {
      200: HealthResponseSchema,
      500: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/health/ready",
    summary: "Readiness probe (database connectivity and schema verification)",
    permission: "public",
    responses: {
      200: HealthResponseSchema,
      500: ErrorResponseSchema,
      503: HealthResponseSchema,
    },
  },

  // AuthController (/auth)
  {
    method: "GET",
    path: "/auth/github/login",
    summary: "Initiate GitHub OAuth login flow",
    permission: "public",
    responses: {
      302: null,
      429: ErrorResponseSchema,
      500: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/auth/github/callback",
    summary: "Handle GitHub OAuth authorization callback",
    permission: "public",
    query: z.object({
      code: z.string().optional(),
      state: z.string().optional(),
      error: z.string().optional(),
    }),
    responses: {
      303: null,
      400: ErrorResponseSchema,
      500: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/auth/me",
    summary: "Retrieve current authenticated user and session details",
    permission: "authenticated",
    responses: {
      200: MeResponseSchema,
      401: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/auth/active-org",
    summary: "Set active organization for the current user session",
    permission: "authenticated",
    request: z.object({ orgSlug: SlugSchema }),
    responses: {
      303: null,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/auth/logout",
    summary: "Log out current session and clear session cookie",
    permission: "public",
    responses: {
      303: null,
      403: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/auth/passkeys",
    summary: "List active WebAuthn passkeys of the current authenticated user",
    permission: "authenticated",
    responses: {
      200: PasskeyListResponseSchema,
      401: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/auth/passkeys/registration/options",
    summary: "Generate WebAuthn passkey registration options for the current user session",
    permission: "authenticated",
    responses: {
      200: WebAuthnOptionsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/auth/passkeys/registration/verify",
    summary: "Verify WebAuthn registration attestation and save passkey",
    permission: "authenticated",
    request: PasskeyRegistrationVerifyRequestSchema,
    responses: {
      201: PasskeyItemSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/auth/passkeys/{id}",
    summary: "Revoke one of the current user's passkeys",
    permission: "authenticated",
    responses: {
      200: PasskeyDeleteResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/auth/step-up/options",
    summary: "Generate WebAuthn step-up authentication options for the current session",
    permission: "authenticated",
    responses: {
      200: WebAuthnOptionsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/auth/step-up/verify",
    summary: "Verify WebAuthn step-up assertion and mark current session as recently stepped up",
    permission: "authenticated",
    request: PasskeyStepUpVerifyRequestSchema,
    responses: {
      200: PasskeyStepUpVerifyResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },

  // OrgController (/org)
  {
    method: "GET",
    path: "/org",
    summary: "Get active organization details for the session",
    permission: "org:read",
    responses: {
      200: OrgCurrentResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },

  // MembersController (/org/members)
  {
    method: "GET",
    path: "/org/members",
    summary: "List all members and their roles in current organization",
    permission: "member:read",
    responses: {
      200: z.array(MemberSchema),
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/org/members/roles",
    summary: "Grant a role to a member in current organization",
    permission: "member:write",
    request: MemberRoleChangeSchema,
    responses: {
      200: MemberRoleChangeResultSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/org/members/roles",
    summary: "Revoke a role from a member in current organization",
    permission: "member:write",
    request: MemberRoleChangeSchema,
    responses: {
      200: MemberRoleChangeResultSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // AuditController (/audit)
  {
    method: "GET",
    path: "/audit/events",
    summary: "List audit log events in organization",
    permission: "audit:read",
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50).optional(),
    }),
    responses: {
      200: z.array(AuditEventSchema),
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/audit/events/{id}",
    summary: "Get audit log event by ID",
    permission: "audit:read",
    responses: {
      200: AuditEventSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/audit/search",
    summary: "Search audit log events in organization with cursor pagination",
    permission: "audit:read",
    query: AuditSearchQuerySchema,
    responses: {
      200: AuditSearchResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // ProjectsController (/projects)
  {
    method: "GET",
    path: "/stats/projects",
    summary: "Get task status statistics by project",
    permission: "project:read",
    query: ProjectStatsQuerySchema,
    responses: {
      200: ProjectStatsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects",
    summary: "List projects in organization",
    permission: "project:read",
    query: ProjectListQuerySchema,
    responses: {
      200: ProjectListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}",
    summary: "Get project by slug",
    permission: "project:read",
    responses: {
      200: ProjectSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects",
    summary: "Create a new project in organization",
    permission: "project:write",
    request: ProjectCreateSchema,
    responses: {
      201: ProjectSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/projects/{slug}",
    summary: "Update existing project",
    permission: "project:write",
    request: ProjectUpdateSchema,
    responses: {
      200: ProjectSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/archive",
    summary: "Archive project (soft delete)",
    permission: "project:write",
    responses: {
      200: ProjectSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/members",
    summary: "List members assigned to project",
    permission: "project:read",
    responses: {
      200: z.array(ProjectMemberSchema),
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/members",
    summary: "Assign a member to project",
    permission: "project:assign",
    request: ProjectMemberAssignSchema,
    responses: {
      200: ProjectMemberResultSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/projects/{slug}/members",
    summary: "Unassign a member from project",
    permission: "project:assign",
    request: ProjectMemberUnassignSchema,
    responses: {
      200: ProjectMemberResultSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/github",
    summary: "List linked GitHub repositories, pull requests, checks, and statuses for project",
    permission: "project:read",
    query: ProjectGithubQuerySchema,
    responses: {
      200: ProjectGithubResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/github/status",
    summary: "Get GitHub App, webhook, sync, and repository link status for a project",
    permission: "project:repo_link",
    responses: {
      200: ProjectGithubConnectionStatusSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/github/linkable-repos",
    summary: "List synced GitHub repositories eligible to link to a project in the active org",
    permission: "project:repo_link",
    responses: {
      200: LinkableGithubReposResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/github/linkable-repos/sync",
    summary: "Sync accessible repositories from the configured GitHub App installation",
    permission: "project:repo_link",
    request: LinkableGithubReposSyncBodySchema,
    responses: {
      200: LinkableGithubReposSyncResultSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      429: ErrorResponseSchema,
      502: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/github/repos",
    summary: "Link a synced GitHub repository to a project",
    permission: "project:repo_link",
    request: ProjectGithubRepoLinkBodySchema,
    responses: {
      200: ProjectGithubRepoLinkResultSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/projects/{slug}/github/repos/{owner}/{name}",
    summary: "Unlink a GitHub repository from a project",
    permission: "project:repo_link",
    responses: {
      200: ProjectGithubRepoLinkResultSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },

  // PlanningControllers (/projects/:slug/epics, /projects/:slug/milestones, /projects/:slug/sprints)
  {
    method: "GET",
    path: "/projects/{slug}/epics",
    summary: "List epics of a project",
    permission: "project:read",
    query: ListQuerySchema,
    responses: {
      200: EpicListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/epics",
    summary: "Create an epic in project",
    permission: "project:write",
    request: EpicCreateSchema,
    responses: {
      201: EpicSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/epics/{epicSlug}",
    summary: "Get epic by slug",
    permission: "project:read",
    responses: {
      200: EpicSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/projects/{slug}/epics/{epicSlug}",
    summary: "Update epic details",
    permission: "project:write",
    request: EpicUpdateSchema,
    responses: {
      200: EpicSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/epics/{epicSlug}/archive",
    summary: "Archive epic",
    permission: "project:write",
    responses: {
      200: EpicSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/milestones",
    summary: "List milestones of a project",
    permission: "project:read",
    query: ListQuerySchema,
    responses: {
      200: MilestoneListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/milestones",
    summary: "Create a milestone in project",
    permission: "project:write",
    request: MilestoneCreateSchema,
    responses: {
      201: MilestoneSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/milestones/{milestoneSlug}",
    summary: "Get milestone by slug",
    permission: "project:read",
    responses: {
      200: MilestoneSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/projects/{slug}/milestones/{milestoneSlug}",
    summary: "Update milestone details",
    permission: "project:write",
    request: MilestoneUpdateSchema,
    responses: {
      200: MilestoneSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/milestones/{milestoneSlug}/archive",
    summary: "Archive milestone",
    permission: "project:write",
    responses: {
      200: MilestoneSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/sprints",
    summary: "List sprints of a project",
    permission: "project:read",
    query: ListQuerySchema,
    responses: {
      200: SprintListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/sprints",
    summary: "Create a sprint in project",
    permission: "project:write",
    request: SprintCreateSchema,
    responses: {
      201: SprintSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/sprints/{number}",
    summary: "Get sprint by number",
    permission: "project:read",
    responses: {
      200: SprintSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/projects/{slug}/sprints/{number}",
    summary: "Update sprint details",
    permission: "project:write",
    request: SprintUpdateSchema,
    responses: {
      200: SprintSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/sprints/{number}/transitions",
    summary: "Transition sprint status",
    permission: "project:write",
    request: SprintTransitionSchema,
    responses: {
      200: SprintSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // ProviderAccountsController (/provider-accounts)
  {
    method: "GET",
    path: "/provider-accounts",
    summary: "List provider accounts in organization",
    permission: "provider_account:read",
    query: ProviderAccountListQuerySchema,
    responses: {
      200: ProviderAccountListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/provider-accounts/{slug}",
    summary: "Get provider account by slug",
    permission: "provider_account:read",
    responses: {
      200: ProviderAccountSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/provider-accounts",
    summary: "Create provider account in organization",
    permission: "provider_account:write",
    request: ProviderAccountCreateSchema,
    responses: {
      201: ProviderAccountSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/provider-accounts/{slug}",
    summary: "Update provider account",
    permission: "provider_account:write",
    request: ProviderAccountUpdateSchema,
    responses: {
      200: ProviderAccountSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/provider-accounts/{slug}/archive",
    summary: "Archive provider account",
    permission: "provider_account:write",
    responses: {
      200: ProviderAccountSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/provider-accounts/{slug}/license",
    summary: "Change provider account license status (P2-09)",
    permission: "provider_account:license",
    request: ProviderAccountLicenseChangeSchema,
    responses: {
      200: ProviderAccountSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PUT",
    path: "/provider-accounts/{id}/secret",
    summary: "Set or rotate encrypted API key for an api-mode provider account (Anthropic/Google, SEC-3/GEM-3, requires passkey step-up)",
    permission: "provider_secret:write",
    request: ProviderAccountSecretSetSchema,
    responses: {
      200: ProviderAccountSecretSetResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/provider-accounts/{id}/secret",
    summary: "Clear encrypted API key for a provider account (Anthropic/Google, SEC-3/GEM-3, requires passkey step-up)",
    permission: "provider_secret:write",
    responses: {
      200: ProviderAccountSecretClearResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PUT",
    path: "/provider-accounts/{id}/usage-mode",
    summary: "Change provider account usageMode (api|assisted, GEM-5, requires passkey step-up)",
    permission: "provider_account:usage_mode",
    request: ProviderAccountUsageModeChangeSchema,
    responses: {
      200: ProviderAccountSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // WorkersController (/workers)
  {
    method: "GET",
    path: "/workers",
    summary: "List workers in organization",
    permission: "worker:read",
    query: WorkerListQuerySchema,
    responses: {
      200: WorkerListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/workers/{slug}",
    summary: "Get worker by slug",
    permission: "worker:read",
    responses: {
      200: WorkerSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/workers",
    summary: "Create worker in organization",
    permission: "worker:write",
    request: WorkerCreateSchema,
    responses: {
      201: WorkerSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/workers/{slug}",
    summary: "Update worker",
    permission: "worker:write",
    request: WorkerUpdateSchema,
    responses: {
      200: WorkerSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/workers/{slug}/archive",
    summary: "Archive worker",
    permission: "worker:write",
    responses: {
      200: WorkerSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },

  // AgentMonitorController (/agents/monitor)
  {
    method: "GET",
    path: "/agents/monitor",
    summary: "Get live status and heartbeat summary of workers and agents in organization",
    permission: "agent:read",
    responses: {
      200: AgentMonitorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },

  // AgentModelsController (/agent-models), AGT-1 / GEM-6
  {
    method: "GET",
    path: "/agent-models",
    summary: "List models an agent may be configured with (by provider) and the default model",
    permission: "agent:read",
    responses: {
      200: AgentModelsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },

  // AgentsController (/agents)
  {
    method: "GET",
    path: "/agents",
    summary: "List agents in organization",
    permission: "agent:read",
    query: AgentListQuerySchema,
    responses: {
      200: AgentListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/agents/{id}/versions",
    summary: "List configuration versions of an agent (newest first)",
    permission: "agent:read",
    query: AgentConfigVersionListQuerySchema,
    responses: {
      200: AgentConfigVersionListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/agents/{slug}",
    summary: "Get agent by slug",
    permission: "agent:read",
    responses: {
      200: AgentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/agents",
    summary: "Create agent in organization",
    permission: "agent:write",
    request: AgentCreateSchema,
    responses: {
      201: AgentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/agents/{slug}",
    summary: "Update agent",
    permission: "agent:write",
    request: AgentUpdateSchema,
    responses: {
      200: AgentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/agents/{slug}/archive",
    summary: "Archive agent",
    permission: "agent:write",
    responses: {
      200: AgentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },

  // TasksController (/projects/:projectSlug/tasks)
  {
    method: "GET",
    path: "/tasks/search",
    summary: "Search and filter tasks across projects in organization",
    permission: "task:read",
    query: TaskSearchQuerySchema,
    responses: {
      200: TaskSearchResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks",
    summary: "List tasks within project",
    permission: "task:read",
    query: TaskListQuerySchema,
    responses: {
      200: TaskListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}",
    summary: "Get task by project slug and task number",
    permission: "task:read",
    responses: {
      200: TaskSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks",
    summary: "Create a task in project",
    permission: "task:write",
    request: TaskCreateSchema,
    responses: {
      201: TaskSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/projects/{projectSlug}/tasks/{number}",
    summary: "Update task details",
    permission: "task:write",
    request: TaskUpdateSchema,
    responses: {
      200: TaskSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/transitions",
    summary: "Transition task workflow status",
    permission: "task:write",
    request: TaskTransitionSchema,
    responses: {
      200: TaskSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // ProjectTaskDependenciesController (/projects/:projectSlug/task-dependencies)
  {
    method: "GET",
    path: "/projects/{projectSlug}/task-dependencies",
    summary: "List every task dependency edge of a project",
    permission: "task:read",
    responses: {
      200: ProjectTaskDependenciesSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  // TaskDependenciesController (/projects/:projectSlug/tasks/:number/dependencies)
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}/dependencies",
    summary: "Get task dependencies and blocked status",
    permission: "task:read",
    responses: {
      200: TaskDependenciesSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}/pull-requests",
    summary: "List GitHub pull requests linked to task",
    permission: "task:read",
    responses: {
      200: TaskPullRequestsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/dependencies",
    summary: "Add a dependency to task",
    permission: "task:write",
    request: TaskDependencyChangeSchema,
    responses: {
      200: TaskDependencyResultSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/projects/{projectSlug}/tasks/{number}/dependencies",
    summary: "Remove a dependency from task",
    permission: "task:write",
    request: TaskDependencyChangeSchema,
    responses: {
      200: TaskDependencyResultSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // ProjectContractsController (/projects/:projectSlug/contracts)
  {
    method: "GET",
    path: "/projects/{projectSlug}/contracts",
    summary: "List task contracts of a project with state filter and cursor pagination",
    permission: "task:read",
    query: ProjectContractsQuerySchema,
    responses: {
      200: ProjectContractsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // TaskContractController (/projects/:projectSlug/tasks/:number/contract)
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}/contract",
    summary: "Get task contract and effective forbidden paths",
    permission: "task:read",
    responses: {
      200: TaskContractResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "PUT",
    path: "/projects/{projectSlug}/tasks/{number}/contract",
    summary: "Update task contract",
    permission: "task:write",
    request: TaskContractSchema,
    responses: {
      200: TaskContractResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}/contract/prompt",
    summary: "Preview generated agent prompt for task",
    permission: "task:read",
    responses: {
      200: TaskPromptResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/contract/approve",
    summary: "Approve current task contract (org_admin or maintainer only)",
    permission: "task:write",
    request: ApproveTaskContractRequestSchema,
    responses: {
      200: TaskContractResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/projects/{projectSlug}/tasks/{number}/contract/approve",
    summary: "Revoke approval of task contract (org_admin or maintainer only)",
    permission: "task:write",
    responses: {
      200: TaskContractResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/github-issue",
    summary: "Create a GitHub issue from an approved task contract",
    permission: "task:write",
    request: CreateGithubIssueRequestSchema,
    responses: {
      200: TaskGithubIssueSchema,
      201: TaskGithubIssueSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      502: ErrorResponseSchema,
    },
  },

  // TaskActivityController (/projects/:projectSlug/tasks/:number/activity, /projects/:projectSlug/tasks/:number/comments)
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}/activity",
    summary: "Get task activity timeline and comments",
    permission: "task:read",
    query: TaskActivityQuerySchema,
    responses: {
      200: TaskActivityResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/comments",
    summary: "Add a comment to task",
    permission: "task:write",
    request: TaskCommentCreateSchema,
    responses: {
      201: TaskCommentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },

  // TaskPullRequestsController (/projects/:projectSlug/tasks/:number/pull-requests)
  // TaskPrReviewsController (/projects/:projectSlug/tasks/:number/pull-requests/:repoId/:prNumber/reviews, /projects/:projectSlug/tasks/:number/reviews)
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}/reviews",
    summary: "List latest 20 PR reviews for a task",
    permission: "task:read",
    responses: {
      200: TaskPrReviewsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/pull-requests/{repoId}/{prNumber}/reviews",
    summary: "Queue a Claude PR review for a pull request linked to the task (org_admin or maintainer only)",
    permission: "task:write",
    responses: {
      200: PrReviewSchema,
      202: PrReviewSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/reviews/{reviewId}/publish",
    summary: "Publish a completed Claude PR review as a claude-review GitHub check run (org_admin or maintainer only)",
    permission: "task:write",
    responses: {
      200: PrReviewSchema,
      201: PrReviewSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      502: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/reviews/{reviewId}/fix",
    summary: "Dispatch a fix run for a CHANGES_REQUIRED PR review",
    permission: "dispatch:execute",
    request: DispatchRunSchema,
    responses: {
      200: RunSchema,
      201: RunSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },

  // RunsController (/projects/:projectSlug/tasks/:number/dispatch, /runs/:id, etc.)
  {
    method: "GET",
    path: "/runs",
    summary: "List all agent runs for organization with filtering and pagination",
    permission: "run:read",
    query: RunsQuerySchema,
    responses: {
      200: RunsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/dispatch",
    summary: "Dispatch a new agent run for task",
    permission: "dispatch:execute",
    request: DispatchRunSchema,
    headers: [
      {
        name: "Idempotency-Key",
        in: "header",
        required: false,
        description: "Optional idempotency key (8-100 chars, ^[A-Za-z0-9_-]{8,100}$) for idempotent dispatch",
        schema: {
          type: "string",
          pattern: "^[A-Za-z0-9_-]{8,100}$",
        },
      },
    ],
    responses: {
      200: RunSchema,
      201: RunSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{projectSlug}/tasks/{number}/runs",
    summary: "List runs for a specific task",
    permission: "run:read",
    query: RunListQuerySchema,
    responses: {
      200: RunListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/runs/{id}",
    summary: "Get agent run by UUID",
    permission: "run:read",
    responses: {
      200: RunSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/runs/{id}/patch-proposals",
    summary: "List stored patch proposals for an agent run",
    permission: "run:read",
    responses: {
      200: RunPatchProposalsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{projectSlug}/tasks/{number}/assisted-runs",
    summary: "Create an assisted run for a task (human executes locally)",
    permission: "dispatch:execute",
    request: CreateAssistedRunSchema,
    responses: {
      201: RunSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/runs/{id}/assisted-brief",
    summary: "Get redacted task brief and safety reminders for an assisted run",
    permission: "run:read",
    responses: {
      200: AssistedBriefResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/runs/{id}/assisted-pr",
    summary: "Link a GitHub PR URL to complete an assisted run",
    permission: "dispatch:execute",
    request: LinkAssistedPrSchema,
    responses: {
      200: RunSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/runs/{id}/cancel",
    summary: "Cancel an active or queued run",
    permission: "dispatch:execute",
    responses: {
      200: RunSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },

  // RunAgentController: SDK-2a (ADR-013 §2.5, §2.6) tool approvals and events of sdk_agent runs
  {
    method: "GET",
    path: "/runs/{id}/tool-approvals",
    summary: "List tool approvals of a run (newest first)",
    permission: "run:read",
    responses: { 200: RunToolApprovalsResponseSchema, 401: ErrorResponseSchema, 403: ErrorResponseSchema, 404: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/runs/{id}/tool-approvals/{approvalId}/decision",
    summary: "Allow or deny a pending tool call of a running sdk_agent run (human decision, audited)",
    permission: "run_tool_approval:decide",
    request: ToolApprovalDecisionRequestSchema,
    responses: {
      200: RunToolApprovalSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/tool-approvals",
    summary: "Inbox: pending tool approvals the user may decide, across projects of the active org",
    permission: "run_tool_approval:decide",
    responses: { 200: RunToolApprovalsResponseSchema, 401: ErrorResponseSchema, 403: ErrorResponseSchema },
  },
  {
    method: "GET",
    path: "/runs/{id}/events",
    summary: "List redacted events of a run, paged by seq",
    permission: "run:read",
    query: RunEventsQuerySchema,
    responses: { 200: RunEventsResponseSchema, 401: ErrorResponseSchema, 403: ErrorResponseSchema, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
  },
  {
    method: "GET",
    path: "/runs/{id}/events/stream",
    summary: "Server-sent events (text/event-stream) of a run; closes after about 25 s, reconnect with after=<last seq>",
    permission: "run:read",
    query: RunEventsStreamQuerySchema,
    responses: { 200: null, 401: ErrorResponseSchema, 403: ErrorResponseSchema, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
  },

  // PlatformOrgsController (/platform/orgs)
  {
    method: "GET",
    path: "/platform/orgs",
    summary: "List all organizations (platform admin only)",
    permission: "platform:org:read",
    query: OrgListQuerySchema,
    responses: {
      200: OrgListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/platform/orgs/{slug}",
    summary: "Get organization by slug (platform admin only)",
    permission: "platform:org:read",
    responses: {
      200: OrgSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/platform/orgs",
    summary: "Create a new organization (platform admin only)",
    permission: "platform:org:write",
    request: OrgCreateSchema,
    responses: {
      201: OrgSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/platform/orgs/{slug}",
    summary: "Update organization name (platform admin only)",
    permission: "platform:org:write",
    request: OrgUpdateSchema,
    responses: {
      200: OrgSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/platform/orgs/{slug}/archive",
    summary: "Archive organization (platform admin only)",
    permission: "platform:org:write",
    responses: {
      200: OrgSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/platform/orgs/{slug}/restore",
    summary: "Restore archived organization (platform admin only)",
    permission: "platform:org:write",
    responses: {
      200: OrgSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "PUT",
    path: "/platform/orgs/{orgSlug}/provider-accounts/{id}/secret",
    summary: "Set or rotate encrypted API key for an org api-mode provider account (Anthropic/Google, platform admin + step-up, SEC-3/GEM-3)",
    permission: "platform:org:write",
    request: ProviderAccountSecretSetSchema,
    responses: {
      200: ProviderAccountSecretSetResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/platform/orgs/{orgSlug}/provider-accounts/{id}/secret",
    summary: "Clear encrypted API key for an org provider account (Anthropic/Google, platform admin + step-up, SEC-3/GEM-3)",
    permission: "platform:org:write",
    responses: {
      200: ProviderAccountSecretClearResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // DashboardController (/dashboard)
  {
    method: "GET",
    path: "/dashboard",
    summary: "Get organization dashboard summary metrics",
    permission: "dashboard:read",
    responses: {
      200: DashboardSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },

  // PortfolioController (/portfolio)
  {
    method: "GET",
    path: "/portfolio",
    summary: "Get read-only executive portfolio overview per project with drilldown links",
    permission: "dashboard:read",
    query: PortfolioQuerySchema,
    responses: {
      200: PortfolioResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // RunMetricsController (/metrics/runs)
  {
    method: "GET",
    path: "/metrics/runs",
    summary: "Get run execution latency, failure rate, backlog, stuck runs, and display-only alerts",
    permission: "dashboard:read",
    query: RunMetricsQuerySchema,
    responses: {
      200: RunMetricsResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },

  // UsageAnalyticsController (/usage)
  {
    method: "GET",
    path: "/usage",
    summary: "Get estimated provider token usage and cost analytics for a month (Asia/Ho_Chi_Minh)",
    permission: "provider_account:read",
    query: UsageQuerySchema,
    responses: {
      200: UsageAnalyticsResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },

  // BudgetsController (/budgets)
  {
    method: "GET",
    path: "/budgets",
    summary: "Get monthly budgets and usage for the active organization and its provider accounts",
    permission: "provider_account:read",
    responses: {
      200: OrgBudgetsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },

  // ApprovalsController (/approvals)
  {
    method: "GET",
    path: "/approvals",
    summary: "List release approval records for organization",
    permission: "approval:read",
    query: ApprovalListQuerySchema,
    responses: {
      200: ApprovalListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/approvals/pending-releases",
    summary: "List recent release manifests and derived approval status for organization",
    permission: "approval:read",
    responses: {
      200: PendingReleasesResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/approvals/queues",
    summary: "List read-only release trains, open hotfixes, and display-only approval windows",
    permission: "approval:read",
    responses: {
      200: ApprovalQueuesResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/approvals/{id}",
    summary: "Get release approval by UUID",
    permission: "approval:read",
    responses: {
      200: ApprovalSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/approvals/receipts/export",
    summary: "Export immutable release approval receipts as JSON or CSV for archival",
    permission: "audit:read",
    query: ApprovalReceiptsExportQuerySchema,
    responses: {
      200: ApprovalReceiptsExportJsonSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/releases/calendar",
    summary: "Get read-only monthly release and approval calendar in Asia/Ho_Chi_Minh",
    permission: "approval:read",
    query: ReleaseCalendarQuerySchema,
    responses: {
      200: ReleaseCalendarResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // OwnerInboxController (/owner-inbox)
  {
    method: "GET",
    path: "/owner-inbox",
    summary: "Get pending owner inbox items (releases, open PRs, unapproved contracts, open escalations)",
    permission: "approval:read",
    responses: {
      200: OwnerInboxResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
    },
  },

  // WorkerApiController (/worker-api/v1): D6-4a, bearer worker token, off unless WORKER_API_ENABLED=true (404)
  {
    method: "POST",
    path: "/worker-api/v1/instances",
    summary: "Register a remote worker instance (runner VPS)",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiRegisterRequestSchema,
    responses: { 201: WorkerApiRegisterResponseSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/worker-api/v1/instances/{instanceId}/heartbeat",
    summary: "Heartbeat a remote worker instance and renew leases of its runs",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiHeartbeatRequestSchema,
    responses: {
      200: WorkerApiHeartbeatResponseSchema,
      401: ErrorResponseSchema,
      404: ErrorResponseSchema,
      410: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/worker-api/v1/instances/{instanceId}/stop",
    summary: "Mark a remote worker instance as stopped",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    responses: { 204: null, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/worker-api/v1/instances/{instanceId}/claim",
    summary: "Claim one queued run for a remote worker instance (optional body selects sdk_agent, SDK-1)",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiClaimRequestSchema,
    requestOptional: true,
    responses: { 200: WorkerApiClaimResponseSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/worker-api/v1/runs/{runId}/complete",
    summary: "Complete a run held by a remote worker instance",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiCompleteRequestSchema,
    responses: { 200: WorkerApiCompleteResponseSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/worker-api/v1/runs/{runId}/repo-token",
    summary: "Issue a short-lived installation token scoped to the run's linked repository (D6-4b)",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiRepoTokenRequestSchema,
    responses: { 200: WorkerApiRepoTokenResponseSchema, 401: ErrorResponseSchema, 403: ErrorResponseSchema, 404: ErrorResponseSchema, 409: ErrorResponseSchema, 422: ErrorResponseSchema, 502: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/worker-api/v1/runs/{runId}/propose-patch",
    summary: "Ask Claude for one patch proposal for files the approved contract allows (D6-4b)",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiProposePatchRequestSchema,
    responses: { 200: WorkerApiProposePatchResponseSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 409: ErrorResponseSchema, 413: ErrorResponseSchema, 422: ErrorResponseSchema, 502: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/worker-api/v1/runs/{runId}/pull-request",
    summary: "Open a draft pull request for the run's branch; never merges (D6-4b)",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiPullRequestRequestSchema,
    responses: { 201: WorkerApiPullRequestResponseSchema, 401: ErrorResponseSchema, 403: ErrorResponseSchema, 404: ErrorResponseSchema, 409: ErrorResponseSchema, 422: ErrorResponseSchema, 502: ErrorResponseSchema },
  },

  {
    method: "POST",
    path: "/worker-api/v1/runs/{runId}/tool-approvals",
    summary: "Request a human decision for a tool call of an sdk_agent run (SDK-2a; 404 unless SDK_AGENT_ENABLED)",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiToolApprovalCreateRequestSchema,
    responses: { 201: WorkerApiToolApprovalCreateResponseSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 409: ErrorResponseSchema, 422: ErrorResponseSchema },
  },
  {
    method: "GET",
    path: "/worker-api/v1/runs/{runId}/tool-approvals/{approvalId}",
    summary: "Long-poll (wait <= 25 s) the status of a tool approval; pending expires after 30 minutes (SDK-2a)",
    permission: "public",
    query: WorkerApiToolApprovalWaitQuerySchema,
    headers: [
      { name: "Authorization", in: "header", required: true, schema: { type: "string" } },
      { name: "X-Worker-Instance-Id", in: "header", required: true, schema: { type: "string", format: "uuid" } },
      { name: "X-Claim-Token", in: "header", required: true, schema: { type: "string", format: "uuid" } },
    ],
    responses: { 200: WorkerApiToolApprovalStatusResponseSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 409: ErrorResponseSchema, 422: ErrorResponseSchema },
  },
  {
    method: "POST",
    path: "/worker-api/v1/runs/{runId}/events",
    summary: "Append a batch of redacted run events; a resent seq is ignored, payloads over 8 KB are cut (SDK-2a). sdk_agent runs: 404 unless SDK_AGENT_ENABLED; remote_coding runs: milestone codes only (RUN-PROGRESS-1)",
    permission: "public",
    headers: [{ name: "Authorization", in: "header", required: true, schema: { type: "string" } }],
    request: WorkerApiRunEventsRequestSchema,
    responses: { 200: WorkerApiRunEventsResponseSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 409: ErrorResponseSchema, 422: ErrorResponseSchema },
  },

  // WebhookController (/webhooks/github)
  {
    method: "POST",
    path: "/webhooks/github",
    summary: "Receive and verify GitHub webhook deliveries",
    permission: "public",
    headers: [
      { name: "X-Hub-Signature-256", in: "header", required: true, schema: { type: "string" } },
      { name: "X-GitHub-Event", in: "header", required: true, schema: { type: "string" } },
      { name: "X-GitHub-Delivery", in: "header", required: true, schema: { type: "string" } },
    ],
    request: z.record(z.string(), z.unknown()),
    responses: {
      200: GithubWebhookResponseSchema,
      202: GithubWebhookResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      413: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },

  // SupportProductsController (/support/products, /projects/{slug}/support-product*)
  {
    method: "GET",
    path: "/support/products",
    summary: "List support products in organization",
    permission: "support_product:read",
    query: SupportProductListQuerySchema,
    responses: {
      200: SupportProductListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/support-product",
    summary: "Get support product configuration for a project",
    permission: "support_product:read",
    responses: {
      200: SupportProductSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/support-product",
    summary: "Create support product configuration for a project",
    permission: "support_product:write",
    request: SupportProductCreateSchema,
    responses: {
      201: SupportProductSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/projects/{slug}/support-product",
    summary: "Update support product configuration",
    permission: "support_product:write",
    request: SupportProductUpdateSchema,
    responses: {
      200: SupportProductSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/projects/{slug}/support-product",
    summary: "Archive support product configuration",
    permission: "support_product:write",
    responses: {
      200: SupportProductSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/support-product/environments",
    summary: "List environments for a project support product",
    permission: "support_product:read",
    responses: {
      200: SupportProductEnvironmentListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/support-product/environments/{env}",
    summary: "Get environment configuration for a project support product",
    permission: "support_product:read",
    responses: {
      200: SupportProductEnvironmentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/support-product/environments",
    summary: "Create support product environment with server-generated publishable key",
    permission: "support_product:write",
    request: SupportProductEnvironmentCreateSchema,
    responses: {
      201: SupportProductEnvironmentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PATCH",
    path: "/projects/{slug}/support-product/environments/{env}",
    summary: "Update support product environment origins or secret reference",
    permission: "support_product:write",
    request: SupportProductEnvironmentUpdateSchema,
    responses: {
      200: SupportProductEnvironmentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/projects/{slug}/support-product/environments/{env}",
    summary: "Delete unused support product environment",
    permission: "support_product:write",
    responses: {
      200: SupportProductEnvironmentDeleteResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/support-product/environments/{env}/releases",
    summary: "List registered releases for a support product environment",
    permission: "support_product:read",
    query: SupportProductReleaseListQuerySchema,
    responses: {
      200: SupportProductReleaseListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/support-product/environments/{env}/releases",
    summary: "Register a deployed release for a support product environment",
    permission: "support_product:write",
    request: SupportProductReleaseCreateSchema,
    responses: {
      201: SupportProductReleaseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // SupportKbController (/support/products/:id/kb)
  {
    method: "GET",
    path: "/support/products/{id}/kb/documents",
    summary: "List Knowledge Base documents for a support product",
    permission: "support_product:read",
    query: SupportKbDocumentListQuerySchema,
    responses: {
      200: SupportKbDocumentListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/kb/documents",
    summary: "Create a draft Knowledge Base document revision for a support product",
    permission: "support_product:write",
    request: SupportKbDocumentCreateSchema,
    responses: {
      201: SupportKbDocumentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/kb/documents/{docId}/approve",
    summary: "Approve a draft Knowledge Base document revision",
    permission: "support_product:write",
    responses: {
      200: SupportKbDocumentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/kb/documents/{docId}/archive",
    summary: "Archive an approved Knowledge Base document revision",
    permission: "support_product:write",
    responses: {
      200: SupportKbDocumentSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/kb/search",
    summary: "Preview Knowledge Base search results for an operator",
    permission: "support_product:read",
    query: SupportKbSearchQuerySchema,
    responses: {
      200: SupportKbSearchResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // SupportKbProposalsController (/support/products/:id/kb/proposals)
  {
    method: "POST",
    path: "/support/products/{id}/kb/proposals",
    summary: "Create a Support KB edit proposal from a support ticket",
    permission: "support_kb_proposal:create",
    request: SupportKbProposalCreateSchema,
    responses: {
      201: SupportKbProposalRecordSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/kb/proposals",
    summary: "List Support KB edit proposals for a support product",
    permission: "support_kb_proposal:read",
    query: SupportKbProposalListQuerySchema,
    responses: {
      200: SupportKbProposalListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/kb/proposals/{proposalId}",
    summary: "Get a Support KB edit proposal with live stale status",
    permission: "support_kb_proposal:read",
    responses: {
      200: SupportKbProposalRecordSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/kb/proposals/{proposalId}/approve",
    summary: "Approve a pending Support KB edit proposal (org_admin four-eyes)",
    permission: "support_kb_proposal:review",
    responses: {
      200: SupportKbProposalRecordSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/kb/proposals/{proposalId}/reject",
    summary: "Reject a pending Support KB edit proposal (org_admin four-eyes)",
    permission: "support_kb_proposal:review",
    responses: {
      200: SupportKbProposalRecordSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },

  // SupportTicketsController (/support/products/:id/tickets)
  {
    method: "GET",
    path: "/support/products/{id}/tickets",
    summary: "List support tickets for a product (org_admin, maintainer; audited)",
    permission: "support_ticket:read",
    query: SupportAdminTicketListQuerySchema,
    responses: {
      200: SupportAdminTicketListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/tickets/{ticketId}",
    summary: "Get a single support ticket for a product (org_admin, maintainer; audited)",
    permission: "support_ticket:read",
    responses: {
      200: SupportAdminTicketDetailSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/tickets/{ticketId}/suggestions",
    summary: "Get read-only support suggestion bundle for a ticket (org_admin, maintainer; audited)",
    permission: "support_ticket:read",
    responses: {
      200: SupportTicketSuggestionsResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/tickets/{ticketId}/status-feedback",
    summary: "Get read-only drafted status feedback message for a support ticket (org_admin, maintainer; audited)",
    permission: "support_ticket:read",
    query: SupportTicketStatusFeedbackQuerySchema,
    responses: {
      200: SupportTicketStatusFeedbackResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/status-feedback/publish",
    summary: "Publish an approved status feedback draft to the ticket's widget conversation (org_admin or maintainer with task:write, audited)",
    permission: "support_ticket:read",
    request: SupportTicketStatusFeedbackPublishBodySchema,
    responses: {
      201: SupportTicketStatusFeedbackPublishResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/task",
    summary: "Create a linked engineering task from a support ticket upon human confirmation (org_admin or maintainer with task:write, audited)",
    permission: "support_ticket:read",
    request: SupportTicketTaskCreateSchema,
    responses: {
      200: SupportTicketTaskCreateResponseSchema,
      201: SupportTicketTaskCreateResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/severity",
    summary: "Record a human severity decision for a support ticket (org_admin or maintainer with task:write; append-only, audited)",
    permission: "support_ticket:read",
    request: SupportTicketSeverityDecisionCreateSchema,
    responses: {
      201: SupportTicketSeverityDecisionResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/answer-suggestion",
    summary: "Generate an AI KB answer suggestion for a support ticket using approved KB excerpts only (org_admin or maintainer with task:write, disabled by default, audited)",
    permission: "support_ticket:read",
    request: SupportAnswerSuggestRequestSchema,
    responses: {
      200: SupportAnswerSuggestResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      429: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/status",
    summary: "Change support ticket status (open/triaged/closed) with optimistic concurrency check and reason (org_admin or maintainer with task:write, audited)",
    permission: "support_ticket:read",
    request: SupportTicketStatusChangeSchema,
    responses: {
      200: SupportTicketStatusChangeResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "PUT",
    path: "/support/products/{id}/tickets/{ticketId}/duplicate-of",
    summary: "Mark or update a support ticket as a duplicate of another ticket in the same product (org_admin or maintainer with task:write; audited)",
    permission: "support_ticket:read",
    request: SupportTicketDuplicateLinkPutSchema,
    responses: {
      200: SupportTicketDuplicateLinkResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/support/products/{id}/tickets/{ticketId}/duplicate-of",
    summary: "Remove the manual duplicate-of link on a support ticket (org_admin or maintainer with task:write; audited)",
    permission: "support_ticket:read",
    responses: {
      200: SupportTicketDuplicateUnlinkResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/hotfix",
    summary: "Link a SEV1/SEV2 support ticket to an already-opened hotfix in the same org and project (org_admin or maintainer with task:write; audited)",
    permission: "support_ticket:read",
    request: SupportTicketHotfixLinkCreateSchema,
    responses: {
      200: SupportTicketHotfixLinkResponseSchema,
      201: SupportTicketHotfixLinkResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "DELETE",
    path: "/support/products/{id}/tickets/{ticketId}/hotfix",
    summary: "Remove the hotfix link on a support ticket (org_admin or maintainer with task:write; audited)",
    permission: "support_ticket:read",
    responses: {
      200: SupportTicketHotfixUnlinkResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/tickets/{ticketId}/fix-verification",
    summary: "Get latest fix verification, validity, and eligible deployed releases for a support ticket (org_admin, maintainer; audited)",
    permission: "support_ticket:read",
    responses: {
      200: SupportTicketFixVerificationGetResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/fix-verification",
    summary:
      "Record a human post-deploy fix verification (fixed or not_fixed) on a bug ticket (org_admin or maintainer with task:write; append-only, audited; rejects fixed after reopen with 409 newer_deployment_required unless a newer deployment_records.seq is used)",
    permission: "support_ticket:read",
    request: SupportTicketFixVerificationCreateSchema,
    responses: {
      201: SupportTicketFixVerificationCreateResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },

  // SupportEvidenceController (/support/products/:id/environments/:envId/connectors/sentry, /support/products/:id/tickets/:ticketId/evidence-links)
  {
    method: "GET",
    path: "/support/products/{id}/environments/{envId}/connectors/sentry",
    summary: "Get Sentry evidence connector configuration for a product environment (secret_ref only, never secret; disabled unless SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true)",
    permission: "support_product:read",
    responses: {
      200: SupportProductConnectorConfigSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "PUT",
    path: "/support/products/{id}/environments/{envId}/connectors/sentry",
    summary: "Create or update Sentry evidence connector configuration for a product environment (secret_ref only; disabled unless SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true)",
    permission: "support_product:write",
    request: SupportSentryConnectorConfigPutSchema,
    responses: {
      200: SupportProductConnectorConfigSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/products/{id}/tickets/{ticketId}/evidence-links",
    summary: "List redacted external evidence links attached to a support ticket (disabled unless SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true)",
    permission: "support_ticket:read",
    responses: {
      200: SupportTicketEvidenceLinkListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/products/{id}/tickets/{ticketId}/evidence-links",
    summary: "Fetch Sentry event or attach user-pasted PostHog replay link for a support ticket (requires support_ticket:read + task:write and consent; disabled unless SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true)",
    permission: "support_ticket:read",
    request: SupportTicketEvidenceFetchRequestSchema,
    responses: {
      200: SupportTicketEvidenceLinkSchema,
      201: SupportTicketEvidenceLinkSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },

  // SupportEmbedController (/support/embed)
  {
    method: "GET",
    path: "/support/embed/frame-policy",
    summary: "Get allowed frame-ancestors origins for an active support product environment",
    permission: "public",
    query: SupportEmbedFramePolicyQuerySchema,
    responses: {
      200: SupportEmbedFramePolicyResponseSchema,
      404: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/embed/handshake",
    summary: "Perform support widget handshake and issue short-lived conversation token",
    permission: "public",
    request: SupportEmbedHandshakeRequestSchema,
    responses: {
      200: SupportEmbedHandshakeResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/embed/messages",
    summary: "Post a message in an active support widget conversation",
    permission: "public",
    headers: [
      { name: "Authorization", in: "header", required: true, schema: { type: "string" } },
    ],
    request: SupportEmbedMessageCreateSchema,
    responses: {
      201: SupportEmbedMessageCreateResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      404: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/embed/messages",
    summary: "List messages for the authenticated support widget conversation",
    permission: "public",
    headers: [
      { name: "Authorization", in: "header", required: true, schema: { type: "string" } },
    ],
    query: SupportEmbedMessageListQuerySchema,
    responses: {
      200: SupportEmbedMessageListResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      404: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/support/embed/tickets",
    summary: "Create a support ticket from an authenticated (non-anonymous) widget conversation",
    permission: "public",
    headers: [
      { name: "Authorization", in: "header", required: true, schema: { type: "string" } },
    ],
    request: SupportTicketCreateSchema,
    responses: {
      201: SupportEmbedTicketSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/support/embed/tickets",
    summary: "List support tickets belonging to the authenticated widget user",
    permission: "public",
    headers: [
      { name: "Authorization", in: "header", required: true, schema: { type: "string" } },
    ],
    query: SupportEmbedTicketListQuerySchema,
    responses: {
      200: SupportEmbedTicketListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
      429: ErrorResponseSchema,
    },
  },

  // DocsDraftController (/projects/:slug/docs-drafts)
  {
    method: "POST",
    path: "/projects/{slug}/docs-drafts",
    summary: "Generate a release documentation draft (DRAFT only) using Claude API",
    permission: "docs_draft:generate",
    request: DocsDraftGenerateRequestSchema,
    responses: {
      201: DocsDraftSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
      429: ErrorResponseSchema,
      503: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/docs-drafts",
    summary: "List release documentation drafts for a project",
    permission: "docs_draft:read",
    query: DocsDraftListQuerySchema,
    responses: {
      200: DocsDraftListResponseSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "GET",
    path: "/projects/{slug}/docs-drafts/{id}",
    summary: "Get a release documentation draft by ID",
    permission: "docs_draft:read",
    responses: {
      200: DocsDraftSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/docs-drafts/{id}/review",
    summary: "Review a release documentation draft at an exact content digest (never by one of its authors)",
    permission: "docs_draft:review",
    request: DocsDraftReviewRequestSchema,
    responses: {
      200: DocsDraftSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
      422: ErrorResponseSchema,
    },
  },
  {
    method: "POST",
    path: "/projects/{slug}/docs-drafts/{id}/publish",
    summary: "Publish a reviewed release document of a deployed release as an immutable version (never by an author)",
    permission: "docs_draft:publish",
    responses: {
      200: DocsDraftSchema,
      401: ErrorResponseSchema,
      403: ErrorResponseSchema,
      404: ErrorResponseSchema,
      409: ErrorResponseSchema,
    },
  },
];

/** Strip top-level $schema for subschema inlining in OpenAPI 3.1. */
export function cleanJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const full = { ...(z.toJSONSchema(schema) as Record<string, unknown>) };
  delete full.$schema;
  return full;
}

function defaultStatusDescription(status: number | string): string {
  const code = Number(status);
  switch (code) {
    case 200:
      return "Successful response";
    case 201:
      return "Resource created successfully";
    case 204:
      return "No content";
    case 302:
      return "Found (redirect)";
    case 303:
      return "See Other (redirect)";
    case 400:
      return "Bad request";
    case 401:
      return "Unauthorized (authentication required)";
    case 403:
      return "Forbidden (insufficient permissions or denied)";
    case 404:
      return "Resource not found";
    case 409:
      return "Conflict (state conflict or uniqueness violation)";
    case 422:
      return "Unprocessable entity (validation failure)";
    case 429:
      return "Too many requests (rate limit exceeded)";
    case 500:
      return "Internal server error";
    case 502:
      return "Bad gateway (upstream GitHub API error)";
    case 503:
      return "Service unavailable";
    default:
      return code >= 400 ? "Error response" : "Success";
  }
}

/**
 * Builds deterministic OpenAPI 3.1.0 document from the registry.
 */
export function buildOpenApiDocument(): OpenApiDocument {
  // Sort paths alphabetically
  const uniquePaths = Array.from(new Set(API_OPERATIONS.map((op) => op.path))).sort();

  const pathsObj: Record<string, Record<string, OpenApiOperationObject>> = {};

  const methodOrder: Record<HttpMethod, number> = {
    GET: 1,
    POST: 2,
    PUT: 3,
    PATCH: 4,
    DELETE: 5,
  };

  for (const path of uniquePaths) {
    const opsForPath = API_OPERATIONS.filter((op) => op.path === path).sort(
      (a, b) => (methodOrder[a.method] ?? 99) - (methodOrder[b.method] ?? 99),
    );

    const methodsMap: Record<string, OpenApiOperationObject> = {};

    for (const op of opsForPath) {
      const methodKey = op.method.toLowerCase();
      const parameters: OpenApiParameter[] = [];

      // Extract path parameters from route template e.g. {slug}, {number}
      const pathParamMatches = Array.from(op.path.matchAll(/\{([^}]+)\}/g));
      for (const match of pathParamMatches) {
        const paramName = match[1];
        if (paramName) {
          parameters.push({
            name: paramName,
            in: "path",
            required: true,
            schema: { type: "string" },
          });
        }
      }

      // Extract query parameters from query schema if present
      if (op.query) {
        const queryJson = cleanJsonSchema(op.query);
        const properties = (queryJson.properties as Record<string, Record<string, unknown>>) || {};
        const requiredList = (queryJson.required as string[]) || [];

        for (const qKey of Object.keys(properties).sort()) {
          parameters.push({
            name: qKey,
            in: "query",
            required: requiredList.includes(qKey),
            schema: properties[qKey],
          });
        }
      }

      // Extract header parameters if present
      if (op.headers) {
        parameters.push(...op.headers);
      }

      const opResponses: Record<string, { description: string; content?: { "application/json": { schema: Record<string, unknown> } } }> = {};

      const sortedStatuses = Object.keys(op.responses).sort((a, b) => Number(a) - Number(b));

      for (const status of sortedStatuses) {
        const schema = op.responses[status];
        const statusCode = Number(status);

        if (statusCode >= 400 && (schema == null || schema === ErrorResponseSchema)) {
          opResponses[status] = {
            description: defaultStatusDescription(status),
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" },
              },
            },
          };
        } else if (schema != null) {
          opResponses[status] = {
            description: defaultStatusDescription(status),
            content: {
              "application/json": {
                schema: cleanJsonSchema(schema),
              },
            },
          };
        } else {
          opResponses[status] = {
            description: defaultStatusDescription(status),
          };
        }
      }

      const operationObject: OpenApiOperationObject = {
        summary: op.summary,
        responses: opResponses,
      };

      if (op.permission) {
        operationObject["x-permission"] = op.permission;
      }

      if (parameters.length > 0) {
        operationObject.parameters = parameters;
      }

      if (op.request) {
        operationObject.requestBody = {
          required: !op.requestOptional,
          content: {
            "application/json": {
              schema: cleanJsonSchema(op.request),
            },
          },
        };
      }

      methodsMap[methodKey] = operationObject;
    }

    pathsObj[path] = methodsMap;
  }

  const errorResponseJson = cleanJsonSchema(ErrorResponseSchema);
  const errorIssueJson = cleanJsonSchema(ErrorIssueSchema);

  return {
    openapi: "3.1.0",
    info: {
      title: "AI Dev Team Control Center API",
      version: "0.1.0",
      description:
        "API specification for AI Dev Team Control Center. OpenAPI 3.1.0 document in JSON format (valid YAML semantics without YAML parser dependency).",
    },
    paths: pathsObj,
    components: {
      schemas: {
        ErrorResponse: errorResponseJson,
        ErrorIssue: errorIssueJson,
      },
    },
  };
}
