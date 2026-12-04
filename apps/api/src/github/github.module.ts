import { Module } from "@nestjs/common";
import { GithubIssueService } from "./issue.service";
import { ProjectGithubController } from "./project-github.controller";
import { WebhookController } from "./webhook.controller";
import { WebhookService } from "./webhook.service";

@Module({
  controllers: [WebhookController, ProjectGithubController],
  providers: [WebhookService, GithubIssueService],
  exports: [WebhookService, GithubIssueService],
})
export class GithubModule {}
