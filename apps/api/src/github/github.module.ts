import { Module } from "@nestjs/common";
import { ProjectGithubController } from "./project-github.controller";
import { WebhookController } from "./webhook.controller";
import { WebhookService } from "./webhook.service";

@Module({
  controllers: [WebhookController, ProjectGithubController],
  providers: [WebhookService],
  exports: [WebhookService],
})
export class GithubModule {}
