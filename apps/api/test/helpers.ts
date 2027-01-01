import {
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
  DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
  DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
  DEFAULT_WORKER_LEASE_MS,
  type AppConfig,
} from "../src/config";

/** Fake configuration for tests. No real credentials. */
export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 3001,
    databaseUrl: "postgres://unused@127.0.0.1:1/unused_test",
    publicBaseUrl: "https://cc.example.com",
    github: {
      clientId: "Iv1.testclientid",
      clientSecret: "fake-client-secret-for-tests-only",
      callbackUrl: "https://cc.example.com/auth/github/callback",
    },
    sessionTtlMinutes: 60,
    mockWorkerEnabled: false,
    trustedProxies: [],
    approvalRepo: null,
    claudeManager: {
      enabled: false,
      apiKey: null,
      monthlyBudgetUsd: null,
    },
    defaultBudgetOrg: null,
    providerSecretKek: {
      dir: null,
      currentVersion: null,
    },
    webauthn: {
      enabled: false,
      rpId: null,
      rpName: null,
      origins: [],
    },
    githubWebhook: {
      enabled: false,
      secret: null,
      appId: null,
    },
    githubIssues: {
      enabled: false,
      appId: null,
      installationId: null,
      privateKeyFile: null,
    },
    claudePrReview: {
      enabled: false,
      appId: null,
      installationId: null,
      privateKeyFile: null,
    },
    githubChecksPublish: {
      enabled: false,
      appId: null,
      installationId: null,
      privateKeyFile: null,
    },
    releaseApprovalVerify: {
      enabled: false,
      appId: null,
      installationId: null,
      privateKeyFile: null,
      approverGithubIds: [],
    },
    notificationEmail: {
      enabled: false,
      host: null,
      port: null,
      secure: true,
      requireTls: true,
      user: null,
      passwordFile: null,
      from: null,
      to: [],
    },
    trustedReviewAppId: null,
    fixLoopMaxAttempts: 2,
    agentMonitorStaleMs: DEFAULT_WORKER_LEASE_MS,
    runMetricsAlerts: {
      failureRateAbove: null,
      queueWaitP95AboveMs: null,
      queuedMaxAgeMs: null,
      runningUnconfirmedAbove: null,
    },
    supportGateway: {
      enabled: false,
      rateLimit: {
        windowSeconds: DEFAULT_SUPPORT_RATE_LIMIT_WINDOW_SECONDS,
        handshakePerIp: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_IP,
        handshakePerKey: DEFAULT_SUPPORT_RATE_LIMIT_HANDSHAKE_PER_KEY,
        messagePerIp: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_IP,
        messagePerConversation: DEFAULT_SUPPORT_RATE_LIMIT_MESSAGE_PER_CONV,
      },
    },
    supportEvidenceConnectors: {
      enabled: false,
    },
    supportAnswer: {
      enabled: false,
      maxTokens: 1024,
      monthlyBudgetUsd: null,
    },
    docsDraft: {
      enabled: false,
      maxTokens: 4096,
    },
    ...overrides,
  };
}
