# Kiểm toán các truy vấn đọc/ghi `agent_runs` đối với Assisted Runs (`MO-16G`)

**Ngày:** 2026-12-29  
**Phạm vi:** Toàn bộ các truy vấn SQL đọc hoặc ghi bảng `agent_runs` trong `apps/api/src`, `packages/db/src`, và `deploy/*.sh`.  
**Bối cảnh:** Assisted runs (#473 / `MO-16C`) có `worker_id IS NULL`, `execution_mode = 'assisted'`, không có lease (`lease_owner IS NULL`, `lease_expires_at IS NULL`, `claim_token IS NULL`), và có thể ở trạng thái `RUNNING` nhiều ngày. PR #482 đã sửa `recoverUnleasedRuns()` trong `run-queue.service.ts`. Báo cáo này kiểm tra mọi điểm đọc/ghi `agent_runs` còn lại để phát hiện các trường hợp:
- Bị loại bỏ do `INNER JOIN workers`
- Làm sai lệch số đếm / thời lượng (`duration`) / tỷ lệ thành công (`failure_rate`) / chi phí
- Kích hoạt cảnh báo stuck-run hoặc retry ngoài ý muốn
- Crash do `worker_id` là `NULL`

## Tóm tắt kết quả

| Kết luận | Số lượng | Chi tiết chính |
| --- | ---: | --- |
| **BUG** | 3 | `run-metrics.sql.ts:119` (`running_unconfirmed_count`), `agent-monitor.service.ts:77` (`agents` live status), `run-agent.service.ts:229` (`loadRunInOrg` INNER JOIN `workers`) |
| **PRODUCT_DECISION** | 1 (kèm trong `run-metrics.sql.ts:119`) | `run_duration_ms` (`p50`/`p95`/`max`), `counts`, `failure_rate` gộp assisted runs (chạy nhiều ngày) vào chung với worker runs |
| **OK** | 58 | Các truy vấn còn lại xử lý đúng `worker_id NULL` / `execution_mode = 'assisted'` |

---

## Bảng kiểm toán chi tiết (`file:line`)

| # | Vị trí (`file:line`) | Hàm / Ngữ cảnh | Thao tác | Ảnh hưởng với Assisted Run | Kết luận | Lý do |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `apps/api/src/agent-monitor/agent-monitor.service.ts:77` | `AgentMonitorService.getMonitor` | `SELECT` active runs (`QUEUED`, `RUNNING`) | Không lọc `execution_mode = 'worker'`; `runsByAgentId` nhận run `RUNNING` với `lease_expires_at = null`, `instance = null`; `runsByWorkerId` đặt key `null` | **BUG** | Nếu task có `agent_id`, `deriveLiveStatus()` đánh dấu agent là `status: "unknown"` và `running_unconfirmed: 1`. Ngoài ra `runsByWorkerId.set(null, ...)` đưa `null` vào `activeWorkerIds` (lệch kiểu TS `string`, Postgres `= ANY($2::uuid[])` bỏ qua `NULL` nên không crash). |
| 2 | `apps/api/src/agent-monitor/agent-monitor.service.ts:139` | `AgentMonitorService.getMonitor` | `SELECT max(ar.finished_at)` theo `worker_id` | Không khớp `ar.worker_id = w.id` vì `worker_id IS NULL` | **OK** | Assisted run không gắn với worker nào, không ảnh hưởng `last_run_finished_at` của worker. |
| 3 | `apps/api/src/dashboard/dashboard.controller.ts:55` | `DashboardController.getSummary` | `SELECT status, count(*)` 7 ngày qua | Đếm chung vào `runs7d` | **OK** | Không join `workers`, không crash. `runs7d` phản ánh tổng số run trong org. |
| 4 | `apps/api/src/dashboard/dashboard.controller.ts:68` | `DashboardController.getSummary` | `SELECT` 5 run gần nhất | Hiển thị assisted run trong `recentRuns` | **OK** | Join `tasks` và `projects`, không join `workers`. |
| 5 | `apps/api/src/llm-proxy/llm-proxy.ts:390` | `authenticate` | `SELECT` xác thực `run_llm_tokens` | Bị loại bởi `JOIN workers w` + `w.type = 'sdk_agent'` + `lease_owner` | **OK** | Có chủ đích: LLM proxy chỉ cấp token cho `sdk_agent` worker đang giữ lease; assisted run không bao giờ có `run_llm_tokens`. |
| 6 | `apps/api/src/providers/claude-coding-adapter.ts:133` | `ClaudeCodingAdapter.proposePatch` | `SELECT` `provider_account_id, model` theo `runId` | Không chạy với assisted run | **OK** | Chỉ gọi từ `worker-run.service.ts` sau khi kiểm tra `lease_owner` + `claim_token`. |
| 7 | `apps/api/src/providers/coding-adapter-resolver.ts:150` | `CodingAdapterResolver.runBinding` | `SELECT` `provider_account_id, model` theo `runId` | Không chạy với assisted run | **OK** | Chỉ gọi từ `worker-run.service.ts` cho luồng `propose-patch` của worker. |
| 8a | `apps/api/src/run-metrics/run-metrics.sql.ts:119` | `queryRunMetrics` (`running_unconfirmed_count`) | `SELECT COUNT(*) FILTER (WHERE status = 'RUNNING' AND NOT (...lease...))` | Mọi assisted run đang `RUNNING` đều bị tính là `running_unconfirmed` | **BUG** | Assisted run không có `lease_expires_at` hay `worker_instance` heartbeat theo thiết kế, nên luôn làm tăng `stuck.running_unconfirmed` và kích hoạt cảnh báo `running_unconfirmed_above`. |
| 8b | `apps/api/src/run-metrics/run-metrics.sql.ts:119` | `queryRunMetrics` (`run_duration_ms`, `counts`, `failure_rate`) | `SELECT` tổng hợp metrics theo cửa sổ thời gian | Assisted run chạy nhiều ngày làm lệch `run_duration_ms` (`p50`/`p95`/`max`), và trộn vào `counts` / `failure_rate` | **PRODUCT_DECISION** | Cần quyết định sản phẩm: tách riêng metrics của `assisted` vs `worker` hay loại trừ `assisted` khỏi `run_duration_ms` / `failure_rate` SLA của worker. |
| 9 | `apps/api/src/run-metrics/run-metrics.sql.ts:307` | `queryPortfolioRunSummaries` | `SELECT` đếm run theo `project_id` | Không join `workers`, không tính duration hay stuck | **OK** | Chỉ đếm trạng thái active và finished theo project; không crash, không kích hoạt cảnh báo stuck. |
| 10 | `apps/api/src/runs/coding-runner.ts:514` | `loadCodingRunContext` | `SELECT` ngữ cảnh task/project/org | Không chạy với assisted run | **OK** | Chỉ gọi sau `requireHeldRun` (`lease_owner` + `claim_token`). |
| 11 | `apps/api/src/runs/fix-loop.service.ts:90` | `countFixLoopAttempts` | `SELECT COUNT(ar.id)` join `pr_reviews` | Không khớp nếu `fix_review_id IS NULL` | **OK** | Không join `workers`. |
| 12 | `apps/api/src/runs/fix-loop.service.ts:169` | `buildPromptForRun` | `SELECT` task + `fix_review_id` | Không chạy với assisted run | **OK** | Chỉ dùng cho coding adapter; không join `workers`. |
| 13 | `apps/api/src/runs/fix-loop.service.ts:300` | `triggerFix` | `SELECT id` check active fix run | Không khớp (`fix_review_id IS NULL`) | **OK** | Không join `workers`. |
| 14 | `apps/api/src/runs/fix-loop.service.ts:346` | `triggerFix` | `SELECT id` check `SUCCEEDED` fix run | Không khớp (`fix_review_id IS NULL`) | **OK** | Không join `workers`. |
| 15 | `apps/api/src/runs/fix-loop.service.ts:505` | `getTaskFixLoopSummary` | `SELECT COUNT(ar.id)` theo `pr_reviews` | Không khớp (`fix_review_id IS NULL`) | **OK** | Không join `workers`. |
| 16 | `apps/api/src/runs/fix-loop.service.ts:534` | `getTaskFixLoopSummary` | `SELECT DISTINCT ON` fix run theo PR | Không khớp (`fix_review_id IS NULL`) | **OK** | Không join `workers`. |
| 17 | `apps/api/src/runs/run-agent.controller.ts:170` | `RunAgentController.stream` | `SELECT status FROM agent_runs` | Chỉ chạy sau `loadRunInOrg` | **OK** | Bản thân query không join `workers` (nhưng bị chặn trước đó bởi `loadRunInOrg` ở mục 20). |
| 18 | `apps/api/src/runs/run-agent.service.ts:38` | `assertHeldSdkRun` | `SELECT` với `JOIN workers w` + `lease_owner` | Từ chối assisted run | **OK** | Endpoint Worker API dành riêng cho `sdk_agent` đang giữ lease. |
| 19 | `apps/api/src/runs/run-agent.service.ts:55` | `syncAwaitingApproval` | `UPDATE agent_runs SET awaiting_approval_since` | Không gọi cho assisted run | **OK** | Chỉ gọi trong vòng đời `run_tool_approvals` của `sdk_agent`. |
| 20 | `apps/api/src/runs/run-agent.service.ts:229` | `loadRunInOrg` | `SELECT` thông tin run với `INNER JOIN workers w` | Assisted run bị drop (`null`), trả 404 `run_not_found` | **BUG** | `RunAgentController` dùng `loadRunInOrg` cho `GET /runs/:id/events`, `/events/stream`, `/tool-approvals`. `INNER JOIN workers` làm API trả 404 thay vì danh sách rỗng hoặc thông báo phù hợp. |
| 21 | `apps/api/src/runs/run-agent.service.ts:265` | `SELECT_APPROVAL` | `JOIN agent_runs r` từ `run_tool_approvals` | Không có approval nào gắn với assisted run | **OK** | Không join `workers`. |
| 22 | `apps/api/src/runs/run-dispatch.service.ts:57` | `SELECT_RUN` | `LEFT JOIN workers w` | Trả `workerSlug: null` | **OK** | Dùng `LEFT JOIN` và `r.worker_slug ?? null`. |
| 23 | `apps/api/src/runs/run-dispatch.service.ts:174` | `dispatchInTransaction` | `SELECT` kiểm tra `idempotency_key` | Assisted run có `idempotency_key NULL` | **OK** | Không đụng độ với assisted run. |
| 24 | `apps/api/src/runs/run-dispatch.service.ts:252` | `dispatchInTransaction` | `SELECT count(*)` `status = 'QUEUED'` | Assisted run chỉ `QUEUED` thoáng qua trong transaction | **OK** | `createAssistedRun` chuyển ngay sang `RUNNING` trong cùng transaction. |
| 25 | `apps/api/src/runs/run-dispatch.service.ts:260` | `dispatchInTransaction` | `SELECT id` check active run của task | Chặn dispatch worker khi task đang có assisted run `RUNNING` | **OK** | Đúng thiết kế (ràng buộc `agent_runs_one_active_per_task_uniq`). |
| 26 | `apps/api/src/runs/run-dispatch.service.ts:268` | `dispatchInTransaction` | `SELECT id` check `worker_id = $2` bận | Không khớp vì assisted run có `worker_id IS NULL` | **OK** | Assisted run không làm bận bất kỳ worker nào. |
| 27 | `apps/api/src/runs/run-dispatch.service.ts:276` | `dispatchInTransaction` | `SELECT COALESCE(MAX(attempt), 0) + 1` | Tính đúng `attempt` tiếp theo | **OK** | Đếm chung mọi run của task. |
| 28 | `apps/api/src/runs/run-dispatch.service.ts:284` | `dispatchInTransaction` | `INSERT INTO agent_runs` | Tạo worker run | **OK** | Không ảnh hưởng assisted run. |
| 29 | `apps/api/src/runs/run-dispatch.service.ts:399` | `createAssistedRun` | `SELECT id` check active run của task | Chặn tạo assisted run nếu task đang có run active | **OK** | Đúng thiết kế. |
| 30 | `apps/api/src/runs/run-dispatch.service.ts:407` | `createAssistedRun` | `SELECT COALESCE(MAX(attempt), 0) + 1` | Tính `attempt` tiếp theo | **OK** | Đúng thiết kế. |
| 31 | `apps/api/src/runs/run-dispatch.service.ts:413` | `createAssistedRun` | `INSERT INTO agent_runs` (`execution_mode='assisted'`) | Tạo assisted run với `worker_id = NULL` | **OK** | Đúng thiết kế. |
| 32 | `apps/api/src/runs/run-dispatch.service.ts:423` | `createAssistedRun` | `UPDATE agent_runs SET status = 'RUNNING'` | Chuyển assisted run sang `RUNNING` ngay lập tức | **OK** | Đúng thiết kế. |
| 33 | `apps/api/src/runs/run-dispatch.service.ts:493` | `getAssistedBrief` | `SELECT` brief cho assisted run | Đọc task + project, không join `workers` | **OK** | Đúng thiết kế. |
| 34 | `apps/api/src/runs/run-dispatch.service.ts:561` | `linkAssistedPr` | `SELECT` metadata assisted run | Không join `workers` | **OK** | Đúng thiết kế. |
| 35 | `apps/api/src/runs/run-dispatch.service.ts:637` | `linkAssistedPr` | `UPDATE agent_runs SET status = 'SUCCEEDED'` | Hoàn tất assisted run khi link PR | **OK** | Kiểm tra `execution_mode = 'assisted'`. |
| 36 | `apps/api/src/runs/run-queue.service.ts:160` | `RunQueue.claim` | `SELECT count(*)` theo `lease_owner` | Không đếm assisted run (`lease_owner IS NULL`) | **OK** | Không chiếm slot concurrency của instance. |
| 37 | `apps/api/src/runs/run-queue.service.ts:180` | `RunQueue.claim` | `SELECT count(*)` global cap | Loại trừ assisted run (`JOIN workers` + `lease_owner IS NOT NULL`) | **OK** | Assisted run không chiếm global worker cap. |
| 38 | `apps/api/src/runs/run-queue.service.ts:199` | `RunQueue.claim` | `SELECT count(*)` org cap | Loại trừ assisted run (`JOIN workers` + `lease_owner IS NOT NULL`) | **OK** | Assisted run không chiếm org worker cap. |
| 39 | `apps/api/src/runs/run-queue.service.ts:223` | `RunQueue.claim` | `SELECT` job kế tiếp | Lọc `r.execution_mode = 'worker'` + `JOIN workers` | **OK** | Worker không bao giờ claim nhầm assisted run. |
| 40 | `apps/api/src/runs/run-queue.service.ts:250` | `RunQueue.claim` | `UPDATE agent_runs` (với `instanceId`) | Chỉ cập nhật `job.id` từ bước trên | **OK** | An toàn. |
| 41 | `apps/api/src/runs/run-queue.service.ts:266` | `RunQueue.claim` | `UPDATE agent_runs` (không `instanceId`) | Chỉ cập nhật `job.id` từ bước trên | **OK** | An toàn. |
| 42 | `apps/api/src/runs/run-queue.service.ts:322` | `RunQueue.renewLease` | `UPDATE agent_runs` theo `lease_owner` + `claim_token` | Không khớp assisted run | **OK** | Assisted run có `lease_owner` và `claim_token` là `NULL`. |
| 43 | `apps/api/src/runs/run-queue.service.ts:393` | `RunQueue.reapExpiredLeases` | `UPDATE agent_runs` (`lease_expires_at < now()`) | Bỏ qua assisted run (`lease_expires_at IS NOT NULL`) | **OK** | Assisted run chạy nhiều ngày không bị reap thành `INTERRUPTED`. |
| 44 | `apps/api/src/runs/run-queue.service.ts:449` | `RunQueue.recoverUnleasedRuns` | `SELECT id FROM agent_runs` | Lọc `execution_mode = 'worker'` (#482) | **OK** | API restart không ngắt assisted run. |
| 45 | `apps/api/src/runs/run-queue.service.ts:464` | `RunQueue.recoverUnleasedRuns` | `UPDATE agent_runs` thành `INTERRUPTED` | Lọc `r.execution_mode = 'worker'` (#482) | **OK** | Bảo vệ 2 lớp khi restart. |
| 46 | `apps/api/src/runs/run-queue.service.ts:553` | `RunQueue.complete` | `UPDATE agent_runs` theo `claim_token` | Không khớp assisted run (`claim_token IS NULL`) | **OK** | Trả `{ applied: false }`. |
| 47 | `apps/api/src/runs/run-queue.service.ts:696` | `handlePostCompletionRetry` | `SELECT` circuit breaker theo `worker_id` | Không gọi cho assisted run; `worker_id = $2` không khớp `NULL` | **OK** | An toàn. |
| 48 | `apps/api/src/runs/run-queue.service.ts:736` | `handlePostCompletionRetry` | `SELECT MAX(attempt)` | Chỉ gọi từ luồng kết thúc worker run | **OK** | An toàn. |
| 49 | `apps/api/src/runs/run-queue.service.ts:748` | `handlePostCompletionRetry` | `INSERT INTO agent_runs` (retry) | Chỉ gọi cho worker run | **OK** | Assisted run không bị auto-retry. |
| 50 | `apps/api/src/runs/run-queue.service.ts:788` | `handlePostCompletionRetry` | `UPDATE agent_runs` (dead letter) | Chỉ gọi cho worker run | **OK** | An toàn. |
| 51 | `apps/api/src/runs/runs.controller.ts:203` | `RunsController.listRuns` | `SELECT count(*)` với `LEFT JOIN workers` | Đếm đúng cả assisted run | **OK** | `LEFT JOIN workers` giữ nguyên assisted run khi không lọc theo `q.worker`. |
| 52 | `apps/api/src/runs/runs.controller.ts:214` | `RunsController.listRuns` | `SELECT_RUN` (`LEFT JOIN workers`) | Trả đầy đủ assisted run | **OK** | `workerSlug: null`, `executionMode: 'assisted'`. |
| 53 | `apps/api/src/runs/runs.controller.ts:286` | `RunsController.requireReadableRun` | `SELECT` với `LEFT JOIN workers` | Đọc được chi tiết assisted run | **OK** | Không bị drop bởi join. |
| 54 | `apps/api/src/runs/runs.controller.ts:318` | `RunsController.cancel` | `SELECT` kiểm tra tồn tại và quyền | Đọc được assisted run | **OK** | Không join `workers`. |
| 55 | `apps/api/src/runs/runs.controller.ts:341` | `RunsController.cancel` | `UPDATE agent_runs SET status = 'CANCELLED'` | Hủy được assisted run đang `RUNNING` | **OK** | Không yêu cầu `worker_id` hay `claim_token`. |
| 56 | `apps/api/src/runs/worker-api.controller.ts:203` | `WorkerApiController.complete` | `SELECT 1` check `lease_owner` + `claim_token` | Không khớp assisted run | **OK** | Trả `{ applied: false }`. |
| 57 | `apps/api/src/runs/worker-api.controller.ts:405` | `WorkerApiController.requireRunInOrg` | `SELECT 1 FROM agent_runs WHERE id = $1 AND org_id = $2` | Các handler gọi tiếp `requireHeldRun` / `assertHeldSdkRun` | **OK** | Chặn bởi kiểm tra lease ở bước sau. |
| 58 | `apps/api/src/runs/worker-run.service.ts:282` | `WorkerRunService.requireHeldRun` | `SELECT 1` check `lease_owner` + `claim_token` | Không khớp assisted run (`409 run_not_held`) | **OK** | An toàn. |
| 59 | `apps/api/src/runs/worker-run.service.ts:321` | `WorkerRunService.reserveOnce` | `SELECT 1 ... FOR UPDATE` check `lease_owner` + `claim_token` | Không khớp assisted run (`409 run_not_held`) | **OK** | An toàn. |
| 60 | `packages/db/src/schema.ts:527` | `agentRuns` schema & constraints | Định nghĩa bảng `agent_runs` | Cho phép `worker_id NULL` khi `execution_mode = 'assisted'` | **OK** | Check constraint `agent_runs_execution_mode_check` đảm bảo tính toàn vẹn dữ liệu. |
| 61 | `packages/db/src/worker-instance-retention.ts:65` | `purgeExpiredWorkerInstances` | `EXISTS (SELECT 1 FROM agent_runs r WHERE r.lease_owner = wi.id)` | Assisted run có `lease_owner IS NULL` | **OK** | Không ảnh hưởng việc dọn dẹp `worker_instances`. |
| 62 | `deploy/release-prepare.sh:322` | Kiểm tra A9 trước deploy | `SELECT count(*) FROM agent_runs r JOIN workers w ...` | Assisted run bị bỏ qua khi kiểm tra `remote_coding` đang chạy | **OK** | Có chủ đích: assisted run của con người kéo dài nhiều ngày không nên chặn deploy API. |

---

## Tái hiện (Reproduction) cho từng BUG

### BUG-1: `run-metrics.sql.ts:119` — Assisted run đang `RUNNING` kích hoạt cảnh báo `running_unconfirmed_above`

1. Tạo một task trong org và tạo một assisted run (`POST /projects/:slug/tasks/:number/assisted-runs` với `tool: "claude_code"`). Run mới có `status = 'RUNNING'`, `execution_mode = 'assisted'`, `lease_owner = NULL`, `lease_expires_at = NULL`.
2. Gọi `GET /runs/metrics?window=24h&runningUnconfirmedAbove=0` (hoặc gọi `queryRunMetrics` với `thresholds: { runningUnconfirmedAbove: 0 }`).
3. **Kết quả hiện tại:** `stuck.running_unconfirmed === 1` và alert `running_unconfirmed_above` có `state === "firing"`, dù không có worker run nào bị mất heartbeat.
4. **Kỳ vọng:** `stuck.running_unconfirmed === 0` và `state === "ok"` (truy vấn `running_unconfirmed_count` cần lọc `execution_mode = 'worker'`).

### BUG-2: `agent-monitor.service.ts:77` — Assisted run làm agent được gán hiển thị `status: "unknown"` và `running_unconfirmed: 1`

1. Tạo một agent (ví dụ `agent-a`, `enabled = true`), tạo một task gắn `agent_id = agent-a.id`, và đảm bảo có ít nhất 1 `worker_instance` đang live heartbeat.
2. Tạo một assisted run trên task đó (`status = 'RUNNING'`, `worker_id = NULL`, `lease_expires_at = NULL`).
3. Gọi `GET /agent-monitor` (hoặc `AgentMonitorService.getMonitor(orgId)`).
4. **Kết quả hiện tại:** Trong mảng `agents`, `agent-a` có `status: "unknown"` và `running_unconfirmed: 1` (vì `agent-monitor.service.ts:77` không lọc `ar.execution_mode = 'worker'`).
5. **Kỳ vọng:** `agent-a` không bị tính `running_unconfirmed: 1` từ assisted run (trạng thái không bị rơi vào `"unknown"`).

### BUG-3: `run-agent.service.ts:229` — `loadRunInOrg` dùng `INNER JOIN workers` làm `/runs/:id/events` và `/runs/:id/tool-approvals` trả 404

1. Tạo một assisted run (`id = <runId>`, `worker_id = NULL`).
2. Gọi `GET /runs/<runId>/events` hoặc `GET /runs/<runId>/tool-approvals` với session hợp lệ trong cùng org.
3. **Kết quả hiện tại:** HTTP `404` (`{ message: "run_not_found" }`) vì `loadRunInOrg` thực hiện `JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id`.
4. **Kỳ vọng:** Không bị drop bởi `INNER JOIN workers` (dùng `LEFT JOIN workers` và trả `items: []`, không trả 404 `run_not_found` cho một run tồn tại trong org).
