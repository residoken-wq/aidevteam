import { Module } from "@nestjs/common";
import { PendingReleasesService } from "../approvals/pending-releases.service";
import { OwnerInboxController } from "./owner-inbox.controller";
import { OwnerInboxService } from "./owner-inbox.service";

@Module({
  controllers: [OwnerInboxController],
  providers: [PendingReleasesService, OwnerInboxService],
  exports: [OwnerInboxService],
})
export class OwnerInboxModule {}
