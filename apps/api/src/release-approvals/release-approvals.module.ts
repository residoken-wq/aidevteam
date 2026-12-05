import { Module } from "@nestjs/common";
import { LogApprovalNotificationPort } from "./notification.port";

export const APPROVAL_NOTIFICATION_PORT = Symbol("APPROVAL_NOTIFICATION_PORT");

@Module({
  providers: [
    {
      provide: APPROVAL_NOTIFICATION_PORT,
      useClass: LogApprovalNotificationPort,
    },
  ],
  exports: [APPROVAL_NOTIFICATION_PORT],
})
export class ReleaseApprovalsModule {}
