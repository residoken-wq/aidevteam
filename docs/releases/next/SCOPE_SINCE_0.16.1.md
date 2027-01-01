# Phạm vi thay đổi sau Release 0.16.1 (`SCOPE_SINCE_0.16.1`)

> **Hồ sơ chính thức của release này:** [0.17.0/RELEASE_MANIFEST.md](../0.17.0/RELEASE_MANIFEST.md). Khác nhau thì theo hồ sơ đó. File này soạn trước #541–#546; từ #542, release 3 bước mặc định chạy chế độ gate.
> **Trạng thái:** `DRAFT — CHỜ OWNER CHỐT PHẠM VI` · Người soạn: AI Agent (không phải người duyệt).
> **Phiên bản release kế tiếp:** `CHƯA CẤU HÌNH` (Owner chưa chốt số version, khung giờ, `target_sha`, digest).
> **Mốc production hiện tại:** Release `0.16.1`, `target_sha` `2cbc5daaf5aed90440b522fadd153d759e8b4fd8` (migration tới `0064`).
> **Phạm vi đối chiếu:** các PR merge vào `main` sau `2cbc5daa`, từ #499 tới #537, cộng `P10-01C`.

---

## 1. Bảng các PR / merge từ `2cbc5daa` tới `HEAD`

| # | Merge / PR | Commit | Nhánh / Task ID | Người dùng (hoặc người vận hành) thấy gì khác |
|---|---|---|---|---|
| 1 | PR #499 | `3b0fb0e6` | `DOC-OPS-2223` | Không đổi giao diện hay API; chỉ cập nhật tài liệu nội bộ (`CLAUDE.md`, backlog, bài học kinh nghiệm). |
| 2 | PR #500 | `630b5670` | `REL-0161-dossier` | Không đổi giao diện hay API; lưu hồ sơ và manifest đóng băng của bản `0.16.1`. |
| 3 | PR #501 | `72223263` | `REL-0161-post-release` | Không đổi giao diện hay API; lưu biên bản duyệt và báo cáo sau release `0.16.1`. |
| 4 | PR #502 | `83916a5c` | `MO-16F-agy-terms-reply` | Không đổi giao diện hay API; cập nhật tài liệu tuân thủ điều khoản nhà cung cấp AI. |
| 5 | PR #503 | `6a065016` | `AGY2-LOOP-research` | Không đổi giao diện hay API; thêm tài liệu đề xuất kỹ thuật vòng lặp đóng cho công cụ local. |
| 6 | PR #504 | `9f5afdd6` | `GOV-1231-decisions` | Không đổi giao diện hay API; ghi thêm quyết định quản trị vào `DECISION_LOG.md`. |
| 7 | PR #505 | `83fc4c34` | `MO-11-t10-t12` | Không đổi giao diện hay API; cập nhật tài liệu diễn tập E2E nội bộ. |
| 8 | PR #506 | `b1fc097e` | `AGY2-LOOP-1-poller` | Không đổi giao diện Control Center; thêm script tự động hoá local cho đội phát triển (`scripts/agy-loop/`). |
| 9 | PR #507 | `f19abb57` | `BKL-1231-backlog-sync` | Không đổi giao diện hay API; đồng bộ trạng thái backlog nội bộ. |
| 10 | PR #508 | `6673347d` | `GOV-1231B-agy2-reassigned` | Không đổi giao diện hay API; ghi nhận điều chỉnh phân công trong `DECISION_LOG.md`. |
| 11 | PR #509 | `ca048a6a` | `P1-08B-audit-tamper-design` | Không đổi giao diện hay API; thêm tài liệu thiết kế chống sửa ngầm log audit. |
| 12 | PR #510 | `0428d12d` | `P4-07B-run-live-refresh` | Trang chi tiết lượt chạy (`/runs/:id`) tự cập nhật mỗi 5 giây (15 giây với chế độ assisted) khi lượt chạy đang `QUEUED`/`RUNNING` và tab đang mở, kèm nhãn báo tần suất cạnh nút **Tải lại**. |
| 13 | PR #511 | `5a7af688` | `BKL-CLOSE-closeout-review` | Không đổi giao diện hay API; thêm báo cáo rà soát đóng backlog nội bộ. |
| 14 | PR #518 | `a6d23d43` | `APPR-AUDIT-1-receipt-audit` | Không đổi giao diện; sửa backend để không bao giờ ghi biên nhận duyệt release nếu thiếu sự kiện audit đi kèm. |
| 15 | PR #513 | `02ac2423` | `P2-04B-role-preview` | Trang **Thành viên** (`/members`) hiển thị khung xem trước quyền theo vai trò được chọn trước khi gán (kèm cảnh báo **Quyền cao**) và cột **Quyền hiệu lực** cho từng thành viên. |
| 16 | PR #514 | `173d9c02` | `DOC-BIND-1-manifest-binding` | Khi bật `DOCS_DRAFT_ENABLED`, biểu mẫu **Sinh bản nháp** trên `/projects/:slug/docs-drafts` bắt buộc khớp một release manifest đã đăng ký và chỉ lấy các PR nằm trong manifest đó. |
| 17 | PR #515 | `884aa78f` | `RUN-CANCEL-1-coding-abort` | Không đổi giao diện; bấm **Hủy** một lượt chạy `remote_coding` đang chạy trên VPS runner sẽ ngắt luôn tiến trình git/sandbox/model đang thực thi thay vì chờ chạy xong bước. |
| 18 | PR #516 | `bfbb1122` | `OBS-1-request-tracing` | Không đổi giao diện; mọi request qua proxy web đều gắn mã truy vết `X-Request-Id` xuyên suốt tới log API để operator tra lỗi nhanh hơn. |
| 19 | PR #517 | `ddd40826` | `P1-08D-audit-seals` | Không đổi giao diện; thêm job worker niêm phong chuỗi băm audit (tắt mặc định với `AUDIT_SEAL_ENABLED=false`) và lệnh CLI `admin audit seal verify` cho operator. |
| 20 | PR #519 | `cd32b5e0` | `P9-07C-capture-release-binding` | Không đổi giao diện; script chụp/quay hướng dẫn nội bộ tự gắn nhãn phiên bản và SHA từ `manifest.json`. |
| 21 | PR #520 | `f37846d2` | `P10-05B-dossier-go-no-go` | Không đổi giao diện; `pnpm release:dossier` tự chấm bảng kiểm Go/No-Go vào mục §9 của hồ sơ release cho người duyệt tham khảo. |
| 22 | PR #521 | `8224290e` | `TICKET-STATUS-1-close-reopen` | Trên `/support/:slug/tickets/:ticketId`, `org_admin` và `maintainer` đổi được trạng thái ticket (`Mở` ↔ `Đã phân loại` ↔ `Đã đóng`) kèm lý do bắt buộc (5–500 ký tự) và hộp thoại xác nhận khi đóng. |
| 23 | PR #512 | `fc4aace2` | `GOV-1231C-closeout-decisions` | Không đổi giao diện hay API; chốt một số quyết định kỹ thuật về niêm phong audit và backlog. |
| 24 | PR #522 | | `RUN-CANCEL-2` | Trang `/runs/:id` hiện các bước chính của lượt chạy `remote_coding` theo thời gian; khi huỷ hoặc worker bị dừng, container của `sdk_agent` được dọn. |
| 25 | PR #523 | | `P1-08F` | Không đổi giao diện; backup xuất thêm file neo niêm phong audit và `release:report` nhận `--audit-anchor` (chỉ có tác dụng khi bật niêm phong). |
| 26 | PR #524 | | `P9-05C` | `/projects/:slug/docs-drafts/:id` hiện **Digest nội dung**; tác giả không tự rà soát hay xuất bản; chỉ `org_admin` xuất bản và chỉ khi có bản ghi deploy. |
| 27 | PR #525 | | `TICKET-SLA-1` | Danh sách và chi tiết ticket hiện trạng thái SLA 24/7 và hạn theo giờ `Asia/Ho_Chi_Minh`. |
| 28 | PR #526 | | `GOV-1231D` | Không đổi giao diện hay API; cập nhật bảng lệnh, ghi chú RBAC và quyết định. |
| 29 | PR #527 | | `DEPLOY-REC-1` | Operator có bản ghi `deployment_records` khi `release.sh` chạy chế độ gate, và các lệnh `admin release deployment record/withdraw/list`. |
| 30 | PR #528 | | `TICKET-HOTFIX-1` | `org_admin` và `maintainer` gắn hoặc gỡ ticket `SEV1`/`SEV2` chưa đóng với một hotfix đã mở. |
| 31 | PR #529 | | `TICKET-FIXED-1` | Ticket loại `Lỗi (bug)` có khối **Xác nhận đã sửa**, mở khoá thông báo "đã sửa" khi có bản ghi deploy và người xác nhận. |
| 32 | PR #530 | | `P8-03B` | Khi bật `SUPPORT_ANSWER_ENABLED`, ticket có khối **Gợi ý trả lời từ tài liệu** kèm trích dẫn (mặc định tắt). |
| 33 | PR #531 | | `P2-05B` | `/agents` có **Lịch sử cấu hình**; `/runs/:id` hiện phiên bản cấu hình agent đã dùng. |
| 34 | PR #532 | | `P4-01B` | Không đổi giao diện hay API; kiểm tra thông tin adapter Claude/Gemini lúc khởi động. |
| 35 | PR #533 | | `STACK-FIX-1` | Xác nhận "đã sửa" hết hiệu lực khi production quay về phiên bản cũ hơn; tin gửi sau khi đóng ticket không làm SLA đổi sang trễ. |
| 36 | PR #534 | | `P2-05C` | Lượt chạy đang chạy dùng đúng cấu hình agent đã ghi lúc bắt đầu, kể cả khi agent bị sửa giữa chừng. |
| 37 | PR #535 | | `CI-MONTH-1` | Không đổi giao diện hay API; sửa một test hỏng khi sang năm 2027. |
| 38 | PR #536 | | `OPS-PGCHECK-1` | Script release dừng khi PostgreSQL dưới 14 hoặc khi đang có giao dịch dài. |
| 39 | PR #537 | | `MO-04F` | Trang giám sát agent chỉ đếm worker của org mình và worker dùng chung. |
| 40 | PR `P10-01C` | | `P10-01C` | Không đổi giao diện hay API; thêm test chống lạm dụng cho các endpoint sau 0.16.1. |

> Các dòng từ #522 trở đi được ghi theo số PR. Mã commit lấy từ `manifest.json` khi chốt `target_sha`.

---

## 2. DB Migration mới (`0065` → `0071`)

Release `0.16.1` dừng ở migration `0064`. Release kế tiếp chạy thêm **7 migration** (`0065`–`0071`). Tất cả đều có file `.down.sql`, nhưng theo quy tắc vận hành **không chạy `migrate down` tự động trên production** khi rollback ứng dụng (dùng `deploy/restore.sh` nếu cần khôi phục DB).

| Số | Tên migration | Task | Làm gì | Có rollback (`.down.sql`) không | Mất dữ liệu gì / điều kiện khi rollback |
|---|---|---|---|---|---|
| `0065` | `audit_seals` | `P1-08D` | Tạo bảng append-only `audit_seals` (trigger chặn `UPDATE`/`DELETE`/`TRUNCATE`) lưu chuỗi niêm phong SHA-256 cho 4 bảng audit (`audit_events`, `release_approvals`, `release_manifests`, `hotfix_events`). | Có | Mất toàn bộ chuỗi lô niêm phong trong `audit_seals` (4 bảng audit gốc giữ nguyên; các file neo `.anchor.jsonl` đã xuất ra ngoài không còn khớp DB). |
| `0066` | `docs_publications` | `P9-05C` | Thêm `release_manifest_digest`, `editor_user_ids`, `reviewed_digest`, `reviewed_by`, `reviewed_at` và trigger `docs_drafts_enforce_mutation` vào `docs_drafts`; tạo bảng append-only `docs_publications`. | Có | Mất toàn bộ bản ghi xuất bản trong `docs_publications` và thông tin digest/người rà soát/người chỉnh sửa trên `docs_drafts` (nội dung bản nháp giữ nguyên). |
| `0067` | `deployment_records` | `DEPLOY-REC-1` | Tạo bảng append-only `deployment_records` (`deployed`/`withdrawn`), thêm index `audit_events_deploy_gate_idx` và ràng buộc duy nhất trên `release_approvals`. | Có | Mất toàn bộ lịch sử `deployment_records` (giữ nguyên `audit_events` và `release_approvals`). Phải rollback `0069` trước vì có khoá ngoại tham chiếu. |
| `0068` | `support_ticket_hotfix_links` | `TICKET-HOTFIX-1` | Tạo bảng `support_ticket_hotfix_links` (`UNIQUE (org_id, ticket_id)`) liên kết ticket CSKH với hotfix cùng org và dự án. | Có *(fail-closed)* | `.down.sql` **từ chối chạy** (báo lỗi) nếu bảng đã có bản ghi; chỉ rollback được khi bảng rỗng (không mất dữ liệu). |
| `0069` | `support_ticket_fix_verifications` | `TICKET-FIXED-1` | Tạo bảng append-only `support_ticket_fix_verifications` (trigger chặn `UPDATE`, `ON DELETE CASCADE` theo ticket) lưu xác nhận `fixed`/`not_fixed` sau deploy. | Có *(fail-closed)* | `.down.sql` **từ chối chạy** (báo lỗi) nếu bảng đã có bản ghi; chỉ rollback được khi bảng rỗng (không mất dữ liệu). |
| `0070` | `support_answer_usage_purpose` | `P8-03B` | Mở rộng ràng buộc `provider_usage_purpose_check` trên bảng `provider_usage` để chấp nhận thêm giá trị `'support_answer'`. | Có *(fail-closed)* | `.down.sql` **từ chối chạy** (báo lỗi) nếu `provider_usage` đã có dòng `'support_answer'`; chỉ rollback được khi chưa có dữ liệu này. |
| `0071` | `agent_config_versions` | `P2-05B` | Tạo bảng append-only `agent_config_versions` + trigger tự ghi phiên bản khi tạo/sửa agent, backfill agent có sẵn thành `v1` (theo thời điểm migration), và thêm cột `agent_config_version_id` (nullable) vào `agent_runs`. | Có *(fail-closed)* | `.down.sql` **từ chối chạy** nếu có agent đạt `version > 1` hoặc có lượt chạy đã gắn `agent_config_version_id`. Khi chưa phát sinh phiên bản mới/run mới, rollback xoá bảng `agent_config_versions` và cột trên `agent_runs` (bảng `agents` giữ nguyên). |

---

## 3. Cờ và biến môi trường mới (`.env.example`, `config.ts`, `worker-config.ts`)

| Biến môi trường | Mặc định | Task | Hành vi khi giữ mặc định | Điều kiện nếu muốn bật |
|---|---|---|---|---|
| `AUDIT_SEAL_ENABLED` | `false` | `P1-08D` | Worker không chạy job niêm phong audit; bảng `audit_seals` trống (hoặc giữ nguyên các lô cũ). | Đặt đúng `"true"`, chạy migration `0065` trên PostgreSQL ≥ 14; cài thêm quy trình lưu/đối chiếu neo ngoài VPS theo [AUDIT_SEAL.md](../../operations/AUDIT_SEAL.md). |
| `SUPPORT_ANSWER_ENABLED` | `false` | `P8-03B` | Endpoint `POST /support/products/:id/tickets/:ticketId/answer-suggestion` trả `403` và giao diện chi tiết ticket ẩn khối **Gợi ý trả lời từ tài liệu**. | Đặt đúng `"true"`, có quyết định Owner, org đã cấu hình ngân sách `org_budgets` và tài khoản Anthropic `usage_mode='api'` đã duyệt giấy phép kèm API key. |
| `SUPPORT_ANSWER_MAX_TOKENS` | `1024` *(hợp lệ `128..4096`)* | `P8-03B` | Giới hạn 1024 token đầu ra cho mỗi lần Claude soạn gợi ý trả lời KB (chỉ dùng khi `SUPPORT_ANSWER_ENABLED=true`). | Điều chỉnh số nguyên trong khoảng `128..4096` nếu cần. |

*(Các cờ từ trước `0.16.1` như `DOCS_DRAFT_ENABLED=false`, `SUPPORT_GATEWAY_ENABLED=false`, `SUPPORT_EVIDENCE_CONNECTORS_ENABLED=false`, `RELEASE_APPROVAL_VERIFY_ENABLED=false` vẫn giữ mặc định tắt; trạng thái trên production hiện là `UNVERIFIED`.)*

---

## 4. Việc người vận hành phải làm

Đọc trước [UPGRADE_REHEARSAL.md](UPGRADE_REHEARSAL.md): kết quả diễn tập migration, kiểm tra trước giờ deploy và cách quay lui.

1. **Cài/cập nhật thủ công `deploy/backup-offsite-encrypt.sh` trên VPS:** Danh sách `OTHER_SCRIPTS` trong [`deploy/release-prepare.sh`](../../../deploy/release-prepare.sh) chỉ so sánh và cài `deploy.sh`, `compose.yaml`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh` — **không tự cài `backup-offsite-encrypt.sh`**. Khi script này đổi (ví dụ `P1-08F` mã hoá thêm file neo `.anchor.jsonl`), người vận hành phải chép bản mới lên VPS và kiểm tra lại `age --help` (`-R`, `-o`) theo [BACKUP_OFFSITE.md](../../operations/BACKUP_OFFSITE.md).
2. **Cập nhật `deploy/windows/pull-offsite-backup.ps1` trên Máy 1 (Windows):** Nếu sử dụng neo niêm phong audit (`P1-08F`), cập nhật script kéo offsite trên Máy 1 để kéo thêm các file `.anchor.jsonl.age`.
3. **Quản lý bản ghi deploy (`deployment_records`, `DEPLOY-REC-1`) khi deploy hoặc rollback:**
   - Quy trình 3 bước hiện tại (`deploy/release-run.sh`) đang gọi `release.sh --manual-approval`, **không** tự ghi bản ghi `deployment_records`. Bản ghi chỉ được tạo khi `release.sh` chạy ở **chế độ gate** (đủ 5 khoá gate), hoặc khi Owner quyết định chuyển `release-run.sh` sang chế độ gate.
   - Sau **mọi** lần chạy `deploy.sh --rollback` hoặc `release.sh --manual-approval`, người vận hành **bắt buộc** chạy tay lệnh rút bản ghi (nếu quên, hệ thống vẫn coi bản cũ đang chạy và cho phép báo `"đã sửa"` hoặc xuất bản tài liệu nhầm):
     `admin-cli.js release deployment withdraw <org_slug> <project_slug> rollback|manual_release <github_user_id>`
   - Nếu bước 7b trong `release.sh` báo `DEPLOYMENT RECORD NOT WRITTEN`, không rollback hay chạy lại release — chỉ chạy lại đúng lệnh `release deployment record …` đã in ra trước khi thực hiện release hoặc rollback kế tiếp.
4. **Kiểm tra điều kiện trước khi bật cờ mới:** Chỉ bật `AUDIT_SEAL_ENABLED`, `SUPPORT_ANSWER_ENABLED` hoặc `DOCS_DRAFT_ENABLED` khi có phê duyệt của Owner và đã cấu hình đủ điều kiện đi kèm (ngân sách org, API key Anthropic chế độ `api`, lưu neo audit ngoài VPS). Khi bật `AUDIT_SEAL_ENABLED`, truyền thêm `--audit-anchor` vào `pnpm release:report` sau mỗi release.
5. **Chốt thông số release kế tiếp (hiện `CHƯA CẤU HÌNH`):** Owner chốt `release_version`, `target_sha`, `release_manifest_digest`, khung giờ `--not-before` và danh sách `--expected-flags` trước khi chạy `release-prepare.sh` và lập `RELEASE_MANIFEST.md`.
