import { Module } from "@nestjs/common";
import { GithubCheckRunService } from "./check-run.service";
import { GithubInstallationRepoSyncService } from "./installation-repo-sync.service";
import { GithubIssueService } from "./issue.service";
import { ProjectGithubController } from "./project-github.controller";
import { WebhookController } from "./webhook.controller";
import { WebhookService } from "./webhook.service";

@Module({
  controllers: [WebhookController, ProjectGithubController],
  providers: [WebhookService, GithubIssueService, GithubCheckRunService, GithubInstallationRepoSyncService],
  exports: [WebhookService, GithubIssueService, GithubCheckRunService, GithubInstallationRepoSyncService],
})
export class GithubModule {}
