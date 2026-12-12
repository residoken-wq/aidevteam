# D-6: Chuyển run từ mock sang agent chạy code thật

> **Trạng thái:** `PROPOSED`, chờ Owner review. Căn cứ **D-2026-12-12-07** (Owner duyệt D-6, 12/12/2026):
> - Adapter Claude (P4-10) được nối vào dispatch.
> - Agent chạy trong runner cách ly (P4-06).
> - Được gửi code repo `tdcx` sang Anthropic.
> - Làm từng phần nhỏ, mỗi phần một PR để Owner review.
> - Bật thật trên production cần Owner duyệt riêng.
>
> Tên repo sản phẩm không ghi vào repo public (R-28). Tài liệu này gọi là "repo sản phẩm".

## 1. Hiện trạng (main, 12/12/2026)

| Thành phần | Có gì | Thiếu gì |
|---|---|---|
| Hàng đợi run (P4-02, P4-04, P4-08) | `RunQueue` có claim, lease, heartbeat, reaper, retry, DLQ. `WorkerProcess` (`apps/api/dist/worker-main.js`) gọi `MockRunner` | Runner thật |
| Adapter Claude (P4-10) | `ClaudeCodingAdapter.proposePatch`: gửi file và task, nhận unified diff (structured output). `verifyCodingPatch` fail closed: chặn tạo, xoá, đổi tên file, binary, `.github/`, `.env*`, `deploy/`, `migrations/`. Ngân sách chung `provider_usage` | Chưa nối vào dispatch. Chưa gọi API thật (`UNVERIFIED`) |
| Worktree (P4-05) | `prepareTaskWorkspace` / `finishTaskWorkspace`: mỗi run một worktree, branch `ai/*`, kiểm ref được bảo vệ không đổi, git chạy với env allowlist | Chưa có bước lấy repo sản phẩm về máy runner |
| Task contract (P3) | `allowedPaths`, `forbiddenPaths`, `testCommands`, acceptance criteria, có bước duyệt | Chưa dùng để chọn file gửi cho agent |
| Runner cách ly (P4-06) | `deploy/compose.runner.yaml` (gVisor, userns-remap, không docker.sock), `deploy/runner-firewall.sh` (egress default deny) | VPS runner `CHƯA CẤU HÌNH`. Kết nối runner ↔ Control Center chưa thiết kế |
| GitHub App `conixaicenter` | Pull requests, Issues, Checks: Read & write. **Contents: Read-only** (D-2026-12-01-06) | Không đẩy được branch |

## 2. Luồng mục tiêu

```text
Task có contract đã duyệt ── dispatch ──▶ run QUEUED
        │
worker (trên VPS runner) claim run
        │
1. Lấy repo sản phẩm (mirror, token installation chỉ đọc)
2. prepareTaskWorkspace → worktree riêng, branch ai/<task>-<slug>
3. Chọn file theo contract.allowedPaths, bỏ forbiddenPaths, tối đa 20 file / 400.000 ký tự
4. ClaudeCodingAdapter.proposePatch (gửi code sang Anthropic, D-6)
5. verifyCodingPatch + kiểm touchedPaths ⊆ allowedPaths, ∉ forbiddenPaths
6. git apply --check, rồi git apply, rồi commit (định danh bot)
7. finishTaskWorkspace: kiểm ref được bảo vệ, lấy headSha
8. (D6-5) chạy contract.testCommands trong sandbox
9. (D6-3) đẩy branch ai/*, mở PR **draft**: người review rồi mới merge
        │
run SUCCEEDED / FAILED, kèm branch, headSha, số dòng patch (không lưu nội dung code vào log)
```

Nguyên tắc giữ nguyên:
- Agent chỉ **đề xuất** patch. Code của agent không bao giờ tự merge; mọi PR đều là draft, có người review (quy tắc 6 của PACE policy).
- Adapter không chạy lệnh. Bước 1–7 không chạy code của repo sản phẩm. `git apply` chạy với hook tắt và env allowlist.
- Bước 8 **có** chạy code của repo sản phẩm, nên bắt buộc chạy trong runner gVisor (P4-06).
- Fail closed ở mọi bước, kể cả khi: ngân sách vượt, model từ chối, patch không hợp lệ, `git apply` lỗi, ref được bảo vệ bị đổi, lease mất.

## 3. Chia phần (mỗi phần một PR, Owner review)

| ID | Phần | Chạm | Cần Owner trước khi làm |
|---|---|---|---|
| **D6-1** | `CodingRunner`: bước 2–7 trên một repo đã có sẵn ở máy worker. Cờ `CODING_RUNNER_ENABLED` (mặc định `false`, không bật chung với mock). Output schema riêng. Test bằng Claude client giả và repo git tạm | `apps/api/src/runs/**`, `worker-config.ts`, `packages/contracts` | Không (đã có D-6) |
| **D6-2** | Lấy repo sản phẩm: mirror `git fetch` bằng token installation của App (Contents read). Token đưa qua credential helper, không nằm trong argv, env của tiến trình con hay log | `packages/worker-runtime/**`, `apps/api/src/github/**` | Không |
| **D6-3** | Đẩy branch `ai/*` và mở PR draft, gắn với task (`task_pull_requests`) | `apps/api/src/github/**` | Q1 đã duyệt (D-2026-12-12-13); Owner còn phải đổi quyền App trên GitHub |
| **D6-4a** | Worker API `/worker-api/v1`: đăng ký instance, heartbeat, claim (kèm contract đã duyệt), complete. Xác thực bằng token worker (server chỉ lưu SHA-256) | `apps/api/**`, `packages/contracts` | Không (Q3 đã chọn API) |
| **D6-4b** | API theo từng run cho runner: (1) cấp token GitHub ngắn hạn chỉ cho repo của run (sync/push); (2) gọi Claude ở Control Center (API key không rời Control Center); (3) mở PR draft ở Control Center | `apps/api/**` | Không |
| **D6-4c** | Client worker từ xa: `CodingRunner` dùng Worker API thay cho DB, GitHub App và API key | `apps/api/**` | Không |
| **D6-4d** | Triển khai worker trên VPS runner (image có `git`, compose runner, firewall chỉ mở tới Control Center và GitHub) | `deploy/**` | **Có: Q2** |
| **D6-5** | Chạy `contract.testCommands` trong container gVisor, ghi kết quả vào run | `packages/worker-runtime/**`, `deploy/**` | Sau D6-4 |
| **D6-6** | Bật trên production cho repo sản phẩm (staging trước) | `app.env` trên VPS (operator) | **Có: duyệt riêng (D-6)** |

D6-1 và D6-2 làm được ngay, không cần thêm quyết định. Hai phần này chưa ghi gì ra ngoài: chưa đẩy code lên GitHub, chưa bật trên production.

### 3.1 Worker API (D6-4a)

- **Bật/tắt:** `WORKER_API_ENABLED=true` mới bật; khi tắt, mọi đường dẫn `/worker-api/**` trả 404.
- **Xác thực:** header `Authorization: Bearer <token worker>`.
  - Control Center chỉ lưu SHA-256 của token, trong `WORKER_API_TOKEN_SHA256` (có thể nhiều giá trị để xoay vòng); so sánh constant-time.
  - Không dùng session hay cookie.
- **Thao tác trên run:** mỗi lệnh cần `claimToken` của run. `complete` cần thêm `instanceId` đang giữ lease.
- **Lease:** `WORKER_API_LEASE_MS` (mặc định 120 giây). Heartbeat mỗi 1/3 lease. Lease hết hạn thì reaper hiện có đưa run về hàng đợi hoặc dead letter.
- **Contract:** `claim` chỉ trả contract khi đã duyệt **và** hash trùng bản đã duyệt; nếu không, trả `contract: null` và runner phải fail run.
- **Summary và log** do runner gửi đi qua `redact` và bị cắt độ dài trước khi lưu.
- **Runner không giữ:** credential DB, private key GitHub App, `ANTHROPIC_API_KEY`. Các việc cần những thứ này nằm ở D6-4b.

## 4. Câu hỏi cho Owner

- **Q1 — Quyền Contents: Read & write cho App `conixaicenter`.** → **Owner duyệt 12/12/2026 (D-2026-12-12-13).** Cần để đẩy branch `ai/*` (D6-3). Ràng buộc đề xuất:
  - backend chỉ đẩy ref `refs/heads/ai/*`, không bao giờ đẩy `main`;
  - repo sản phẩm bật branch protection hoặc ruleset cho `main` (bắt buộc PR, không cho bypass);
  - cấp cho đúng repo sản phẩm, không cấp cho cả 5 repo nếu GitHub cho chọn.

  Đổi quyền App thì GitHub bắt chủ cài đặt chấp nhận lại; việc này Owner làm.
- **Q2 — VPS runner** (P4-06 phương án B): thông số, IP, chi phí đang `CHƯA CẤU HÌNH`. Nếu chưa có VPS, có cho D6-1..D6-3 tạm chạy trong service `worker` trên VPS production không? Lý do có thể cho: các bước này không chạy code của repo sản phẩm. **Đề xuất: không.** Giữ đúng D-6 và chờ VPS runner, vì worker trên VPS production chạm chung mạng với DB production.
- **Q3 — Kết nối runner ↔ Control Center.** → **Owner chọn (b) API (D-2026-12-12-14).** Hai phương án:
  - **(a)** worker trên VPS runner nối thẳng PostgreSQL bằng role DB riêng, quyền hẹp, qua mạng riêng (WireGuard);
  - **(b)** worker gọi API Control Center qua HTTPS bằng token worker riêng, không giữ credential DB.

  **Đề xuất (b):** runner chạy code không tin cậy, nên không nên giữ credential DB. Đổi lại phải làm thêm API claim/heartbeat/complete, khoảng 1 PR nữa.
- **Q4 — Model và chi phí.** Adapter dùng `claude-opus-5-5`, effort `high`, tối đa 32.000 token output mỗi lần gọi. Ngân sách chung `CLAUDE_MANAGER_MONTHLY_BUDGET_USD=50` (D-2026-12-12-06); vượt thì run fail (`budget_exceeded`). Không đổi gì nếu Owner không có ý kiến khác.

## 5. Rủi ro chính

| Rủi ro | Giảm thiểu |
|---|---|
| Prompt injection từ nội dung task hoặc code repo sản phẩm | Dữ liệu bọc trong `<untrusted_task_data>`, escape. Model chỉ trả JSON patch theo schema. Patch bị kiểm path. Không có tool chạy lệnh |
| Agent sửa file ngoài phạm vi | `touchedPaths` ⊆ file đã gửi ⊆ `allowedPaths`; `forbiddenPaths` và denylist (`.github/`, `.env*`, `deploy/`, `migrations/`) bị chặn hai lớp |
| Lộ token GitHub hoặc API key | Token installation ngắn hạn, qua credential helper; env tiến trình con theo allowlist; log qua `redact` |
| Code của agent vào `main` không qua người | Chỉ đẩy `ai/*`, PR draft, branch protection ở repo sản phẩm (Q1) |
| Chi phí vượt | Reserve ngân sách dưới advisory lock trước khi gọi; vượt thì fail closed |
| Lưu code repo sản phẩm vào DB Control Center | Run chỉ lưu tóm tắt, số file, số dòng patch, branch, SHA. Không lưu nội dung file hay patch |
