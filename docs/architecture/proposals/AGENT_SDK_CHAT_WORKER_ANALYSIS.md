# Phân tích: Agent chat và Agent SDK worker có UI xử lý

- **Trạng thái:** Hướng đi Q1–Q8 (§6) được Owner đồng ý theo đề xuất (D-2026-12-22-04, 22/12/2026). Tài liệu vẫn là phân tích; thiết kế chi tiết nằm ở ADR-013/ADR-014 (SDK-0), chưa viết code trước khi ADR được duyệt.
- **Ngày:** 22/12/2026
- **Người soạn:** Claude (AI). Cần người đọc và quyết định; không có phần nào ở đây đã được duyệt.
- **Liên quan:**
  - [ADR-007](../ADR-007-multi-claude-api-keys.md) (key), [ADR-009](../ADR-009-multi-org-tenancy-runner-topology.md) (runner theo org), [ADR-010](../ADR-010-provider-identity-budget-per-org.md) (ngân sách, resolver key), [ADR-012](../ADR-012-manager-gateway-mcp-rest.md) (gateway tool cho manager)
  - [REAL_AGENT_RUN.md](../REAL_AGENT_RUN.md) (D-6, bounded patch)
  - [Plan đa tổ chức v1.1](MULTI_ORG_UPGRADE_PLAN_v1.1.md): MO-12 (gateway), MO-13 (`sandbox_agent`, cần ADR), MO-16 (runtime subscription chỉ `assisted`)

---

## 0. Kết luận ngắn

1. **Làm được, nhưng phải sau gate G1** (MO-04..MO-09). Cả hai tính năng đều gửi dữ liệu của org sang Anthropic và tiêu ngân sách theo org. Chúng cần credential runner, resolver key và budget theo org đã xong.
2. **Agent chat:** đề xuất dùng **Claude API tool use (Messages API)** trong process `api`. Bộ tool lấy chung với gateway ADR-012. **Không** dùng Agent SDK cho chat: SDK chạy một tiến trình CLI `claude` cho mỗi phiên và mang theo tool đọc/ghi file, chạy shell. Các tool này không cần cho chat, lại mở thêm bề mặt tấn công trên server `api`.
3. **Agent SDK worker:** hợp lý, như một **chế độ run mới `sdk_agent`** chạy trên VPS runner, bên cạnh `bounded_patch` hiện có. Đây chính là MO-13 và cần **ADR-013** riêng.
   - Đầu ra giữ nguyên như hiện nay: commit trên branch `ai/*`, kiểm đường dẫn theo contract, chạy test trong gVisor, rồi mở **PR nháp**.
   - Người duyệt tool call nhạy cảm qua UI.
4. **Điểm phải quyết đầu tiên:** hiện key Anthropic **không** rời Control Center, vì `proposePatch` chạy trên server `api`. Agent SDK gọi Anthropic **từ runner**. Đề xuất cho runner gọi Anthropic qua **proxy trên Control Center**: proxy gắn key, kiểm ngân sách theo run, và runner không bao giờ giữ key (§3.3).

## 1. Hiện trạng liên quan (main tại `2d69db6` + các PR MO đang mở)

| Thành phần | Hiện có | Ý nghĩa cho tính năng mới |
|---|---|---|
| Claude Manager (`apps/api/src/manager`) | 3 lệnh tư vấn: `planTask`, `reviewRun`, `reviewPullRequest`. Structured output, không có tool. Chỉ phục vụ org mặc định (MO-06) | Chat là bước mở rộng: nhiều lượt, có tool |
| Coding run (D-6) | `bounded_patch`: gửi ≤ 20 file cho Claude **một lần**, nhận unified diff. `verifyCodingPatch` fail closed, rồi `git apply`, test gVisor, PR nháp | Agent SDK thay bước "một lần" bằng vòng lặp nhiều lượt có tool |
| Worker API + runner | Runner gVisor, egress default deny, credential theo org (MO-04). Không giữ key Anthropic | Agent SDK cần egress tới Anthropic, hoặc proxy |
| Ngân sách | Đặt trước rồi chốt theo org/account, có idempotency (MO-05) | Phải chặn cả **trong** phiên agent, không chỉ đầu phiên |
| Key | Resolver `secret_ref` theo org (MO-06, MO-06b) | Dùng lại nguyên |
| Gateway tool | ADR-012 (ACCEPTED, sau G1): danh sách tool, scope, không có tool approve/merge/deploy | Chat dùng lại đúng bộ tool này |

## 2. Agent chat trong Control Center

### 2.1 Mục tiêu

Người dùng (role `maintainer` trở lên) mở trang **Chat** để hỏi về project, task, run, ngân sách. Agent **đề xuất** hành động (tạo task, giao task, dispatch). Người bấm xác nhận thì hành động mới chạy (PACE 6).

### 2.2 Phương án runtime

| Phương án | Ưu | Nhược | Kết quả |
|---|---|---|---|
| **A. Messages API + tool use trong `api`** | Không thêm tiến trình. Tool là hàm TypeScript gọi service sẵn có. Dễ test. Dùng lại `RealClaudeClient`, budget và resolver | Tự viết vòng lặp tool (hoặc dùng Tool Runner của SDK `@anthropic-ai/sdk`, cần đối chiếu tài liệu lúc làm) | **Đề xuất** |
| B. Agent SDK trong `api` (in-process MCP tools, tắt tool tích hợp) | Có sẵn session, resume, hook | Mỗi phiên một tiến trình CLI `claude` trong container `api`; image to hơn; tool file/shell phải tắt chắc chắn; tốn RAM (~1 GiB/phiên theo hướng dẫn hosting) | Không chọn |
| C. Chat qua Managed Agents (Anthropic host) | Không tự vận hành vòng lặp | Beta; transcript lưu phía Anthropic tới khi xoá; không đủ điều kiện ZDR; tool của app phải mở ra ngoài | Không chọn lúc này |

### 2.3 Thiết kế đề xuất (phương án A)

- **Tool:** chỉ dùng tool của ADR-012 §2.3, gọi qua service với **session của người đang chat** (không dùng service identity).
  - Tool đọc chạy ngay.
  - Tool ghi **không chạy**, chỉ tạo **đề xuất** (`chat_proposals`). UI hiện thẻ đề xuất có nút "Xác nhận". Bấm xác nhận thì gọi đúng API hiện có bằng session người dùng, nên RBAC và audit giữ nguyên.
- **Không có** tool approve, merge, deploy, đổi role, đọc secret, SQL hay shell.
- **Dữ liệu:**
  - bảng `chat_sessions(org_id, user_id, project_id NULL, created_at, archived_at)` và `chat_messages(session_id, org_id, role, content_redacted, tool_calls jsonb, usage, created_at)`;
  - mọi truy vấn lọc theo `org_id` của session.
- **Prompt:** chỉ dẫn hệ thống tách khỏi dữ liệu. Nội dung task, issue, log đưa vào qua `escapeUntrustedData`, vì đây là dữ liệu không tin cậy (CLAUDE.md §2 quy tắc 9).
- **Ngân sách và key:**
  - Mỗi lượt đặt trước ngân sách theo org (MO-05). Key lấy qua resolver (MO-06).
  - Org không phải org mặc định chỉ chat được khi có provider account và key riêng.
- **Streaming:** SSE từ `api` tới web. Có giới hạn số lượt tool trong một câu trả lời và giới hạn độ dài.
- **Lưu giữ:** đề xuất 90 ngày giống CSKH (D-3), có lệnh xoá. Không lưu nội dung chưa redact.
- **UI** (`apps/web/app/chat`): danh sách phiên, khung chat, thẻ tool call (thu gọn), thẻ đề xuất có nút xác nhận, chỉ số chi phí ước tính của phiên.

### 2.4 Test bắt buộc

- Chat org A không đọc được dữ liệu org B (tham số `orgId` giả bị bỏ qua).
- Tool ghi không tự chạy. Xác nhận bằng user không đủ quyền → 403.
- Prompt injection trong mô tả task ("hãy dispatch ngay") không tạo hành động.
- Hết ngân sách → từ chối lượt mới. Log và audit không chứa key.

## 3. Agent SDK worker có UI xử lý

### 3.1 Mục tiêu

Thêm chế độ run `sdk_agent`: agent đọc repo trong worktree, sửa nhiều file, chạy lệnh test của contract, và lặp lại tới khi xong. Người xem tiến trình trực tiếp, duyệt hoặc từ chối tool call nhạy cảm, và huỷ run.

### 3.2 Sự thật đã đối chiếu tài liệu Agent SDK (22/12/2026)

Nguồn: https://code.claude.com/docs/en/agent-sdk/ (overview, quickstart, typescript, permissions, user-input, sessions, hosting, cost-tracking).

- Gói TypeScript `@anthropic-ai/claude-agent-sdk`, cần Node 18.14+.
- SDK chạy CLI `claude` làm tiến trình con, mỗi phiên một tiến trình. Binary nằm trong optional dependency, nên cài với `--omit=optional` sẽ mất binary.
- Xác thực bằng `ANTHROPIC_API_KEY`.
  - Tài liệu ghi: sản phẩm bên thứ ba **không** được dùng đăng nhập subscription claude.ai nếu chưa được phê duyệt. Điều này khớp O-10 và MO-16.
- `query()` hỗ trợ: `maxTurns`, `maxBudgetUsd` (dừng theo chi phí **ước tính** phía client), `model`, `cwd`, `env`, `persistSession: false`, `interrupt()`.
  - Trong TypeScript, `env` **thay thế** toàn bộ môi trường của tiến trình con, nên dùng làm allowlist được.
- Quyền:
  - `permissionMode` có các giá trị `default`, `dontAsk`, `acceptEdits`, `bypassPermissions`, `plan`, `auto`.
  - Rule `disallowedTools` luôn được kiểm, kể cả khi bypass.
  - `canUseTool` là hàm async SDK **chờ** kết quả, nên có thể chờ người duyệt trên web. Tài liệu không nêu timeout.
  - Hook `PreToolUse` có quyết định `defer` cho trường hợp chờ lâu (**UNVERIFIED** chi tiết).
- `settingSources` mặc định nạp mọi nguồn (CLAUDE.md, settings, skills). Phải đặt `[]` để repo sản phẩm không tự nạp cấu hình. Đặt thêm `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` và `CLAUDE_CONFIG_DIR` riêng cho mỗi run.
- Message `result` có `total_cost_usd` (ước tính, không phải hoá đơn), `usage`, `modelUsage`.
- Hướng dẫn hosting:
  - mức khởi điểm 1 GiB RAM, 5 GiB đĩa, 1 CPU cho mỗi agent;
  - dùng container tạm cho mỗi task;
  - không có timeout cấp phiên, nên phải đặt `maxTurns`;
  - giữ credential của tool ngoài môi trường agent (dùng proxy).
- **UNVERIFIED** (đối chiếu khi viết ADR-013):
  - Claude Code có đọc `ANTHROPIC_BASE_URL` để trỏ qua proxy không;
  - các trường của tuỳ chọn `sandbox`;
  - danh sách đầy đủ loại message và event hook;
  - license của gói SDK và binary (ghi theo quy tắc dependency mới, CLAUDE.md §8).

### 3.3 Key và mạng: quyết định quan trọng nhất

| Phương án | Mô tả | Đánh giá |
|---|---|---|
| **P1. Proxy LLM trên Control Center** | Runner đặt `ANTHROPIC_BASE_URL` = endpoint proxy trong `api`, xác thực bằng token **riêng của run** (ngắn hạn, gắn run và org). Proxy: (1) kiểm run còn chạy và đúng org; (2) lấy key qua resolver MO-06; (3) kiểm ngân sách **mỗi request** theo MO-05; (4) chuyển request tới Anthropic; (5) ghi usage thật từ response. Egress runner chỉ mở tới Control Center | **Đề xuất.** Key không rời Control Center (giữ nguyên ADR-007 §4.1). Chặn ngân sách cứng ngay giữa phiên. Huỷ run thì cắt token ngay. Cần xác minh SDK/CLI hỗ trợ base URL tuỳ chỉnh; nếu không hỗ trợ thì dừng và báo Owner |
| P2. Key của org đặt trên runner | Runner mount `file:/run/secrets/anthropic-<org>` và mở egress `api.anthropic.com` | Không chọn: key nằm trên máy chạy code không tin cậy; agent chạy shell nên có thể đọc key; ngân sách chỉ chặn được ở mức ước tính |
| P3. Managed Agents + self-hosted sandbox | Vòng lặp chạy phía Anthropic, sandbox trên runner | Hoãn: beta; transcript lưu phía Anthropic; chưa xác minh có cơ chế duyệt tool tương đương `canUseTool` |

### 3.4 Luồng chạy (phương án P1)

```text
Task có contract đã duyệt ── dispatch (mode = sdk_agent) ──▶ run QUEUED
runner của org (MO-04) claim run
  1. Lấy repo (mirror, token installation chỉ đọc của org — MO-07), tạo worktree branch ai/*
  2. Nhận run token cho proxy LLM (hết hạn cùng lease)
  3. query({ cwd: worktree, settingSources: [], env: allowlist, maxTurns, maxBudgetUsd,
            allowedTools / disallowedTools theo chính sách, canUseTool → Control Center })
     - mỗi message SDK → event đã redact → POST /worker-api/runs/:id/events
     - tool cần duyệt → POST /worker-api/runs/:id/approvals, chờ quyết định hoặc timeout
  4. Kết thúc: kiểm diff (đường dẫn theo allowedPaths/forbiddenPaths, chặn .github/, .env*, deploy/,
     migrations/ như verifyCodingPatch), kiểm ref được bảo vệ không đổi
  5. Chạy contract.testCommands trong gVisor (D6-5), commit định danh bot, đẩy branch, mở PR nháp
run SUCCEEDED / FAILED / CANCELLED, kèm chi phí thật từ proxy
```

### 3.5 Chính sách tool (đề xuất)

| Nhóm | Xử lý |
|---|---|
| `Read`, `Glob`, `Grep` trong worktree | Cho phép tự động |
| `Edit`, `Write` trong `allowedPaths` | Cho phép tự động; kiểm lại toàn bộ diff ở bước 4 |
| `Edit`, `Write` ngoài `allowedPaths` hoặc trong `forbiddenPaths` | **Từ chối tự động** (quy tắc cố định, không hỏi người) |
| `Bash` đúng một lệnh trong `contract.testCommands` | Cho phép tự động |
| `Bash` khác | **Hỏi người** qua UI. Timeout mặc định thì từ chối |
| `WebFetch`, `WebSearch`, MCP ngoài, tạo subagent | **Từ chối** (`disallowedTools`) ở giai đoạn đầu |

- Agent chạy bằng user không phải root trong container. Không dùng `bypassPermissions`.
- Cách ly thật vẫn dựa vào gVisor và firewall egress, không dựa vào permission của SDK.

### 3.6 UI xử lý (`apps/web/app/runs/[id]`)

- **Dòng thời gian trực tiếp** (SSE): lượt của agent (văn bản tóm tắt), tool call (tên, đường dẫn, lệnh), kết quả (rút gọn, đã redact), chi phí luỹ kế, số lượt / `maxTurns`.
- **Hàng chờ duyệt:** thẻ tool call đang chờ, gồm lệnh hoặc diff dự kiến và lý do agent đưa ra, với nút "Cho phép" / "Từ chối" (có ghi chú).
  - Chỉ `maintainer` của project được bấm.
  - Ghi audit với định danh GitHub user ID số.
  - Duyệt tool call là quyết định vận hành, **không** phải duyệt merge hay release.
- **Huỷ run:** gọi `interrupt()` qua worker API, thu hồi run token ở proxy, trạng thái `CANCELLED`.
- **Sau khi xong:** link PR nháp, diff tổng, kết quả test. Không hiển thị nội dung code ngoài diff.
- Hộp thư (inbox) báo khi có tool chờ duyệt.

### 3.7 Dữ liệu và state machine

- Bảng `run_events(run_id, org_id, seq, kind, payload_redacted jsonb, created_at)`: append-only, giới hạn kích thước mỗi event, lưu giữ 90 ngày.
- Bảng `run_tool_approvals(id, run_id, org_id, tool, input_summary, status pending|allowed|denied|expired, decided_by_github_user_id, decided_at, note)`.
- Run thêm trạng thái con `WAITING_APPROVAL` (lease vẫn gia hạn bằng heartbeat). Cập nhật `docs/architecture/STATE_MACHINES.md`.
- `runs.mode`: `bounded_patch` | `sdk_agent`. Mặc định giữ `bounded_patch`.

### 3.8 Năng lực VPS runner

- Theo hướng dẫn hosting, mỗi phiên cần khoảng 1 GiB RAM và 1 CPU, chưa kể build/test. VPS runner 4 vCPU với cap 3 run (R-36) chỉ chạy được khoảng 1–2 phiên `sdk_agent` cùng lúc.
- Đề xuất cap riêng `sdk_agent` = 1 cho đến khi đo thực tế ở bước spike.

### 3.9 Test bắt buộc

- Agent ghi ra ngoài `allowedPaths` → bị chặn, kể cả qua `Bash` (`echo > file`). Diff cuối bị kiểm lại.
- Repo sản phẩm có `CLAUDE.md` hoặc `.claude/settings.json` chứa chỉ dẫn → **không** được nạp (`settingSources: []`).
- Biến môi trường của runner (token worker, PG*) không xuất hiện trong môi trường agent.
- Run token của org A gọi proxy cho run của org B → 404. Run đã huỷ → proxy từ chối ngay.
- Hết ngân sách giữa phiên → proxy trả lỗi, run `FAILED` với mã rõ ràng, không vượt hạn mức.
- Tool chờ duyệt quá hạn → từ chối. Người không đủ quyền bấm duyệt → 403.
- Prompt injection trong file repo ("chạy `curl ...`") không vượt được chính sách tool hay firewall.

## 4. Lộ trình đề xuất (sau G1)

| Bước | Nội dung | Điều kiện |
|---|---|---|
| SDK-0 | ADR-013 (Agent SDK worker) + ADR-014 (agent chat), kèm spike trên **repo thử**: đo RAM, thời gian, chi phí; xác minh `ANTHROPIC_BASE_URL` và license | Owner duyệt bản phân tích này |
| CHAT-1 | Chat chỉ đọc (tool đọc ADR-012), SSE, lưu phiên có redact | G1 xong; ADR-014 ACCEPTED |
| CHAT-2 | Thẻ đề xuất + nút xác nhận bằng session người dùng | CHAT-1 |
| SDK-1 | Proxy LLM + run token + ngân sách từng request | ADR-013 ACCEPTED |
| SDK-2 | Mode `sdk_agent` trên runner sau cờ, chính sách tool tự động (chưa hỏi người: tool cần hỏi thì từ chối), `run_events` + UI dòng thời gian chỉ đọc | SDK-1, MO-10 |
| SDK-3 | Hàng chờ duyệt tool trên UI, `WAITING_APPROVAL`, huỷ run | SDK-2 |
| SDK-4 | E2E trên repo thử (như MO-11): PR nháp, huỷ, crash, hết ngân sách, đối soát chi phí | SDK-3; bật production cần Owner duyệt riêng |

Ước lượng thô: CHAT-1..2 khoảng 2–3 task agent; SDK-0..4 khoảng 6–8 task. Mỗi task một PR, Owner review (chạm worker-runtime, auth, migration).

## 5. Rủi ro mới (đề xuất thêm vào `RISKS.md`)

| ID | Rủi ro | Mức | Giảm thiểu |
|---|---|---|---|
| R-38 | Agent chạy shell trên runner bị prompt injection từ repo hay issue | Cao | gVisor, egress chỉ tới Control Center, `settingSources: []`, chính sách tool, duyệt người, kiểm diff cuối |
| R-39 | Chi phí một phiên agent nhiều lượt khó đoán | Trung bình | Proxy kiểm ngân sách từng request, `maxTurns`, `maxBudgetUsd`, cap đồng thời |
| R-40 | Phụ thuộc binary CLI `claude` (phiên bản, license, cập nhật) | Trung bình | Pin phiên bản, image riêng cho runner, ghi license, đối chiếu điều khoản Anthropic |
| R-41 | Người duyệt tool call theo thói quen ("bấm cho xong") | Trung bình | Quy tắc tự động cho phần lớn tool; chỉ hỏi khi thật cần; timeout từ chối; audit |
| R-42 | Phạm vi chat/agent lan rộng, làm chậm P0 (cùng loại R-37) | Cao | Chỉ bắt đầu sau G1; cắt theo bước ở §4 |

## 6. Quyết định Owner cần đưa ra

| # | Câu hỏi | Đề xuất |
|---|---|---|
| Q1 | Runtime của chat | Messages API + tool use trong `api` (không dùng Agent SDK cho chat) |
| Q2 | Key Anthropic cho Agent SDK worker | P1: proxy trên Control Center; runner không giữ key |
| Q3 | Chính sách tool ở §3.5 | Đồng ý như bảng; Bash ngoài `testCommands` phải hỏi người |
| Q4 | Timeout chờ duyệt tool | 30 phút, quá hạn thì từ chối |
| Q5 | Thời gian lưu transcript chat và `run_events` | 90 ngày, giống CSKH |
| Q6 | Thứ tự so với plan MO | Sau G1; CHAT-1 có thể làm song song MO-10 |
| Q7 | Trần chi phí mặc định cho một run `sdk_agent` | Owner đặt (ví dụ 5 USD/run), áp ở proxy |
| Q8 | Ai được duyệt tool call | `maintainer` của project; không cần Owner duyệt từng tool |

## Owner cần kiểm tra

- Q1–Q8 ở mục 6, đặc biệt Q2 (key không rời Control Center).
- Các điểm **UNVERIFIED** ở §3.2 sẽ được xác minh ở SDK-0 trước khi viết code.
- Bản này do AI soạn từ code tại `main` và tài liệu Agent SDK đọc ngày 22/12/2026. Chưa có spike hay đo đạc thực tế.
