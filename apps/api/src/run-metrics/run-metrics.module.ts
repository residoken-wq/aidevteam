import { Module } from "@nestjs/common";
import { RunMetricsController } from "./run-metrics.controller";
import { RunMetricsService } from "./run-metrics.service";

@Module({
  controllers: [RunMetricsController],
  providers: [RunMetricsService],
  exports: [RunMetricsService],
})
export class RunMetricsModule {}
