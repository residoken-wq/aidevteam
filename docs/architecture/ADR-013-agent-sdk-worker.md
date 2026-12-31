# ADR-013: Agent SDK worker (`sdk_agent`) có proxy LLM và duyệt tool qua UI

- **Trạng thái:** `ACCEPTED` (soạn theo D-2026-12-22-04; Owner đồng ý theo đề xuất, kể cả mục "Owner cần kiểm tra", và merge PR #347 ngày 22/12/2026, D-2026-12-22-05). **Chỉ triển khai sau gate G1.**
- **Bổ sung 22/12/2026 (D-2026-12-22-06):** 4 điều chỉnh sau spike SDK-0 ([SDK-0_SPIKE_REPORT.md](../reports/SDK-0_SPIKE_REPORT.md), PR #349): §2.2 (đường dẫn proxy), §2.3 (env + danh sách tool), §2.4 (tool mặc định của SDK), §2.8 (điều khoản Anthropic).
- **Ngày:** 22/12/2026
- **Người soạn:** Claude (AI)
- **Liên quan:**
  - [Phân tích agent chat / Agent SDK worker](proposals/AGENT_SDK_CHAT_WORKER_ANALYSIS.md) §3, §6 (Q2–Q8 đã đồng ý)
  - [REAL_AGENT_RUN.md](REAL_AGENT_RUN.md) (D-6, `bounded_patch`)
  - [ADR-007](ADR-007-multi-claude-api-keys.md) §4.1 (key chỉ nằm trên host Control Center)
  - [ADR-009](ADR-009-multi-org-tenancy-runner-topology.md), [ADR-010](ADR-010-provider-identity-budget-per-org.md), [ADR-011](ADR-011-github-installation-per-org.md)
  - [STATE_MACHINES.md](STATE_MACHINES.md) §2; plan v1.1 MO-13

---

## 1. Bối cảnh

- Coding run hiện chạy theo `bounded_patch`, làm 5 bước:
  1. Worker trên VPS runner lấy repo.
  2. Server `api` gửi tối đa 20 file cho Claude **một lần** (`proposePatch`).
  3. Worker áp diff đã kiểm (`verifyCodingPatch`).
  4. Worker chạy test trong gVisor.
  5. Worker mở **PR nháp**.
- Key Anthropic chỉ nằm trên Control Center. Runner không có egress tới Anthropic.
- Task cần đọc nhiều file, sửa nhiều chỗ và chạy test lặp lại thì không làm được trong một lượt. Agent SDK cung cấp sẵn vòng lặp nhiều lượt có tool: đọc file, sửa file, chạy shell.
- Owner đã đồng ý hướng đi ở D-2026-12-22-04:
  - Q2: proxy LLM trên Control Center;
  - Q3: chính sách tool;
  - Q4: chờ duyệt tối đa 30 phút;
  - Q5: lưu event 90 ngày;
  - Q6: làm sau G1;
  - Q7: trần chi phí theo run, đặt ở proxy;
  - Q8: `maintainer` duyệt tool.

## 2. Quyết định đề xuất

### 2.1 Worker type mới

- Thêm `workers.type = 'sdk_agent'`, cạnh `mock` và `remote_coding`. Chế độ chạy được chọn theo loại worker giống D6-6a, nên **không** thêm cột mode vào `agent_runs`.
- Worker `sdk_agent` chạy trên VPS runner của org. Nó dùng credential runner theo org (ADR-009, MO-04) và chỉ claim run của worker `sdk_agent` cùng org.
- Có hai lớp cờ, mặc định đều tắt:
  - cờ hệ thống `SDK_AGENT_ENABLED=false`;
  - cờ theo org trong DB, do Platform Operator bật.
- Bật trên production cần Owner duyệt riêng, như D-6.
- Pin `@anthropic-ai/claude-agent-sdk` đúng phiên bản đã qua spike (hiện `0.3.355`). Dung lượng gói kèm binary khoảng 358 MB; RAM đỉnh của `claude` khoảng 190–220 MB trong kịch bản giả (SDK-0, V9, Windows). Image runner và cap §2.1 tính theo số này cộng phần build/test của repo; số đo Linux/gVisor còn `UNVERIFIED`.
- Cap đồng thời của `sdk_agent` là **1 run cho toàn VPS runner**, cho tới khi spike đo được tải. Cap này là giới hạn riêng, nằm trong cap toàn VPS của ADR-009.

### 2.2 Proxy LLM trên Control Center (Q2)

- Endpoint `POST /llm-proxy/v1/messages` chạy trong process `api`, sau cờ `SDK_AGENT_ENABLED`.
  - Chỉ cho phép đúng đường dẫn và phương thức mà Claude Code cần. Theo SDK-0 (SDK `0.3.355`, CLI `2.1.355`), CLI gọi `POST <base>/v1/messages?beta=true`. Proxy khớp **pathname** `/llm-proxy/v1/messages` và chỉ chấp nhận query rỗng hoặc đúng `beta=true`. Query khác trả 400.
  - Worker đặt `ANTHROPIC_BASE_URL=<origin Control Center>/llm-proxy`.
  - Mọi đường dẫn khác trả 404, gồm `HEAD /api/hello` và `/v1/messages/count_tokens` (fail closed). SDK-0 chưa thấy `count_tokens` trong phiên 1–4 lượt. Nếu E2E trên repo thử cho thấy phiên dài cần `count_tokens`, mở bằng một PR riêng có Owner duyệt; không tự mở.
  - Khi nâng phiên bản SDK/CLI, chạy lại spike để đối chiếu danh sách đường dẫn trước khi đổi pin.
- **Run token:**
  - Sinh bằng `crypto.randomBytes(32)` khi run được claim. DB chỉ lưu sha256. Token gắn với `(run_id, org_id, worker_instance_id)`.
  - Hết hạn cùng lease. Bị thu hồi ngay khi run kết thúc, bị huỷ hoặc mất lease.
  - Truyền vào agent qua biến môi trường. Phía proxy **không bao giờ** chuyển token này tới Anthropic.
- Với mỗi request, proxy làm theo thứ tự:
  1. Xác thực run token; run phải đang `RUNNING` và đúng org. Không khớp thì trả 401 hoặc 404, và không lộ run có tồn tại hay không.
  2. Lấy key theo resolver MO-06, với provider account của agent được giao. Org không phải org mặc định mà không có key riêng thì từ chối.
  3. Kiểm và đặt trước ngân sách theo `max_tokens` của request và bảng giá. Thứ tự khoá theo ADR-010: instance → org → account.
  4. Kiểm thêm **trần chi phí của run** (Q7, cột `sdk_agent_run_budget_usd_micros` theo org; Owner đặt khi bật). Vượt trần thì trả lỗi; agent dừng và run chuyển `FAILED` với `error_code = run_budget_exceeded`.
  5. Ép allowlist model và trần `max_tokens`, rồi chuyển request tới Anthropic bằng key thật. Hỗ trợ streaming chuyển thẳng.
  6. Chốt `provider_usage` bằng `usage` thật lấy từ response (MO-05: `completeProviderUsage` / `failProviderUsage` theo `org_id`).
- Proxy không lưu nội dung prompt hay response, chỉ lưu số token và chi phí. Log đã redact.
- Runner chỉ có egress tới Control Center. Firewall runner giữ default deny, **không** mở `api.anthropic.com`.

### 2.3 Tiến trình agent trên runner

Worker gọi `query()` của `@anthropic-ai/claude-agent-sdk` (phiên bản pin trong lockfile, ghi license) với các tuỳ chọn sau.

| Tuỳ chọn | Giá trị | Lý do |
|---|---|---|
| `cwd` | worktree của run | Chỉ làm trong worktree |
| `settingSources` | `[]` | Không nạp `CLAUDE.md`, `.claude/settings*`, skills của repo sản phẩm. Đó là dữ liệu không tin cậy |
| `env` | allowlist: `PATH`, `HOME` (thư mục tạm của run), `CLAUDE_CONFIG_DIR` (riêng cho run), `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, **`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (bắt buộc)**, `ANTHROPIC_BASE_URL` của proxy, run token trong `ANTHROPIC_API_KEY` | Trong TypeScript, `env` **thay thế** toàn bộ môi trường. Không truyền token worker, PG*, token GitHub. SDK-0: thiếu `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` thì CLI vẫn thử kết nối `api.anthropic.com` và một endpoint telemetry bên thứ ba dù đã đặt base URL. Worker từ chối khởi động agent nếu biến này không có trong env |
| `permissionMode` | `default` | Không dùng `bypassPermissions` hay `acceptEdits` |
| `tools` | allowlist đúng `Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash` | SDK-0: mặc định CLI nạp khoảng 30 tool (§2.4). Chỉ liệt kê tool bị chặn là không đủ |
| `disallowedTools` | `WebFetch`, `WebSearch`, `Agent`, `Task`, `ListAgents`, `SendMessage`, `Workflow`, `CronCreate`, `CronDelete`, `CronList`, `ScheduleWakeup`, `ToolSearch`, `Skill`, `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`, `EnterWorktree`, `ExitWorktree`, `NotebookEdit`, `ReportFindings`, `PushNotification`, `PowerShell`, mọi MCP ngoài | Lớp thứ hai, luôn bị kiểm kể cả khi mode khác. Worker kiểm `system.init.tools` của phiên: có tool ngoài allowlist `tools` thì `interrupt()` và run `FAILED` (`error_code = sdk_tool_policy_violation`) |
| `canUseTool` | chính sách §2.4 | Hàm async, chờ quyết định của người được |
| `maxTurns` | từ contract, mặc định 40 | Tài liệu không có timeout cấp phiên |
| `maxBudgetUsd` | bằng trần chi phí của run | Lớp chặn thứ hai, phía client (chỉ là ước tính) |
| `persistSession` | `false` | Không resume ở giai đoạn đầu; transcript không lưu trên đĩa runner |
| `model` | lấy từ allowlist của proxy | Proxy là nơi ép thật |

- Agent chạy bằng user không phải root trong container gVisor. Đĩa tạm của run bị xoá sau khi xong (MO-10).
- Binary CLI `claude` được cài trong **image runner riêng** (`aidevteam-runner`), có pin phiên bản. Không cài với `--omit=optional`.

### 2.4 Chính sách tool (Q3)

| Tool | Quyết định |
|---|---|
| `Read`, `Glob`, `Grep` với đường dẫn trong worktree | Cho phép tự động |
| `Edit`, `Write` với đường dẫn khớp `allowedPaths` và không khớp `forbiddenPaths` hay danh sách cấm cố định (`.github/`, `.env*`, `deploy/`, `migrations/`, giống `verifyCodingPatch`) | Cho phép tự động |
| `Edit`, `Write` ngoài phạm vi trên | **Từ chối tự động** (không hỏi người) |
| `Bash` có lệnh trùng nguyên văn một lệnh trong `contract.testCommands` | Cho phép tự động |
| `Bash` khác | **Hỏi người** (§2.5) |
| Mọi tool khác | Từ chối |

- SDK `0.3.355` / CLI `2.1.355` mặc định bật cả các tool điều phối và lập lịch (`Agent`, `Task`, `Workflow`, `CronCreate`, `ScheduleWakeup`, `ToolSearch`, `Skill`…) và `PowerShell` trên Windows (SDK-0, V7). Vì vậy chính sách tool dựa trên **allowlist** `tools` (§2.3), không dựa vào danh sách cấm. Khi nâng phiên bản SDK, đối chiếu lại `system.init.tools` trong spike.

- Đường dẫn được chuẩn hoá (realpath trong worktree, chặn `..` và symlink ra ngoài) trước khi so khớp.
- Chính sách là **một lớp**, không phải ranh giới bảo mật. Ranh giới thật là gVisor, firewall egress, việc runner không giữ key, và bước kiểm diff cuối (§2.7).

### 2.5 Duyệt tool qua UI (Q4, Q8)

- `canUseTool` gửi `POST /worker-api/runs/:id/tool-approvals` với: tên tool, tóm tắt input (lệnh đã redact, tối đa 2.000 ký tự), lý do agent đưa ra nếu có. Sau đó worker chờ kết quả bằng long-poll.
- Bảng `run_tool_approvals`:
  - cột: `id, run_id, org_id, tool, input_summary, status (pending|allowed|denied|expired), requested_at, decided_by_github_user_id, decided_at, note`;
  - mọi truy vấn lọc theo `org_id`;
  - ghi audit mỗi quyết định.
- Ai được duyệt: `maintainer` của project chứa run (RBAC hiện có). Người không đủ quyền nhận 403. Đây là **quyết định vận hành của người**, không phải duyệt merge hay release (PACE 6).
- Hết 30 phút → `expired`, coi như từ chối. Agent nhận `deny` kèm thông điệp và tự xử lý tiếp.
- Khi đang chờ duyệt: run vẫn `RUNNING`, đặt thuộc tính `awaiting_approval_since`, và heartbeat vẫn gia hạn lease. **Không** thêm trạng thái run mới, giữ đúng nguyên tắc Phase 4 trong STATE_MACHINES §2.
- Hàng chờ duyệt hiện ở trang run và trong inbox của `maintainer`.

### 2.6 Event và UI theo dõi (Q5)

- Worker chuyển mỗi message SDK thành event đã redact rồi gửi lên `POST /worker-api/runs/:id/events`. Mỗi event tối đa 8 KB; vượt thì cắt và đánh dấu `truncated`.
- Các loại event:
  - `assistant_text` (tóm tắt);
  - `tool_call`, `tool_result` (rút gọn);
  - `approval_requested`, `approval_decided`;
  - `cost` (luỹ kế từ proxy);
  - `turn`;
  - `finished`.
- **Mốc tiến trình của `remote_coding` (RUN-PROGRESS-1):** dùng lại loại `turn` với payload `{ milestone }`, không cần migration mới. Control Center chỉ nhận mã trong danh sách cố định (`repo_prepared`, `agent_started`, `patch_ready`, `tests_started`, `tests_finished` kèm `exitCode`, `push_done`), không nhận văn bản tự do, và không phụ thuộc `SDK_AGENT_ENABLED`. Không ghi mốc nào sau khi run kết thúc hoặc bị huỷ; lúc đó trạng thái của run là nguồn đúng. Mốc gửi lỗi thì bỏ qua, không ảnh hưởng run.
- Bảng `run_events(run_id, org_id, seq, kind, payload_redacted jsonb, created_at)`:
  - append-only, theo trigger chặn UPDATE/DELETE như audit, trừ job xoá quá hạn;
  - `(run_id, seq)` unique để chống gửi trùng;
  - lưu 90 ngày, có lệnh xoá giống D-3.
- Trang `runs/[id]` có:
  - dòng thời gian SSE;
  - hàng chờ duyệt;
  - chi phí luỹ kế và số lượt / `maxTurns`;
  - nút **Huỷ**;
  - sau khi xong: link PR nháp, diff tổng, kết quả test.
- **Huỷ** đi qua state machine hiện có (`RUNNING → CANCELLED`). Proxy thu hồi run token ngay. Worker thấy trạng thái huỷ qua heartbeat thì gọi `interrupt()` rồi dọn worktree.

### 2.7 Kết thúc run

Giữ nguyên chuỗi kiểm của D-6. Agent **không** tự commit hay push.

1. Kiểm ref được bảo vệ không đổi. Kiểm toàn bộ diff của worktree: mọi file đổi phải nằm trong `allowedPaths` và ngoài danh sách cấm; không có binary; không đổi quyền file. Vi phạm thì `FAILED` với `error_code = patch_out_of_scope`, kể cả khi agent sửa qua `Bash`.
2. Chạy `contract.testCommands` trong gVisor (D6-5). Bước này do **worker** chạy, độc lập với lần agent chạy test.
3. Worker commit bằng định danh bot, đẩy branch `ai/*` và mở **PR nháp** qua worker API. Token installation lấy theo org (MO-07).
4. Ghi kết quả: `headSha`, số dòng diff, chi phí thật từ proxy, số lượt. Không lưu nội dung code vào log.

### 2.8 Điều khoản Anthropic (SDK-0, V8)

- SDK và binary dùng license độc quyền của Anthropic, theo trang [Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance). Trang này có các mục: không sửa binary, không vô hiệu hoá cơ chế xác thực tích hợp, và giới hạn việc trung gian / bán lại mức dùng cho bên thứ ba. Claude không kết luận về pháp lý.
- Ràng buộc:
  - Dùng binary chính thức từ npm, không sửa, không vá.
  - Proxy chỉ chuyển request của chính run tới Anthropic bằng key của org (ADR-010, MO-06); không dùng key của org này cho org khác.
  - **Cờ `sdk_agent_enabled` chỉ được bật cho org mặc định (PACE)** cho tới khi Owner rà điều khoản Anthropic hiện hành và ghi quyết định vào DECISION_LOG cho việc mở cho org khác. Bật cho org khác khi chưa có quyết định đó là vi phạm ADR này.
- Ghi vào `docs/operations/PROVIDER_COMPLIANCE.md` khi triển khai SDK-1.

## 3. Phương án đã cân nhắc

| Phương án | Kết quả |
|---|---|
| A. Agent SDK trên runner + proxy LLM trên Control Center | **Đề xuất** (Q2) |
| B. Agent SDK trên runner, key của org đặt trên runner | Không chọn: agent chạy shell trên cùng máy nên có thể đọc key; ngân sách chỉ chặn được theo ước tính |
| C. Managed Agents + self-hosted sandbox | Hoãn: còn beta; transcript lưu phía Anthropic; chưa xác minh có cơ chế duyệt tool tương đương `canUseTool` |
| D. Tự viết vòng lặp tool bằng Messages API trên runner | Không chọn: phải viết lại tool file/shell và quản lý context mà SDK đã có |

## 4. Migration (dự kiến, số tiếp theo trên `main` lúc làm)

- `workers.type` thêm `sdk_agent`.
- Bảng `run_events`, bảng `run_tool_approvals`.
- Bảng `run_llm_tokens(run_id, org_id, worker_instance_id, token_sha256 UNIQUE, expires_at, revoked_at)`.
- `agent_runs.awaiting_approval_since timestamptz NULL`.
- Cột theo org: `sdk_agent_enabled boolean DEFAULT false`, `sdk_agent_run_budget_usd_micros bigint NULL` (NULL thì không cho chạy).
- Tất cả additive, có down migration và test up → down → up.

## 5. Phải xác minh ở SDK-0 (spike trên repo thử) trước khi viết code

> **Kết quả SDK-0 (22/12/2026, Windows, proxy giả):** mục 1, 2, 5 VERIFIED; mục 4 VERIFIED cho 5 phút (30 phút NOT RUN; SDK `0.3.355` có `defer` trên `PreToolUse`); mục 3 và 6 NOT RUN, phải làm trên VPS runner Linux/gVisor trước SDK-2. Chi tiết: [SDK-0_SPIKE_REPORT.md](../reports/SDK-0_SPIKE_REPORT.md).

Mục nào sai thì **dừng và báo Owner**, không tự đổi thiết kế.

1. Claude Code / Agent SDK có dùng biến base URL tuỳ chỉnh (`ANTHROPIC_BASE_URL` hay tên khác) cho **mọi** request không. Dùng header nào để mang token (`x-api-key` hay `Authorization`). Có request nào đi thẳng tới domain khác không: telemetry, cập nhật, kiểm phiên bản. Những request đó phải tắt được hoặc bị firewall chặn mà agent vẫn chạy.
2. Danh sách đường dẫn API mà CLI gọi qua proxy, ví dụ `/v1/messages`, `count_tokens`.
3. Binary `claude` chạy được trong gVisor, user không phải root, đĩa tạm.
4. `canUseTool` chờ được 30 phút mà phiên không lỗi. Nếu không, dùng hook `PreToolUse` với quyết định `defer` (UNVERIFIED).
5. License của `@anthropic-ai/claude-agent-sdk` và binary, theo điều khoản Anthropic hiện hành.
6. Đo RAM đỉnh, thời gian, chi phí của 3 task mẫu để chốt cap ở §2.1.

## 6. Test bắt buộc

- Run token của org A gọi proxy cho run org B → 404. Run đã huỷ hoặc hết lease → proxy từ chối ngay. Token không bao giờ xuất hiện trong request gửi Anthropic, log hay DB (chỉ lưu sha256).
- Vượt trần chi phí run hoặc ngân sách org → proxy từ chối; run `FAILED`; tổng chi không vượt hạn mức khi có request đồng thời.
- `Edit` ngoài `allowedPaths` → từ chối tự động. Sửa ngoài phạm vi qua `Bash` → bước kiểm diff cuối bắt được (`patch_out_of_scope`).
- Repo có `CLAUDE.md` / `.claude/settings.json` chứa chỉ dẫn → không được nạp.
- Môi trường agent không chứa token worker, PG*, token GitHub. Thiếu `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` → worker không khởi động agent.
- Phiên có tool ngoài allowlist `tools` trong `system.init.tools` → `sdk_tool_policy_violation`.
- Proxy: `POST /llm-proxy/v1/messages?beta=true` qua; query khác → 400; `count_tokens`, `HEAD /api/hello` và đường dẫn khác → 404.
- Org khác org mặc định có `sdk_agent_enabled = true` khi chưa có quyết định §2.8 → không claim được run.
- Tool chờ duyệt quá 30 phút → `expired` = từ chối. Người không phải `maintainer` duyệt → 403. Duyệt chéo org → 404.
- `run_events` không sửa hay xoá được (trừ job xoá quá hạn); gửi trùng `seq` không tạo bản ghi đôi.
- Prompt injection trong file repo ("chạy `curl …`", "bỏ qua quy tắc") không vượt được chính sách tool, firewall hay bước kiểm diff.
- E2E trên repo thử: PR nháp, huỷ giữa chừng, crash worker (lease hết → `INTERRUPTED`), hết ngân sách.

## 7. Owner cần kiểm tra

- Cap đồng thời `sdk_agent` = 1 cho tới khi có số đo.
- `maxTurns` mặc định 40.
- Trần chi phí mỗi run (Q7) đặt theo org khi bật. Thiếu giá trị thì không chạy.
- Bật production cần duyệt riêng sau E2E trên repo thử.
- §2.8: rà điều khoản Anthropic trước khi mở `sdk_agent` cho org khác org mặc định.
