# Browser E2E (Playwright)

| Test | Phạm vi |
|---|---|
| `provider-accounts.e2e.cjs` | P2-07: tạo → dán nhầm secret bị từ chối, có hướng dẫn và bị xóa khỏi trang → đổi tham chiếu → lưu trữ; viewer chỉ đọc |
| `binding-rules.e2e.cjs` | P2-09: org_admin đổi account sang approved → maintainer gắn được vào agent; account prohibited → gắn bị từ chối (thấy thông báo lỗi) |
| `workers.e2e.cjs` | P2-08: tạo worker mock gắn dự án → đường dẫn lồng nhau / thư mục hệ thống bị từ chối → tắt/bật → lưu trữ giải phóng đường dẫn; viewer chỉ đọc |
| `agents.e2e.cjs` | P2-05: tạo sơ đồ agent có tài khoản provider và cấp trên → vòng lặp bị từ chối → không lưu trữ được agent còn cấp dưới → gỡ cấp dưới rồi lưu trữ; viewer chỉ đọc |
| `agent-assignment.e2e.cjs` | P3-05: Gán agent — agent max 1 → gán task 1 OK, gán task 2 báo quá tải; task yêu cầu capability agent không có → báo thiếu năng lực; viewer chỉ đọc |
| `tasks.e2e.cjs` | P3-02/P3-04: Kanban — HTML trong task hiển thị dạng text → kéo thả BACKLOG→TODO → kéo sai bị từ chối → đi tới DONE có xác nhận → hủy có lý do → bảng cũ nhận 409 và tải lại; viewer chỉ đọc |
| `task-dependencies.e2e.cjs` | P3-03: Phụ thuộc task — B phụ thuộc A hiện "Bị chặn", dispatch B bị từ chối, A phụ thuộc B báo vòng lặp |
| `planning.e2e.cjs` | P3-01: Kế hoạch (epic, milestone, sprint) — tạo epic + sprint → bắt đầu sprint → tạo task gắn epic/sprint → lọc Kanban theo sprint; viewer chỉ đọc |
| `platform-orgs.e2e.cjs` | P2-03: platform admin tạo org → trùng mã báo lỗi → đổi tên → lưu trữ → khôi phục; maintainer không thấy link và bị từ chối |
| `projects.e2e.cjs` | P2-10 AC-8: tạo → đổi tên → lưu trữ dự án qua UI; lỗi trùng slug; tên chứa HTML hiển thị dạng chữ; viewer không thấy nút ghi và gọi API trực tiếp bị 403 |
| `runs.e2e.cjs` | P4-07: Dispatch mock từ Kanban → trang run hiện QUEUED; viewer không thấy nút Hủy và form Chạy mock; id sai → 404 |
| `org-chart.e2e.cjs` | P2-06: Sơ đồ tổ chức agent — kéo thả đổi quản lý, phát hiện và chặn vòng lặp, select bàn phím đưa về gốc; viewer chỉ xem |
| `dashboard.e2e.cjs` | P2-02: org mới → dashboard hiện 0 và "Chưa có dữ liệu"; tạo 1 project + 1 task → số project đang dùng và số task BACKLOG tăng đúng 1 |
| `approvals.e2e.cjs` | P6-06 + OPS-05: Approval Center chỉ đọc — banner + "Chưa có release manifest" + "Chưa có bản ghi duyệt" khi rỗng; chèn manifest + bản ghi giả qua psql → hiện thẻ release với digest, lệnh `/approve-production …`, nút "Sao chép lệnh", bảng lịch sử, không có `<form>`, không có link github khi chưa cấu hình APPROVAL_REPO; viewer xem được |
| `inbox.e2e.cjs` | OPS-05: Trang "Việc chờ Owner" (`/inbox`) và link trên trang chủ — đủ 4 nhóm (release, PR có `<script>` hiển thị dạng text, contract chờ duyệt, escalation), tổng số, không có `<form>`; viewer xem được |
| `members.e2e.cjs` | P2-04: org_admin gán role viewer cho user allowlist → thấy trong bảng → gỡ → biến mất; maintainer không có quyền xem |
| `a11y.e2e.cjs` | P2-11: a11y — skip link, keyboard navigation, accessible form labels, single h1, html lang="vi", profile trang chỉ đọc không lộ email/token |
| `app-shell.e2e.cjs` | P2-01: App shell — sidebar theo RBAC, header có logout, mobile viewport không cuộn ngang, aria-current="page" |
| `task-acceptance.e2e.cjs` | P3-10: Luồng task tạo → gán → bị chặn → sẵn sàng → dispatch; không vượt quyền |
| `project-github.e2e.cjs` | P5-11: GitHub PR & checks chỉ đọc trong project từ seed — SHA 7 ký tự, tổng hợp "Lỗi", lọc "Tất cả" thấy PR #2 Merged, viewer xem được, project_member không được giao bị 404 |
| `project-hub.e2e.cjs` | UXR-1: Trang chủ dự án (hub) — click tên dự án vào `/projects/<slug>`, tab dùng chung với `aria-current="page"`, checklist 4 bước, bấm nút bước 2 sang tab Worker tạo worker gắn sẵn dự án, phân quyền viewer/project_member |
| `support-embed.e2e.cjs` | P8-02B: Nhúng `/embed` qua `@aidevteam/support-sdk` từ origin hợp lệ → handshake + chat + system reply + không ghi storage/cookie; origin không hợp lệ bị chặn bởi CSP `frame-ancestors`; `SUPPORT_GATEWAY_ENABLED=false` trả 404 |
| `support-evidence.e2e.cjs` | P8-06E / QA-E2E-015: Connector Sentry trên `/support/<slug>` (`env:AIDEV_SECRET_SUPPORT_E2E_SENTRY`, không có ô token, viewer/maintainer chỉ đọc), khối "Bằng chứng ngoài" & nút "Lấy bằng chứng" theo quyền + consent (không bấm gọi Sentry), cách ly cross-org |
| `new-screens.e2e.cjs` | QA-E2E-014: GEM-5 `usageMode` (chặn ở passkey step-up khi chưa đăng ký passkey, ẩn nút với maintainer/viewer), SEC-3 form đặt key chỉ ghi không lộ plaintext, GEM-6 lọc model theo provider khi `GEMINI_CODING_ENABLED=false`, MO-15 `/budgets` đổi org không rò dữ liệu, 415 F-05 form urlencoded đổi org và đăng xuất |
| `org-timezone.e2e.cjs` | MO-09B / QA-E2E-016: Đổi timezone của org qua `admin-cli`, kiểm tra timestamp trên chi tiết task, `/budgets`, `/metrics` cập nhật theo timezone mới, rồi khôi phục timezone cũ |
| `passkeys.e2e.cjs` | QA-E2E-017 / SEC-2: đăng ký passkey trên `/profile` qua CDP virtual authenticator → step-up `Đổi chế độ` trên `/provider-accounts` thành công → xoá passkey và vô hiệu hoá step-up phiên |
| `assisted-runs.e2e.cjs` | QA-E2E-019 / MO-16C: Giao chế độ assisted (`claude_code`) → brief có nhắc O-06/O-10 và ẩn email `test@example.com` → từ chối PR sai repo / URL lỗi → gắn PR hợp lệ (`rel="noopener noreferrer"`) cập nhật trạng thái; viewer không thấy nút giao việc và form gắn PR |
| `docs-drafts.e2e.cjs` | QA-E2E-020 / P9-01C: Bản nháp tài liệu phát hành — lỗi tiếng Việt khi `DOCS_DRAFT_ENABLED` tắt, XSS `<img ...>` hiển thị dạng chữ thuần, phân quyền `viewer` chỉ đọc, P9-05C: tác giả không được tự rà soát, `maintainer` rà soát tài liệu của người khác kèm digest, `org_admin` chưa xuất bản được vì chưa có bằng chứng deploy |

## Chạy cục bộ

Cần PostgreSQL (trust auth, DB tạm tên `e2e_ui_test` sẽ bị xóa/tạo lại) và gói `playwright` (có sẵn trong image Claude Code cloud; **chưa** là dependency của repo).

```bash
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres NODE_PATH="$(npm root -g)" bash tests/e2e/run-local.sh
```

Runner build api + web, migrate + seed dữ liệu giả, tạo session giả cho user seed, chạy api (`:3911`) và web standalone (`:3910`), chạy mọi `*.e2e.cjs`, rồi dừng server.

## Trong CI
Job `e2e` trong `.github/workflows/ci.yml` (QA-01) chạy runner này trên mọi PR: cài `playwright@1.63.0` global + Chromium, `NODE_PATH="$(npm root -g)"`, PostgreSQL service ghim digest. Khi fail chỉ upload log api/web, không upload trace/screenshot.
