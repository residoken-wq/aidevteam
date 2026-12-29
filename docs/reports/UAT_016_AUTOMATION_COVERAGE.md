# Báo cáo độ phủ UAT ↔ test tự động cho bản 0.16.0

Nguồn đối chiếu:
- Release manifest: `docs/releases/0.16.0/RELEASE_MANIFEST.md` (mục 6.5: 8 ca UAT sau deploy).
- Test tự động trong repo: `tests/e2e/*.e2e.cjs`, `apps/api/test/**`, `apps/web/**/*.test.ts(x)`, `packages/db/test/**`, `packages/contracts/src/*.test.ts`.
- Nhãn giao diện lấy trực tiếp từ mã nguồn `apps/web/app/**` và `apps/web/lib/**`.

> Lưu ý: Báo cáo này chỉ phản ánh độ phủ của test tự động hiện có trong repo (không chạy test trong tác vụ này), không thay thế UAT của Owner trên production.

---

## 1. Bảng đối chiếu 8 ca UAT (mục 6.5) ↔ test tự động

| # | Ca UAT trong manifest 0.16.0 | Test tự động đang phủ (file + tên test chính xác) | Mức phủ | Phần chỉ người mới kiểm được |
|---|---|---|---|---|
| 1 | Đăng nhập, đăng xuất bình thường. | `apps/web/app/auth/[...path]/route.test.ts` (`"keeps the /auth prefix when forwarding to upstream API"`, `"preserves 302 Location to GitHub OAuth and state Set-Cookie on github/login without following redirect"`, `"forwards query params (?code=...&state=...) verbatim and preserves multiple Set-Cookie attributes on github/callback"`, `"forwards cookie, origin, and x-csrf-token on POST logout"`); `tests/e2e/app-shell.e2e.cjs` (`"maintainer sees sidebar with Dự án/Agent/Worker but NO Thành viên, and exactly 1 logout button in header"`, `"unauthenticated user opening /projects is redirected to /login with no sidebar"`) | ĐỦ | Luồng OAuth callback thật với GitHub trên domain production và thao tác bấm nút `Đăng xuất` thực tế trên trình duyệt khi có reverse proxy. |
| 2 | Danh sách lượt chạy và một lượt chạy cũ hiển thị đúng như trước (kiểm migration `0063`). | `tests/e2e/runs.e2e.cjs` (`"maintainer clicks Chạy mock from Kanban card → navigates to run page showing QUEUED (AC-9a, AC-9b)"`, `"viewer opens run page: sees QUEUED but no Hủy button (AC-9c)"`); `apps/api/test/integration/runs.test.ts` (`"AC-1: filters correctly, paginates with total, and validates query schema (422)"`, `"AC-1: cross-org isolation: runs in org-test-b never leak into org-test-a"`, `"AC-2: viewer can access GET /runs (200), but POST /runs/:id/cancel returns 403"`); `apps/api/test/integration/assisted-runs.test.ts` (`"keeps an open assisted run RUNNING across an API restart, while unleased worker runs are still recovered"`); `apps/web/app/runs/[id]/run-detail.test.ts` (`"renders base run without retry or dead letter messages"`, `"renders summary and Về task link for SUCCEEDED run"`) | MỘT PHẦN | Dữ liệu lượt chạy cũ có sẵn trong DB production trước khi chạy migration `0063_assisted_runs` có hiển thị nguyên vẹn trên `/runs` và `/runs/<id>` sau deploy hay không. |
| 3 | Trên một task thử, tạo assisted run và mở được brief. | `tests/e2e/assisted-runs.e2e.cjs` (`"maintainer creates project, binds fake repo, creates TODO task, starts assisted run with claude_code"`); `apps/api/test/integration/assisted-runs.test.ts` (`"enforces RBAC, redacts brief, rejects wrong/malformed PRs, links valid PR, and writes no provider_usage"`); `apps/api/test/unit/assisted-run.test.ts` (`"buildAssistedBrief redacts secrets and emails and includes O-06/O-10 reminders without secret_ref"`, `"createAssistedRun and linkAssistedPr never invoke spawn or LLM clients and never insert into provider_usage"`) | ĐỦ | Tính dễ đọc của nội dung brief trên màn hình thật, nút `Sao chép brief` vào clipboard, và kiểm tra không có dữ liệu nhạy cảm ngoài dự kiến trên task thử thật. |
| 4 | Gắn link PR thuộc repo khác: bị từ chối. Gắn PR đúng repo của project: được nhận. | `tests/e2e/assisted-runs.e2e.cjs` (`"maintainer PR URL validation and linking updates status"`); `apps/api/test/integration/assisted-runs.test.ts` (`"enforces RBAC, redacts brief, rejects wrong/malformed PRs, links valid PR, and writes no provider_usage"`); `apps/api/test/unit/assisted-run.test.ts` (`"linkAssistedPr rejects malformed URLs and cross-repo PR URLs and records run.assisted_pr_rejected audit"`) | ĐỦ | Mở link PR vừa gắn (`target="_blank"`) để xác nhận trỏ đúng PR thật trên GitHub của project. |
| 5 | Tài khoản `viewer` không tạo được assisted run. | `tests/e2e/assisted-runs.e2e.cjs` (`"viewer sees no Giao chế độ assisted button and no PR form"`); `apps/api/test/integration/assisted-runs.test.ts` (`"enforces RBAC, redacts brief, rejects wrong/malformed PRs, links valid PR, and writes no provider_usage"`) | ĐỦ | Kiểm tra bằng phiên đăng nhập `viewer` thật trên production rằng nút `Giao chế độ assisted` không xuất hiện và gọi API trực tiếp bị chặn `403`. |
| 6 | Mở tab nháp tài liệu của project: trang tải được, tạo nháp bị từ chối vì tính năng đang tắt. | `tests/e2e/docs-drafts.e2e.cjs` (`"maintainer creates fake project and sees Vietnamese error when generating with DOCS_DRAFT_ENABLED off"`, `"viewer sees list, detail, DRAFT banner, plain-text XSS summary, and no write buttons"`); `apps/api/test/integration/docs-drafts.test.ts` (`"refuses with 403 when DOCS_DRAFT_ENABLED is false: no provider_usage, client not called"`); `apps/api/test/unit/docs-draft-config.test.ts` (`"DOCS_DRAFT_ENABLED defaults to false and is true only for exact 'true'"`); `apps/web/app/projects/[slug]/docs-drafts/docs-drafts.test.ts` (`"shows Tài liệu phát hành tab in ProjectTabs only when canReadDocsDrafts is true"`, `"shows Sinh bản nháp form only with docs_draft:generate permission and renders DRAFT banner"`); `packages/db/test/integration/docs-drafts-migration.test.ts` (`"Migration 0064_docs_drafts (P9-01B)"`) | ĐỦ | Xác nhận `DOCS_DRAFT_ENABLED` không có trong danh sách cờ đang bật ở bước `[3/8]`, thông báo lỗi tiếng Việt dễ hiểu khi bấm `Sinh bản nháp`. |
| 7 | Approval Center: khung `09:00` và `17:00`, không có override. | `tests/e2e/approvals.e2e.cjs` (`"maintainer opens approvals: empty org shows banner, empty releases, empty receipts, no button/form"`, `"insert fake valid manifest + UAT approval record via psql and reload"`, `"viewer can view the approvals page"`); `apps/api/test/integration/approvals.test.ts` (`"returns empty project_train_overrides under 1.0.3"`, `"returns global train_window and strictly isolates project_train_overrides per caller session org"`); `apps/web/app/approvals/approval-queues.test.ts` (`"renders all 3 sections with Vietnamese empty states, disclaimer, zero buttons/forms"`, `"renders project_train_overrides block with Vietnamese state labels and zero buttons"`) | MỘT PHẦN | Kiểm tra file policy trong image production vẫn là `1.0.3`, hiển thị đúng khung giờ `09:00` và `17:00` (`Asia/Ho_Chi_Minh`) và không hiện mục `Giới hạn release train theo project`. |
| 8 | Trang ticket CSKH: khối bằng chứng ngoài báo chưa bật. | `apps/api/test/integration/support-evidence.test.ts` (`"returns 404 on all endpoints and calls fetch 0 times when SUPPORT_EVIDENCE_CONNECTORS_ENABLED is off"`); `apps/api/test/unit/support-evidence-flag.test.ts` (`"defaults to false and is only enabled when strictly 'true'"`, `"throws 404 without querying DB, resolving secrets, or calling fetch when disabled"`); `apps/web/app/support/[slug]/tickets/tickets-views.test.ts` (`"hides the fetch button when feature flag is off, permission is missing, or ticket lacks consent"`, `"passes evidenceFeatureEnabled and evidenceLinks on SupportTicketDetailPage"`); `tests/e2e/support-evidence.e2e.cjs` (`"ticket detail shows Bằng chứng ngoài; Lấy bằng chứng only when authorized AND consent=true (never clicked)"` — lưu ý E2E này chạy với cờ **bật**) | MỘT PHẦN | Trình duyệt thật trên production khi `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` tắt: xác nhận khối `Bằng chứng ngoài` hiện đúng thông báo chưa bật và không có nút `Lấy bằng chứng` hay form `Gắn link PostHog`. |

---

## 2. Đường bấm từng bước cho 8 ca UAT (nhãn UI thật trong code)

### Ca 1: Đăng nhập, đăng xuất bình thường
- **Đường bấm**:
  1. Mở trang `/login` → bấm nút **`Đăng nhập bằng GitHub`**.
  2. Hoàn tất OAuth trên GitHub để quay về trang chủ Control Center.
  3. Trên thanh đầu trang (header), bấm nút **`Đăng xuất`**.
- **Kết quả mong đợi**:
  - Đăng nhập chuyển về ứng dụng, thấy thanh điều hướng trái (`Làm việc`, `Theo dõi`, `Cấu hình`).
  - Bấm `Đăng xuất` chuyển về `/login`, mở lại `/projects` bị chuyển hướng về `/login` (không còn phiên).
- **Nếu lỗi phải làm gì**:
  - Nếu gặp lỗi `502`/`504` hoặc vòng lặp redirect ở `/auth/*`: kiểm tra trạng thái service `api` và `web`, kiểm tra log nginx/Caddy và biến cấu hình OAuth callback; nếu lỗi diện rộng sau deploy, cân nhắc rollback theo mục 7 của manifest.

### Ca 2: Danh sách lượt chạy và một lượt chạy cũ hiển thị đúng như trước (kiểm migration `0063`)
- **Đường bấm**:
  1. Ở thanh điều hướng trái, bấm **`Lượt chạy`** (`/runs`).
  2. Chọn một lượt chạy cũ (có sẵn trước khi deploy `0.16.0`) để mở trang chi tiết `/runs/<id>`.
- **Kết quả mong đợi**:
  - Trang **`Lượt chạy`** hiển thị danh sách phân trang bình thường, không lỗi 500.
  - Trang chi tiết hiển thị tiêu đề `Lượt chạy #<attempt> — Task #<taskNumber> (<projectSlug>)`, trạng thái cũ (`SUCCEEDED` / `FAILED` / `CANCELLED` / `INTERRUPTED`), log và nút **`Về task`** như trước.
- **Nếu lỗi phải làm gì**:
  - Nếu trang `/runs` hoặc lượt chạy cũ lỗi 500: kiểm tra kết quả migration `0063_assisted_runs` (`D5`), kiểm tra log API xem có lỗi cột `execution_mode`/`worker_id` NULL không; nếu phải lùi bản, rollback về 0.15.0 theo mục 6.6 và 7 của manifest, không cần `migrate down`.

### Ca 3: Trên một task thử, tạo assisted run và mở được brief
- **Đường bấm**:
  1. Vào **`Dự án`** → chọn project thử (đã gắn repo GitHub) → tab **`Task`** → chọn một task thử ở trạng thái `Cần làm` (`TODO`) hoặc đang làm (`IN_PROGRESS`).
  2. Tại mục **`2. Giao cho worker`**, phần **`Hoặc tự chạy trên máy cá nhân`** ở dưới form giao worker, chọn **`Công cụ chạy local`** (ví dụ `Claude Code CLI`, `Codex CLI` hoặc `Antigravity (agy)`).
  3. Bấm nút **`Giao chế độ assisted`**.
  4. Kiểm tra trang `/runs/<id>` vừa chuyển tới.
- **Kết quả mong đợi**:
  - Chuyển sang `/runs/<id>`, trạng thái lượt chạy là `RUNNING`, khối **`Thực thi chế độ assisted`** hiển thị nhãn công cụ đã chọn và khung **`Task brief an toàn (đã lọc secret)`** cùng nút **`Sao chép brief`**.
  - Nội dung brief không chứa secret/email thật (được che/redact) và có nhắc nhở quy tắc (O-06/O-10).
- **Nếu lỗi phải làm gì**:
  - Nếu bị chặn `409` do task đang có run active: kiểm tra run đang mở trên task.
  - Nếu lỗi `500` hoặc không mở được brief: kiểm tra log API ở endpoint `POST .../assisted-runs` và `GET /runs/:id/assisted-brief`.

### Ca 4: Gắn link PR thuộc repo khác bị từ chối; gắn PR đúng repo của project được nhận
- **Đường bấm**:
  1. Ở trang `/runs/<id>` của assisted run đang `RUNNING` (tạo ở Ca 3), tìm biểu mẫu **`Gắn link Pull Request sau khi đẩy nhánh ai/*`**.
  2. Nhập vào ô `#assisted-pr-url` một URL PR thuộc repo khác (ví dụ `https://github.com/example-org/other-repo/pull/1`) → bấm **`Gắn link PR`**.
  3. Xoá và nhập URL PR thuộc đúng repo đã gắn với project → bấm **`Gắn link PR`**.
- **Kết quả mong đợi**:
  - Với PR thuộc repo khác: bị từ chối (`422`), lượt chạy vẫn ở trạng thái `RUNNING`. Ở 0.16.0 giao diện chỉ hiện câu chung `Có lỗi xảy ra. Vui lòng thử lại.`; đây là kết quả ĐẠT. Câu lỗi nêu rõ lý do (PR #487) có từ bản sau 0.16.0.
  - Với PR đúng repo của project: được nhận (`200`), hiện khối **`Pull Request đã gắn`** kèm link mở tab mới, trạng thái lượt chạy chuyển sang `SUCCEEDED`.
- **Nếu lỗi phải làm gì**:
  - Nếu PR đúng repo vẫn bị từ chối: vào tab **`GitHub`** của project kiểm tra repo đã liên kết đúng chưa.
  - Nếu PR khác repo lại được nhận: **DỪNG** duyệt UAT, ghi nhận lỗi bảo mật `pr_repo_mismatch` và báo ngay cho team phát triển.

### Ca 5: Tài khoản `viewer` không tạo được assisted run
- **Đường bấm**:
  1. Đăng nhập bằng tài khoản có vai trò **`viewer`**.
  2. Mở **`Dự án`** → chọn project thử → tab **`Task`** → mở task thử ở trạng thái `TODO` (hoặc mở lại `/runs/<id>` của assisted run ở Ca 3).
- **Kết quả mong đợi**:
  - Trên trang chi tiết task: không thấy khối/nút **`Giao chế độ assisted`**.
  - Trên trang `/runs/<id>` đang `RUNNING`: không thấy biểu mẫu **`Gắn link Pull Request sau khi đẩy nhánh ai/*`** hay nút **`Gắn link PR`**.
- **Nếu lỗi phải làm gì**:
  - Nếu `viewer` vẫn thấy nút hoặc gọi API tạo được assisted run: **DỪNG** duyệt UAT, kiểm tra lại phân quyền `dispatch:execute` trong DB và báo lỗi RBAC.

### Ca 6: Mở tab nháp tài liệu của project — trang tải được, tạo nháp bị từ chối vì tính năng đang tắt
- **Đường bấm**:
  1. Đăng nhập bằng tài khoản `maintainer` hoặc `org_admin`.
  2. Mở **`Dự án`** → chọn project thử → bấm tab **`Tài liệu phát hành`** (`/projects/<slug>/docs-drafts`).
  3. Trong khối **`Sinh bản nháp`**, nhập **`Phiên bản phát hành (X.Y.Z)`** (ví dụ `1.0.0`) và **`Target SHA (40 ký tự hex)`** (40 ký tự hex hợp lệ) → bấm **`Sinh bản nháp`**.
- **Kết quả mong đợi**:
  - Trang **`Bản nháp tài liệu phát hành — <tên project>`** tải bình thường, không lỗi 500.
  - Khi bấm **`Sinh bản nháp`**: API từ chối `403`, giao diện hiện thông báo lỗi tiếng Việt cho biết tính năng đang tắt (`DOCS_DRAFT_ENABLED`), không có bản nháp mới nào được tạo.
- **Nếu lỗi phải làm gì**:
  - Nếu tạo nháp **thành công** (không bị từ chối): **DỪNG** duyệt UAT. Đối chiếu danh sách tên cờ đang bật mà script in ở bước `[3/8]`; người vận hành tắt `DOCS_DRAFT_ENABLED` theo mục 6.1 của manifest.
  - Nếu trang `/docs-drafts` lỗi 500: kiểm tra migration `0064_docs_drafts` đã chạy đủ chưa.

### Ca 7: Approval Center — khung `09:00` và `17:00`, không có override
- **Đường bấm**:
  1. Ở thanh điều hướng trái, bấm **`Duyệt release`** (`/approvals`).
  2. Cuộn xuống mục **`Release train`**.
- **Kết quả mong đợi**:
  - Trang hiển thị bình thường, dòng **`Cửa sổ hôm nay (<ngày>)`** liệt kê đủ 2 khung giờ **`09:00`** và **`17:00`** (`Asia/Ho_Chi_Minh`).
  - **Không** hiển thị bảng **`Giới hạn release train theo project`** (vì policy đang là `1.0.3` và bảng override rỗng).
- **Nếu lỗi phải làm gì**:
  - Nếu thấy thiếu khung `09:00` hoặc `17:00`, hoặc thấy hiện khối **`Giới hạn release train theo project`**: kiểm tra file `policies/approval-policy.yaml` trong image đang chạy xem có đúng `1.0.3` không.

### Ca 8: Trang ticket CSKH — khối bằng chứng ngoài báo chưa bật
- **Đường bấm**:
  1. Mở **`Dự án`** → chọn project có cấu hình CSKH → vào mục CSKH (`/support/<slug>`) → mở danh sách ticket → chọn một ticket bất kỳ (`/support/<slug>/tickets/<id>`).
  2. Cuộn xuống khối **`Bằng chứng ngoài`**.
- **Kết quả mong đợi**:
  - Khối **`Bằng chứng ngoài`** hiển thị thông báo: `Connector bằng chứng ngoài chưa bật trên máy chủ (SUPPORT_EVIDENCE_CONNECTORS_ENABLED).`
  - Không hiện nút **`Lấy bằng chứng`** và không hiện biểu mẫu **`Gắn link PostHog`**.
- **Nếu lỗi phải làm gì**:
  - Nếu thấy nút **`Lấy bằng chứng`** hoặc biểu mẫu **`Gắn link PostHog`**: **DỪNG** duyệt UAT. Đối chiếu danh sách tên cờ đang bật mà script in ở bước `[3/8]`; người vận hành tắt `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` theo mục 6.1 của manifest.

---

## 3. Khoảng trống (chưa có E2E hoặc integration)

Các điểm sau hiện chưa có test E2E trình duyệt hoặc còn thiếu integration test cho trạng thái/migration tương ứng (chỉ liệt kê tên file đề xuất, không viết test trong báo cáo này):

1. **Migration `0063_assisted_runs` chưa có test migration riêng (tương thích dữ liệu cũ & rollback `down`)**:
   - Đã có `apps/api/test/integration/assisted-runs.test.ts` và `packages/db/test/integration/migrate.test.ts` chạy `up`, nhưng **chưa có** file test riêng trong `packages/db/test/integration/` kiểm tra dữ liệu `agent_runs` cũ trước `0063` và hành vi chặn `down` khi còn row assisted.
   - Đề xuất thêm: `packages/db/test/integration/assisted-runs-migration.test.ts`.
2. **`P8-06E` trạng thái cờ `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` tắt trên E2E trình duyệt**:
   - `tests/e2e/support-evidence.e2e.cjs` chạy với cờ **bật**; trạng thái cờ **tắt** trên UI hiện mới được kiểm ở unit test `apps/web/app/support/[slug]/tickets/tickets-views.test.ts` và API integration `apps/api/test/integration/support-evidence.test.ts`, **chưa có** E2E trình duyệt khi cờ tắt.
   - Đề xuất thêm: ca kiểm tra cờ tắt trong `tests/e2e/support-evidence.e2e.cjs` (hoặc `tests/e2e/support-evidence-disabled.e2e.cjs`).
3. **`MO-14C` hiển thị `project_train_overrides` và khung `09:00` / `17:00` trên E2E trình duyệt**:
   - Đã có unit test `apps/web/app/approvals/approval-queues.test.ts` và API integration `apps/api/test/integration/approvals.test.ts`, nhưng `tests/e2e/approvals.e2e.cjs` chưa kiểm tra cụ thể chuỗi khung giờ `09:00` / `17:00` và trường hợp có/không có `project_train_overrides`.
   - Đề xuất thêm: bổ sung assertion vào `tests/e2e/approvals.e2e.cjs`.
4. **`P9-01B/C` luồng sinh nháp tài liệu thật với `DOCS_DRAFT_ENABLED=true` trên E2E**:
   - `tests/e2e/docs-drafts.e2e.cjs` kiểm tra cờ tắt và seed row `DRAFT` bằng `psql`; **chưa có** E2E với cờ bật (dùng mock Claude API).
   - Đề xuất thêm (khi mở cờ ở đợt sau): ca kiểm tra cờ bật trong `tests/e2e/docs-drafts.e2e.cjs`.
