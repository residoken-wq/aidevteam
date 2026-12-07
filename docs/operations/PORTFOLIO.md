# PORTFOLIO — Dashboard danh mục dự án (P7-04)

> **Chỉ đọc.** Tài liệu này định nghĩa từng cột và quy tắc lọc của endpoint `GET /portfolio` và màn hình `/portfolio` (S-15).
> Không tự đặt chỉ số "sức khoẻ" (health score) hay điểm tổng hợp: chỉ hiển thị số đếm, tỉ lệ có định nghĩa rõ và link drilldown tới dữ liệu gốc.

---

## 1. Endpoint & Quyền truy cập

- **Endpoint:** `GET /portfolio?window=7d|30d&project=<slug>[&project=<slug>…]`
- **Permission:** `dashboard:read` (`viewer`, `maintainer`, `org_admin`).
  - `project_member` không có `dashboard:read` nên nhận HTTP `403` khi gọi API (nhất quán với `RBAC_MATRIX.md` và `authz-matrix.test.ts`).
  - Trong `PortfolioService`, vẫn giữ lớp bảo vệ lọc `hasOrgWideAccess(roles, "read")` + `project_assignments` cho trường hợp service được gọi với role phạm vi hẹp.
- **Lọc theo tổ chức (org):** `org_id` luôn lấy từ session đang hoạt động; API từ chối (`422`) mọi tham số `org` hoặc `org_id` trong query. Bộ lọc "org" của Master Plan được đáp ứng bằng cơ chế chuyển tổ chức đang hoạt động sẵn có ở Trang chủ (`/`).
- **Lọc theo thời gian (`window`):** nhận `"7d"` (mặc định) hoặc `"30d"`. Giá trị khác trả `422`. Cửa sổ tính theo khoảng nửa mở `(now - windowMs, now]` dựa trên `SELECT now()` của PostgreSQL.
- **Lọc theo dự án (`project`):** nhận tối đa `20` slug hợp lệ (`SlugSchema`). Slug sai định dạng hoặc vượt quá 20 trả `422`. Slug hợp lệ nhưng không tồn tại, đã lưu trữ (`archived_at IS NOT NULL`), thuộc org khác, hoặc ngoài phạm vi `project_assignments` được **bỏ qua im lặng** (không báo lỗi để không lộ sự tồn tại).
- **Giới hạn truy vấn & bảo mật:**
  - Mọi truy vấn SQL đều tham số hoá và lọc theo `org_id` từ session.
  - Không có N+1 truy vấn theo số lượng dự án (gom theo `project_id` / `ANY($n::uuid[])`).
  - Không trả `canonical_json` của manifest, `request_id`, `log`, `output_summary`, `claim_token`, `severity_justification`, email hay tên người dùng.

---

## 2. Định nghĩa từng cột và trường dữ liệu

| Cột / Trường API | Định nghĩa | Nguồn bảng | Link drilldown |
|---|---|---|---|
| **Dự án** (`project.name`, `project.slug`) | Tên và slug của các dự án chưa lưu trữ (`archived_at IS NULL`) trong org, sắp xếp theo `slug` tăng dần. | `projects` | `/projects/<slug>/tasks` |
| **Task** (`tasks.{BACKLOG, TODO, IN_PROGRESS, IN_REVIEW, DONE, CANCELLED, total}`) | Số lượng task hiện tại của từng dự án theo trạng thái và tổng số task (`total`). | `tasks` | `/tasks?project=<slug>` |
| **Run đang hoạt động** (`runs.active.{queued, running}`) | Số `agent_runs` hiện đang ở trạng thái `QUEUED` và `RUNNING` của các task thuộc dự án (không cắt theo cửa sổ thời gian). | `agent_runs` + `tasks` | `/metrics?window=7d` (hoặc `24h`) |
| **Run kết thúc** (`runs.{finished, succeeded, failed, cancelled, interrupted}`) | Số `agent_runs` kết thúc trong cửa sổ `(now - windowMs, now]` tính qua `computeRunMetrics` (P7-02). `finished = succeeded + failed + cancelled + interrupted`. | `agent_runs` + `tasks` | `/metrics?window=7d` |
| **Tỉ lệ lỗi** (`runs.failure_rate`) | `FAILED / (SUCCEEDED + FAILED)` trên các run kết thúc trong cửa sổ, tính bằng `computeRunMetrics` (`computePortfolioRunSummary`). Khi `SUCCEEDED + FAILED = 0`, trả `null` và UI hiển thị `—` kèm chú thích `"chưa có run kết thúc"`. | `agent_runs` + `tasks` | `/metrics?window=7d` |
| **Release train gần nhất** (`releases.last_train`) | Bản ghi mới nhất theo `train_date DESC, created_at DESC` của dự án: `{ train_date, state }`, hoặc `null` nếu chưa có. | `release_trains` | `/approvals` |
| **Manifest gần nhất** (`releases.last_manifest`) | Bản ghi mới nhất theo `created_at DESC` của dự án: `{ digest, release_version, created_at }`, hoặc `null`. Không trả `canonical_json`. | `release_manifests` | `/approvals` |
| **Hotfix mở** (`releases.open_hotfixes`) | Số hotfix thuộc dự án có `state NOT IN ('INCIDENT_POSTMORTEM', 'CANCELLED')`. | `hotfixes` | `/approvals` |
| **Approval trong cửa sổ** (`releases.approvals_in_window.{uat, production}`) | Số biên nhận trong `release_approvals` có `decision = 'approved'` và `decided_at ∈ (now - windowMs, now]`, tách riêng `uat` và `production`. | `release_approvals` | `/approvals` |

---

## 3. Giao diện `/portfolio` (S-15)

- Truy cập từ link **Danh mục dự án** trên `/dashboard`.
- Bộ lọc dùng `<form method="get" action="/portfolio">` và link đặt lại `/portfolio`; không có `<form method="post">` hay nút ghi.
- Hiển thị dòng chú thích bắt buộc: **"Số liệu đếm từ dữ liệu Control Center; không phải chỉ số SLA."**
- Mỗi ô số liệu trong bảng đều liên kết tới màn hình gốc bằng đường dẫn tương đối nội bộ (`/projects/<slug>/tasks`, `/tasks?project=<slug>`, `/metrics?window=7d`, `/approvals`).
