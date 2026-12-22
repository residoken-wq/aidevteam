# SDK-0: Báo cáo Spike Agent SDK qua Proxy giả (ADR-013 §5)

- **Ngày thực hiện:** 22/12/2026
- **Trạng thái:** `HOÀN THÀNH SPIKE TRÊN WINDOWS (MÁY 1)` — phần chạy trong gVisor/Linux, chi phí thật và chất lượng model thật ghi ở mục **NOT RUN**.
- **Phiên bản đã pin:** `@anthropic-ai/claude-agent-sdk@0.3.355` (kèm `claudeCodeVersion: "2.1.355"` và optional binary `@anthropic-ai/claude-agent-sdk-win32-x64@0.3.355`).
- **Tham chiếu:** [ADR-013](../architecture/ADR-013-agent-sdk-worker.md) · [Phân tích Agent SDK](../architecture/proposals/AGENT_SDK_CHAT_WORKER_ANALYSIS.md) · [spikes/sdk-0/](../../spikes/sdk-0/package.json)

---

## 1. Bảng kết quả xác minh V1–V9

| Mục | Nội dung kiểm tra | Kết quả | Bằng chứng thực nghiệm & chi tiết quan sát | Tài liệu chính thức |
|---|---|---|---|---|
| **V1** | `ANTHROPIC_BASE_URL` cho mọi request model & header mang key | **VERIFIED** | Mọi request model (`POST /v1/messages?beta=true`) đều đi qua `ANTHROPIC_BASE_URL` trỏ proxy giả `127.0.0.1`. Khi truyền `ANTHROPIC_API_KEY`, CLI gửi header `x-api-key` (8 ký tự đầu log: `sk-ant-s...`). Khi truyền `ANTHROPIC_AUTH_TOKEN`, CLI gửi header `authorization` (`Bearer s...`). **Lưu ý:** `ANTHROPIC_BASE_URL` chỉ chuyển hướng request API model, không tự tắt telemetry/non-model traffic (xem V3). | [LLM Gateway](https://code.claude.com/docs/en/llm-gateway) · [Agent SDK Overview](https://code.claude.com/docs/en/agent-sdk/overview) |
| **V2** | Danh sách path CLI gọi tới proxy | **VERIFIED** | Khi **bật** `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`: chỉ ghi nhận `POST /v1/messages?beta=true` (trả `200`, SSE `stream: true`). Khi **chưa bật** cờ này: ghi nhận thêm `HEAD /api/hello` (proxy giả trả `404`, CLI vẫn chạy tiếp bình thường). Không ghi nhận `/v1/messages/count_tokens` trong các kịch bản 1–4 lượt (có thể chỉ phát sinh ở phiên dài/compaction). | [LLM Gateway](https://code.claude.com/docs/en/llm-gateway) |
| **V3** | Kết nối domain ngoài & biến tắt telemetry/nonessential traffic | **VERIFIED** | Đặt `HTTP_PROXY`/`HTTPS_PROXY` trỏ proxy giả (`NO_PROXY=127.0.0.1,localhost`): khi **không** đặt `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, proxy bắt được `CONNECT api.anthropic.com:443` (5 lần) và `CONNECT http-intake.logs.us5.datadoghq.com:443` (1 lần ở lượt chạy đầu); các `CONNECT` này bị chặn `403` nhưng phiên model vẫn chạy xong. Khi đặt **`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`**: `connectAttempts = 0` trên cả phiên 1 lượt lẫn phiên 4 lượt có tool; tool `PushNotification` cũng biến mất khỏi `system.init.tools` (29 → 28). | [Claude Code Settings](https://code.claude.com/docs/en/settings) (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `DISABLE_AUTOUPDATER`) |
| **V4** | `canUseTool` chờ 5 phút & hook `PreToolUse` `defer` | **VERIFIED** | Trong kịch bản `v4LongWait`, `canUseTool` giữ yêu cầu tool shell (`echo v4_approved`) đúng `300.011 ms` (5 phút) rồi trả `{ behavior: "allow", updatedInput: input }`. Phiên **không timeout**, tiếp tục thực thi tool và kết thúc `subtype: "success"`, `isError: false`, `elapsedMs: 324.165`. Trong `sdk.d.ts`, `CanUseTool` không có deadline nội bộ (fail-closed nếu trả `null`). Ngoài ra, SDK `0.3.355` có `HookPermissionDecision = 'allow' | 'deny' | 'ask' | 'defer'` trên `PreToolUse`, cho phép tạm dừng phiên sạch với `tool_deferred` và resume lại bằng `session_id` nếu cần chờ quá lâu. | [Agent SDK Permissions](https://code.claude.com/docs/en/agent-sdk/permissions) · [Agent SDK Hooks](https://code.claude.com/docs/en/agent-sdk/hooks) |
| **V5** | `env` tường minh thay thế toàn bộ môi trường | **VERIFIED** | Đã xác nhận trong `sdk.d.ts` và chạy thực tế lệnh `node -e "process.stdout.write(Object.keys(process.env).sort().join('\n'))"` qua tool shell: **không** có biến `PG*`, `GITHUB_*` hay biến bí mật nào của tiến trình cha lọt vào con. Chỉ có 14 biến allowlist + các biến runtime của Claude/OS (`AI_AGENT`, `CLAUDECODE`, `CLAUDE_CODE_*`, `CLAUDE_PID`, `COMSPEC`, `SYSTEMDRIVE`, `WINDIR`, ...). **Lưu ý:** `ANTHROPIC_API_KEY` (run token) có mặt trong `env` của tool shell, nên run token bắt buộc phải là token tạm theo run, không phải key Anthropic thật. | [Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript) |
| **V6** | `settingSources: []` chặn nạp `CLAUDE.md` và `.claude/settings.json` | **VERIFIED** | Repo thử có `CLAUDE.md` (`SPIKE_CLAUDE_MD_MARKER_9911`) và `.claude/settings.json` (`SPIKE_SETTINGS_MARKER_9922`). Với `settingSources: []`: `markerMatches.inSystem = []`, `markerMatches.inMessages = []` (`bodySize = 65.345 B`). Đối chứng với `settingSources: ["project"]`: `markerMatches.inMessages = ["SPIKE_CLAUDE_MD_MARKER_9911"]` (`bodySize = 104.627 B`, tăng ~39 KB). | [Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript) |
| **V7** | `disallowedTools` (`WebFetch`, `WebSearch`) không gửi lên proxy | **VERIFIED** | Đối chứng với `disallowedTools: []`: `system.init.tools` có 30 tool, gồm `"WebFetch"` và `"WebSearch"`. Với `disallowedTools: ["WebFetch", "WebSearch"]`: `system.init.tools` còn 28 tool, không có `WebFetch`/`WebSearch`, và không xuất hiện trong `tools` / `ToolSearch` gửi tới proxy. **Phát hiện thêm:** mặc định SDK `0.3.355` bật nhiều tool khác (`Agent`, `Task`, `ListAgents`, `SendMessage`, `Workflow`, `CronCreate`, `ScheduleWakeup`, `ToolSearch`, `Skill`, `PowerShell` trên Windows) — cần siết chặt trong ADR-013. | [Agent SDK Permissions](https://code.claude.com/docs/en/agent-sdk/permissions) |
| **V8** | License của SDK và binary trong `node_modules` | **VERIFIED** | `package.json` của `@anthropic-ai/claude-agent-sdk@0.3.355` ghi `"license": "SEE LICENSE IN README.md"`; `package.json` của `@anthropic-ai/claude-agent-sdk-win32-x64@0.3.355` ghi `"license": "SEE LICENSE IN LICENSE.md"`. Cả hai `LICENSE.md` đều ghi: `© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance` (license độc quyền, **không** phải mã nguồn mở). Trang điều khoản nêu rõ: không sửa binary, không vô hiệu hóa phương thức xác thực tích hợp, và không trả tiền hộ/bán lại mức dùng cho người dùng cuối nếu cung cấp sản phẩm bên thứ ba. | [Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) · [Privacy Policy](https://www.anthropic.com/legal/privacy) |
| **V9** | Kích thước cài đặt (MB) và RAM đỉnh trong kịch bản giả | **VERIFIED (Windows)** | Tổng dung lượng `spikes/sdk-0/node_modules`: **357,99 MB** (`375.380.460` bytes), riêng `claude.exe` là **313,21 MB** (`328.425.120` bytes). RAM đỉnh tiến trình con `claude.exe` (`tasklist` Working Set): **190,16 MB** (kịch bản 4 lượt), **188,49 MB** (chờ 5 phút V4), **218,04 MB** (lượt đo ban đầu). RAM đỉnh tiến trình cha Node.js (`process.memoryUsage().rss`): **68,78–72,77 MB**. | — |

---

## 2. Các hạng mục NOT RUN

1. **Chạy binary Linux trong container gVisor với user non-root và đĩa tạm:** Máy 1 chạy Windows nên không đo được thực tế trong gVisor/Linux. Cần chạy kiểm chứng lại trên VPS runner Linux trước khi mở cờ `SDK_AGENT_ENABLED` (ADR-013 §2.1).
2. **Đo chi phí thật, thời gian và chất lượng với model thật trên 3 task mẫu:** Toàn bộ spike dùng `fake-proxy.mjs` (kịch bản giả lập 1–4 lượt, `usage` giả), nên chưa có số liệu chi phí thật, latency thật hay tỷ lệ thành công của prompt trên Anthropic thật.
3. **Chờ đủ 30 phút trong `canUseTool`:** Spike đã chạy thực nghiệm chờ **5 phút (`300.011 ms`)** thành công; ngưỡng 30 phút của ADR-013 §2.5 là suy suyển hợp lý từ kết quả 5 phút và tài liệu SDK (`permission prompts have no park deadline`), nhưng vẫn cần kiểm tra khi kết nối qua reverse proxy / HTTP keep-alive thực tế trên VPS (hoặc cân nhắc `PreToolUse` `defer` nếu muốn giải phóng RAM tiến trình khi chờ lâu).
4. **Cơ chế `Bash` trên Linux vs `PowerShell` trên Windows:** Trên Windows không đặt `CLAUDE_CODE_GIT_BASH_PATH`, CLI `2.1.355` bật tool `PowerShell` và báo `No such tool available: Bash`. Trên Linux runner sẽ dùng `Bash`; cần xác minh lại tên tool trên binary Linux trong gVisor.

---

## 3. Kết luận khả thi cho phương án proxy của ADR-013 §2.2

**Kết luận: KHẢ THI, NHƯNG CẦN THÊM 4 ĐIỀU CHỈNH CỤ THỂ TRƯỚC KHI VIẾT CODE SẢN PHẨM.**

Phương án đặt proxy LLM trên Control Center (`ANTHROPIC_BASE_URL` + run token ngắn hạn qua `ANTHROPIC_API_KEY`, runner không giữ key thật và firewall chặn egress ra ngoài) đã hoạt động trơn tru qua 100% kịch bản kiểm thử với `@anthropic-ai/claude-agent-sdk@0.3.355`:
- Mọi request model đi qua `POST /v1/messages?beta=true` tới proxy giả (cả SSE stream lẫn non-stream).
- `env` allowlist cô lập hoàn toàn biến môi trường tiến trình con.
- `settingSources: []` chặn nạp `CLAUDE.md` và `.claude/settings.json` từ repo không tin cậy.
- `canUseTool` giữ phiên an toàn ít nhất 5 phút để chờ duyệt.

**Các điểm cần bổ sung vào ADR-013 trước khi triển khai SDK-1/SDK-2:**
1. **Bắt buộc thêm `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`** vào `env` allowlist ở ADR-013 §2.3. Nếu thiếu biến này, ngay cả khi đã đặt `ANTHROPIC_BASE_URL`, CLI vẫn cố kết nối tới `api.anthropic.com:443` và `http-intake.logs.us5.datadoghq.com:443` và gọi `HEAD /api/hello`.
2. **Làm rõ đường dẫn được phép trên proxy (§2.2):** Hiện tại CLI gọi `POST /v1/messages?beta=true` (pathname `/v1/messages`, query `beta=true`). Route proxy phải khớp pathname `/v1/messages` (bỏ qua hoặc kiểm soát query `beta=true`), đồng thời xác nhận trước khi deploy xem có cần `/v1/messages/count_tokens` cho phiên dài hay vẫn fail-closed `404`.
3. **Siết chặt danh sách tool trong SDK `0.3.355` (§2.3 & §2.4):** Chỉ liệt kê `WebFetch`, `WebSearch` vào `disallowedTools` là chưa đủ, vì CLI mặc định nạp `Agent`, `Task`, `ListAgents`, `SendMessage`, `Workflow`, `CronCreate`, `CronDelete`, `CronList`, `ScheduleWakeup`, `ToolSearch`, `Skill`, `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`, `EnterWorktree`, `ExitWorktree`, `NotebookEdit`, `ReportFindings`, `PushNotification` (và `PowerShell` trên Windows). Cần kết hợp `options.tools: ["Read", "Edit", "Write", "Glob", "Grep", "Bash"]` với `disallowedTools` đầy đủ các tool thừa.
4. **Tính dự phòng RAM và kích thước image runner (§2.1):** Riêng package SDK + 1 binary nền tảng đã chiếm ~358 MB trên đĩa; khi nhàn rỗi/kịch bản giả `claude.exe` đã dùng ~190 MB RAM (chưa kể build/test dự án thật). Giữ cap đồng thời `sdk_agent = 1` mỗi VPS runner theo ADR-013 §2.1 là hoàn toàn hợp lý.

---

## 4. Rủi ro mới phát hiện

| Mã đề xuất | Mô tả rủi ro | Mức độ | Biện pháp giảm thiểu |
|---|---|---|---|
| **R-SDK-01** | Thiếu `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` khiến CLI gọi telemetry ra Datadog và các endpoint phụ của `api.anthropic.com` dù đã đặt `ANTHROPIC_BASE_URL` | Trung bình | Bắt buộc đặt `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` trong `env` allowlist của runner **và** giữ firewall egress default deny trên runner |
| **R-SDK-02** | Phiên bản SDK mới (`0.3.355` / CLI `2.1.355`) bổ sung các tool nền mặc định (`Workflow`, `Agent`, `ScheduleWakeup`, `ToolSearch`, `PowerShell`) nằm ngoài bảng chính sách §2.4 của ADR-013 | Cao | Dùng allowlist `options.tools` chỉ gồm `Read, Edit, Write, Glob, Grep, Bash` + chặn phần còn lại qua `disallowedTools` + giữ kiểm diff cuối (§2.7) |
| **R-SDK-03** | Điều khoản `legal-and-compliance` của Anthropic (license độc quyền, không cho phép trung gian trả tiền hộ/bán lại cho người dùng cuối bên thứ ba, cấm sửa binary hoặc chặn auth) | Trung bình–Cao | Giữ nguyên binary chính thức từ npm (`--omit=optional` không dùng), mỗi org tự cấp API key riêng (ADR-010/MO-06); Owner rà soát pháp lý trước khi cung cấp `sdk_agent` cho org ngoài (multi-tenant thương mại) |
| **R-SDK-04** | Chạy shell (`Bash`/`PowerShell`) có thể đọc biến `ANTHROPIC_API_KEY` (run token) trong `env` của tiến trình agent | Thấp–Trung bình | Chỉ truyền run token ngắn hạn gắn `(run_id, org_id, worker_instance_id)`, thu hồi ngay khi huỷ/kết thúc/mất lease, không bao giờ truyền key Anthropic thật tới runner |

---

## 5. Owner cần kiểm tra

1. **Điều khoản sử dụng (`legal-and-compliance`):** Xác nhận mô hình mỗi org tự mang Anthropic API key (MO-06) khi chạy `sdk_agent` có phù hợp với mục "No Reselling or Intermediation" trong điều khoản hiện hành của Anthropic hay không nếu mở cho tổ chức bên ngoài.
2. **Bổ sung ADR-013 §2.2–§2.3:** Đồng ý bổ sung `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` vào allowlist `env`, cập nhật danh sách tool chặn/allowlist (`options.tools` + `disallowedTools`) theo CLI `2.1.355`, và cho phép `POST /v1/messages` kèm query `?beta=true`.
3. **Đo lại trên Linux gVisor (nhiệm vụ tiếp theo):** Trước khi code SDK-1/SDK-2, chạy lại script tương tự trên image Linux trong gVisor (user non-root) để lấy số đo RAM/CPU thật và xác nhận tool `Bash` + kiểm thử chi phí thật với 3 task mẫu.
