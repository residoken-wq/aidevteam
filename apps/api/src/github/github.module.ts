import { Module } from "@nestjs/common";
import { GithubCheckRunService } from "./check-run.service";
import { GithubIssueService } from "./issue.service";
import { ProjectGithubController } from "./project-github.controller";
import { WebhookController } from "./webhook.controller";
import { WebhookService } from "./webhook.service";

@Module({
  controllers: [WebhookController, ProjectGithubController],
  providers: [WebhookService, GithubIssueService, GithubCheckRunService],
  exports: [WebhookService, GithubIssueService, GithubCheckRunService],
})
export class GithubModule {}
