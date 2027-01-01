# Hướng dẫn sử dụng AI Dev Team Control Center (P9-02C)

> Cập nhật: 01/01/2027 · Trạng thái: `DRAFT — chờ người review`.
> Phạm vi: các màn hình **đang có trong code** `apps/web/app` tại thời điểm viết. Quyền đối chiếu với
> [RBAC_MATRIX.md](../governance/RBAC_MATRIX.md) (nguồn sự thật trong code: `packages/contracts/src/rbac.ts`) và
> danh sách màn hình trong [UX_FLOWS.md](../ux/UX_FLOWS.md). Chỗ chưa kiểm chứng được ghi `UNVERIFIED`.
> Trong ứng dụng còn có trang **Hướng dẫn sử dụng** (`/guide`) với quy trình từng bước, thuật ngữ và FAQ; tài liệu này
> mô tả từng màn hình để tra cứu.

Ví dụ trong tài liệu dùng dữ liệu giả: tổ chức `org-demo`, dự án `du-an-demo`, người dùng `Học viên Test 01`.

---

## 1. Khái niệm chung

### 1.1 Vai trò

Đăng nhập **không** tự cấp quyền. Sau khi đăng nhập, người dùng chỉ thao tác được khi đã được gán vai trò trong một
tổ chức (org). Menu bên trái chỉ hiện mục mà vai trò của bạn được xem; dù vậy API luôn kiểm tra quyền lần nữa
(mặc định từ chối).

| Vai trò (mã) | Nhãn trên giao diện | Tóm tắt |
|---|---|---|
| `org_admin` | Quản trị tổ chức | Toàn quyền trong org: thành viên, audit, giấy phép provider, API key provider, cấu hình CSKH, giao dự án |
| `maintainer` | Vận hành | Tạo/sửa dự án, agent, worker, provider account, task; giao việc cho agent; duyệt lệnh tool của agent; xem ticket CSKH |
| `viewer` | Chỉ xem | Xem dashboard, dự án, task, lượt chạy, approval, provider account, sản phẩm hỗ trợ. Không ghi |
| `project_member` | Thành viên dự án | Chỉ thấy dự án được giao; ghi task / giao việc khi được giao quyền `write`. Không có Tổng quan |
| Platform admin | (không phải vai trò trong org) | Tạo, đổi tên, lưu trữ, khôi phục org. **Không** xem được dữ liệu bên trong org nếu không có vai trò ở org đó |

Vai trò `org_admin`/`maintainer`/`viewer` được gán bằng CLI vận hành hoặc màn hình **Thành viên** (mục 4.11).
Platform admin chỉ cấp bằng CLI, không có màn hình nào cấp quyền này.

### 1.2 Nguyên tắc chung của giao diện

- Không có số liệu giả: org chưa có dữ liệu thì hiện trạng thái rỗng kèm gợi ý bước tiếp theo.
- Secret (API key, token) **không bao giờ** hiển thị lại sau khi nhập; giao diện chỉ cho biết "Đã cấu hình" / "Chưa có".
- **Không có nút duyệt release** trên giao diện. Quyết định UAT/production là comment `/approve-uat <digest>` hoặc
  `/approve-production <digest>` của người duyệt trên PR manifest; Control Center chỉ hiển thị và dẫn link tới PR.
- Thời gian hiển thị theo múi giờ của org (mặc định `Asia/Ho_Chi_Minh`).

---

## 2. Đăng nhập, hồ sơ và bảo mật tài khoản

### 2.1 Đăng nhập (`/login`)

- **Ai dùng:** mọi người (trang công khai).
- **Thao tác:** bấm **Đăng nhập bằng GitHub** → xác nhận trên GitHub → quay lại Control Center.
- **Lưu ý:**
  - Chỉ tài khoản GitHub có trong danh sách cho phép (allowlist theo GitHub user ID số) mới vào được. Tài khoản ngoài
    danh sách bị từ chối và thấy thông báo lỗi ở trang đăng nhập.
  - Bắt đầu đăng nhập quá 5 lần trong 15 phút từ cùng một địa chỉ mạng sẽ bị tạm chặn (`LOGIN_RATE_LIMIT` trong
    `apps/api/src/rate-limit.ts`), cần thử lại sau.
  - Được thêm/gỡ khỏi allowlist là việc của người vận hành (CLI `allowlist add/remove`); gỡ khỏi allowlist sẽ thu hồi
    session.

### 2.2 Trang chủ và chọn tổ chức (`/`)

- **Ai dùng:** mọi người đã đăng nhập.
- **Hiển thị:** tài khoản đang đăng nhập; tổ chức đang dùng và vai trò; nút **Việc chờ Owner (N)** nếu bạn có quyền
  `approval:read`.
- **Các trường hợp:**
  - Chưa có vai trò ở org nào → thông báo "liên hệ quản trị viên để được gán role".
  - Thuộc một org → vào thẳng org đó.
  - Thuộc nhiều org → chọn org để làm việc bằng các nút trên trang chủ.
- **Đổi tổ chức:** ngoài trang chủ, thanh trên cùng có ô chọn **Chọn tổ chức**. Đổi org sẽ tải lại dữ liệu theo org
  mới. Nếu bạn không còn là thành viên org đó, giao diện báo "Bạn không có quyền truy cập tổ chức này"; nếu phiên hết
  hạn, giao diện yêu cầu đăng nhập lại.

### 2.3 Hồ sơ và passkey (`/profile`)

- **Ai dùng:** mọi người đã đăng nhập (mở bằng cách bấm tên người dùng ở thanh trên cùng).
- **Hiển thị:** GitHub User ID, GitHub login, org đang dùng kèm vai trò, có quyền quản trị nền tảng hay không, bảng các
  org bạn được gán vai trò.
- **Bảo mật tài khoản (passkey):** **Thêm passkey** để đăng ký passkey của thiết bị; xem danh sách passkey đã đăng ký;
  **Xoá** passkey (có hộp xác nhận). Khi chưa có passkey nào, passkey đầu tiên chỉ đăng ký được trong vòng 15 phút sau
  khi đăng nhập GitHub; quá thời gian thì đăng xuất, đăng nhập lại rồi thêm. Khi đã có passkey, thêm passkey mới cần
  xác thực lại bằng passkey cũ.
- **Passkey dùng để làm gì:** passkey **không** thay cho đăng nhập GitHub. Passkey dùng để **xác thực lại (step-up)**
  trước thao tác nhạy cảm: đặt/thay/xoá API key provider và đổi chế độ dùng của provider account (mục 4.8).
- **Mất thiết bị:** không có mã khôi phục. Liên hệ người vận hành để thu hồi passkey cũ bằng CLI
  (`admin passkey revoke`, runbook [PASSKEY_SETUP.md](../operations/PASSKEY_SETUP.md)), rồi đăng ký passkey mới.

---

## 3. Theo dõi tổng quan

| Màn hình | Đường dẫn | Quyền | Mục đích |
|---|---|---|---|
| Tổng quan | `/dashboard` | `dashboard:read` (org_admin, maintainer, viewer) | Số liệu thật của org: dự án, task, lượt chạy; link sang Số liệu thực thi |
| Việc chờ tôi (Owner Inbox) | `/inbox` | `approval:read` | Gom việc chờ người quyết định: release chờ duyệt, PR đang mở, hợp đồng task chờ duyệt, escalation của vòng sửa lỗi |
| Danh mục dự án (Portfolio) | `/portfolio` | `dashboard:read` | So sánh các dự án theo cửa sổ 7/30 ngày, lọc dự án, đi sâu tới task, số liệu, approval |
| Số liệu thực thi run | `/metrics` | `dashboard:read` | Tỉ lệ lỗi, độ trễ chờ/chạy, backlog, run kẹt, mã lỗi hay gặp, bảng cảnh báo (chỉ hiển thị); chọn cửa sổ 24 giờ / 7 ngày |
| Usage & chi phí ước tính | `/usage` | `provider_account:read` | Token và chi phí **ước tính** theo tháng; hoá đơn thật tách riêng ("Chưa nhập" khi chưa có). Mở từ màn hình Ngân sách |
| Ngân sách | `/budgets` | `provider_account:read` | Hạn mức tháng theo org và theo provider account: đã dùng, đang giữ chỗ, còn lại; cảnh báo khi chạm/vượt 100% |
| Giám sát agent & worker | `/agents/monitor` | `agent:read` | Trạng thái live và heartbeat của worker/agent, tự tải lại mỗi 15 giây khi tab đang mở |

Lưu ý:

- Màn hình **Ngân sách** là **chỉ đọc**. Hạn mức chỉ đặt/sửa bằng CLI vận hành (`budget org set`) có ghi audit.
- Chi phí ở **Usage** là ước tính, không phải số hoá đơn.
- `project_member` không có `dashboard:read` nên không thấy Tổng quan, Portfolio, Số liệu thực thi.

---

## 4. Làm việc hằng ngày

### 4.1 Dự án (`/projects`)

- **Quyền:** xem `project:read` (mọi vai trò; `project_member` chỉ thấy dự án được giao); tạo/sửa `project:write`
  (org_admin, maintainer).
- **Thao tác:** xem danh sách, tạo dự án, sửa thông tin, lưu trữ.

### 4.2 Trang dự án và các tab (`/projects/:slug`)

Trang dự án có thanh tab dùng chung:

| Tab | Đường dẫn | Quyền | Nội dung chính |
|---|---|---|---|
| Tổng quan dự án | `/projects/:slug` | `project:read` | Checklist thiết lập 4 bước, tóm tắt task, 5 lượt chạy gần nhất, ghi chú worker online |
| Task (Kanban) | `/projects/:slug/tasks` | `task:read` / `task:write` | Bảng Kanban, lọc task, kéo thả đổi trạng thái |
| Kế hoạch | `/projects/:slug/planning` | `project:read` / `project:write` | Sprint, epic, milestone |
| Hợp đồng | `/projects/:slug/contracts` | `task:read` / `task:write` | Lọc hợp đồng `pending`/`stale`/`approved`/`missing`/`all`; người có `task:write` duyệt trực tiếp; cảnh báo chất lượng |
| Worker | `/projects/:slug/workers` | `worker:read` / `worker:write` | Worker gắn với dự án, trạng thái kết nối live, hướng dẫn kết nối VPS runner |
| GitHub | `/projects/:slug/github` | `project:read`; gắn/gỡ repo cần `project:repo_link` (org_admin) | Thẻ trạng thái kết nối GitHub, gắn/gỡ repo, **Đồng bộ từ GitHub** thủ công cho PR/issue |
| Tài liệu phát hành | `/projects/:slug/docs-drafts` | xem `docs_draft:read` (org_admin, maintainer, viewer); sinh/rà soát `org_admin`, `maintainer`; xuất bản chỉ `org_admin` | Bản nháp ghi chú phát hành, FAQ và đối chiếu tài liệu bằng AI (mục 4.13; mặc định đang tắt) |
| Thành viên dự án | `/projects/:slug/members` | `project:assign` (org_admin) | Giao/gỡ quyền `read`/`write` của `project_member` trên dự án |

Ghi chú tab GitHub: nếu webhook đang tắt, repo mới được cấp quyền cho GitHub App không tự hiện; bấm
**Đồng bộ từ GitHub** sau khi cấp quyền.

### 4.3 Task: Kanban, chi tiết, hợp đồng

- **Kanban** (`/projects/:slug/tasks`): tạo task; kéo thả thẻ giữa các cột. Chuyển trạng thái không hợp lệ (theo
  `docs/architecture/STATE_MACHINES.md`) sẽ được hoàn tác kèm thông báo.
- **Chi tiết task** (`/projects/:slug/tasks/:number`): mô tả, phụ thuộc, PR và review liên quan, khối
  **Giao việc cho agent** 3 bước (`1. Hợp đồng` → `2. Giao cho worker` → `3. Lượt chạy`). Với worker `remote_coding`,
  nút **Giao việc** bị **khoá** cho tới khi hợp đồng task ở trạng thái `Đã duyệt`; worker `mock` không bị khoá. Giao
  việc cần `dispatch:execute`. Ngay dưới form giao worker là mục chạy chế độ **assisted** trên máy cá nhân (mục
  4.12).
- **Hợp đồng của task** (`/projects/:slug/tasks/:number/contract`): soạn/sửa hợp đồng, duyệt, tạo GitHub issue, xem
  trước prompt gửi agent. Sửa hợp đồng đã duyệt sẽ hiện cảnh báo và hộp xác nhận; sau khi lưu, hợp đồng tự về
  `Chờ duyệt` và phải duyệt lại. Chi tiết: [CONTRACT_LIFECYCLE.md](../ux/CONTRACT_LIFECYCLE.md).
- **Lịch sử lượt chạy của task** (`/projects/:slug/tasks/:number/runs`): các lần thử của task, link tới chi tiết run.

### 4.4 Tìm task toàn org (`/tasks`)

- **Quyền:** `task:read` (cần thêm `project:read`, `agent:read` cho bộ lọc).
- **Thao tác:** tìm kiếm và lọc task trên mọi dự án, xem thống kê task theo dự án.

### 4.5 Lượt chạy (`/runs`, `/runs/:id`)

- **Quyền:** xem `run:read` (mọi vai trò); huỷ lượt chạy cần `dispatch:execute`.
- **Danh sách** (`/runs`): lọc theo trạng thái, dự án, worker; huỷ lượt chạy đang chờ/đang chạy.
- **Chi tiết** (`/runs/:id`): trạng thái, trường **Cấu hình agent** (`v<N> · <model>`, hoặc `"Không có dữ liệu"` với lượt
  chạy trước nâng cấp), log dạng văn bản đã che thông tin nhạy cảm, khối **Kết quả & việc tiếp theo**, nút **Tải lại**
  kèm tự động cập nhật khi lượt chạy đang `QUEUED` hoặc `RUNNING` (mỗi 5 giây, hoặc 15 giây với chế độ assisted khi
  tab đang mở), nút **Hủy** (khi lượt chạy đang `QUEUED` hoặc `RUNNING` và có quyền `dispatch:execute`). Với lượt chạy
  chế độ **assisted**, trang hiển thị thêm khối **Thực thi chế độ assisted** (mục 4.12).
- **Patch agent đề xuất:** khi agent đề xuất sửa mã nguồn, trang hiển thị tóm tắt, danh sách file, cảnh báo nếu có nội
  dung giống secret đã bị che, nút sao chép / tải file `.patch`. Người dùng tự kiểm tra (`git apply --check` rồi
  `git apply`) và tự áp dụng; hệ thống không tự áp dụng patch.
- **Lệnh tool chờ duyệt** (run của agent SDK): người có `run_tool_approval:decide` (org_admin, maintainer) thấy nút
  **Cho phép** / **Từ chối** cho từng lệnh tool agent muốn chạy. Đây là quyết định vận hành của người, **không** phải
  duyệt merge hay release.

### 4.6 Duyệt tool agent (`/tool-approvals`)

- **Quyền:** `run_tool_approval:decide` (org_admin, maintainer).
- **Hiển thị:** bảng lệnh tool đang chờ (dự án, task, tool, mô tả rút gọn, thời điểm gửi, số phút còn lại).
- **Thao tác:** bấm **Mở để duyệt** để sang trang chi tiết run và quyết định ở đó (mục 4.5).
- **Lưu ý:** quá 30 phút không có quyết định thì lệnh bị coi như **từ chối**.

### 4.7 Agent (`/agents`, `/agents/chart`)

- **Quyền:** xem `agent:read` (mọi vai trò); tạo/sửa/lưu trữ `agent:write` (org_admin, maintainer).
- **Danh sách agent** (`/agents`): tạo agent, gắn provider account (chỉ những tài khoản có giấy phép `Đã duyệt` và chưa
  lưu trữ), sửa, lưu trữ; nút **Hiện cả mục đã lưu trữ**. Ngay dưới bảng là khối **Lịch sử cấu hình**: chọn agent để
  xem các phiên bản cấu hình bất biến (`v1`, `v2`, …) và các trường đã thay đổi (tên, chức danh, model, tài khoản
  provider, số việc tối đa, năng lực, mô tả). Agent có sẵn trước khi nâng cấp được ghi nhận mốc `v1` tại thời điểm
  chạy migration; thao tác bật/tắt, lưu trữ hoặc đổi cấp trên không tạo phiên bản mới.
- **Sơ đồ tổ chức agent** (`/agents/chart`): cây quan hệ giữa các agent đang hoạt động.

### 4.8 Tài khoản provider (`/provider-accounts`)

- **Quyền:**
  - Xem: `provider_account:read` (org_admin, maintainer, viewer).
  - Tạo/sửa/lưu trữ: `provider_account:write` (org_admin, maintainer).
  - Đổi trạng thái giấy phép: `provider_account:license` (org_admin).
  - Đổi chế độ dùng (API / Hỗ trợ): `provider_account:usage_mode` (org_admin, cần passkey).
  - Đặt/thay/xoá API key: `provider_secret:write` (org_admin, cần passkey).
- **Hiển thị:** mã, tên, provider, chế độ dùng, **Cấu hình secret** (`Đã cấu hình · …<vài ký tự cuối> · <ngày>`,
  `Chưa có`, hoặc `Không cần`), giấy phép, trạng thái.
- **Lưu ý quan trọng:**
  - API key được mã hoá và **không bao giờ hiển thị lại**; giao diện chỉ cho biết trạng thái và gợi ý vài ký tự cuối.
  - Chỉ tài khoản Anthropic hoặc Google ở chế độ API mới đặt được API key qua giao diện.
  - Thứ tự: tạo tài khoản → người có thẩm quyền duyệt giấy phép → đặt key / gắn vào agent. Giấy phép `Chưa xác minh`
    hoặc `Cấm` thì agent không dùng được.
  - Chưa có passkey thì vào **Hồ sơ → Bảo mật tài khoản** để đăng ký trước.

### 4.9 Worker (`/workers`)

- **Quyền:** xem `worker:read`; tạo/sửa `worker:write` (org_admin, maintainer); trạng thái kết nối cần thêm
  `agent:read`.
- **Loại worker:** `mock` (chạy giả để thử luồng) và `remote_coding` (agent code thật chạy trên VPS runner).
- **Thao tác:** tạo worker, gắn worker vào dự án, xem trạng thái kết nối live, đọc hướng dẫn kết nối VPS runner.
- **Lưu ý:** đường dẫn workspace của hai worker không được trùng nhau.

### 4.10 Audit (`/audit`)

- **Quyền:** `audit:read` (org_admin).
- **Thao tác:** lọc sự kiện của org theo action, người thực hiện, loại đối tượng, khoảng thời gian (tối đa 92 ngày);
  phân trang; tải bản sao biên nhận approval dạng JSON (kèm `sha256`) hoặc CSV.
- **Lưu ý:** trường `metadata` của sự kiện không hiển thị.

### 4.11 Thành viên tổ chức (`/members`)

- **Quyền:** xem `member:read`, gán/gỡ `member:write` (đều chỉ org_admin).
- **Thao tác:** **Gán vai trò** cho thành viên bằng GitHub User ID; **Gỡ** từng vai trò. Khi chọn vai trò trong biểu mẫu
  **Gán vai trò**, giao diện hiển thị ngay khung xem trước tổng số quyền, các quyền được phép / không được phép và
  huy hiệu **Quyền cao** (nếu vai trò có `member:write` hoặc `provider_secret:write`); cột **Quyền hiệu lực** trong
  bảng cho phép mở xem tổng hợp quyền hiện tại của từng thành viên. Người được gán phải có trong allowlist đăng nhập;
  nếu chưa có, API từ chối (`user_not_allowlisted`).

### 4.12 Chế độ chạy assisted — tự chạy trên máy cá nhân (`/projects/:slug/tasks/:number`, `/runs/:id`)

Khi không dùng worker/API tự động trên server, bạn có thể tạo một lượt chạy chế độ **assisted** để tự chạy công cụ AI
trên máy cá nhân, mở Pull Request trên GitHub rồi gắn link PR lại vào Control Center. Server không gọi LLM API, không
chạy tiến trình CLI và không tính chi phí ngân sách server.

- **Ai được phép làm:**
  - **Tạo lượt chạy assisted, gắn link PR, huỷ lượt chạy:** người có quyền `dispatch:execute` (`org_admin`, `maintainer`,
    hoặc `project_member` được giao quyền ghi trên dự án), khi dự án chưa lưu trữ. `viewer` không thao tác được.
  - **Xem lượt chạy và đọc brief:** mọi vai trò có quyền `run:read` (`org_admin`, `maintainer`, `viewer`, và
    `project_member` được giao dự án).

**Các bước thực hiện:**

1. **Tạo lượt chạy assisted từ task (`/projects/:slug/tasks/:number`):**
   - Điều kiện: task đang ở trạng thái **Cần làm** (`TODO`) hoặc **Đang làm** (`IN_PROGRESS`), không bị chặn bởi task
     phụ thuộc, và chưa có lượt chạy nào đang `QUEUED` hoặc `RUNNING`. Chế độ này không bắt buộc phải chọn worker hay
     duyệt hợp đồng trước như worker `remote_coding`.
   - Tại khối **Giao việc cho agent** → bước **2. Giao cho worker**, ngay dưới dòng *"Hoặc tự chạy trên máy cá nhân
     (không gọi LLM API / không tốn ngân sách server):"* là ô chọn **Công cụ chạy local** với 3 lựa chọn:
     `Claude Code CLI`, `Codex CLI`, hoặc `Antigravity (agy)`.
   - Chọn công cụ rồi bấm **Giao chế độ assisted** (nút đổi sang `Đang tạo...` khi đang gửi).
   - Hệ thống tạo lượt chạy ở trạng thái **Đang chạy** (`RUNNING`), chuyển task từ **Cần làm** sang **Đang làm** (nếu
     đang ở `TODO`), và mở trang chi tiết lượt chạy `/runs/:id`.

2. **Đọc và sao chép brief (`/runs/:id`):**
   - Trên trang chi tiết lượt chạy có khối **Thực thi chế độ assisted** (kèm nhãn công cụ `claude_code` / `codex` /
     `agy`) và mục **Task brief an toàn (đã lọc secret)**.
   - Brief chứa tiêu đề, mô tả, tiêu chí nghiệm thu của hợp đồng (nếu có) đã lọc secret/PII, tên repo gắn với dự án,
     tên nhánh gợi ý (`ai/<mã-dự-án>-task-<số-task>`) và các nhắc nhở bắt buộc (chỉ dùng mã nguồn repo đã được PACE
     duyệt, không đăng nhập tài khoản subscription cá nhân trên server, không đưa secret hoặc dữ liệu khách hàng vào
     công cụ AI, đẩy lên nhánh `ai/*` và qua CI + review của người).
   - Bấm **Sao chép brief** để chép nhanh vào clipboard (nút báo **Đã sao chép**, **Đã chọn — nhấn Ctrl+C**, hoặc
     **Không thể sao chép** tuỳ trình duyệt).

3. **Tự chạy công cụ trên máy cá nhân và mở Pull Request:**
   - Mở công cụ đã chọn trên máy của bạn và làm việc theo brief vừa sao chép.
   - Đẩy commit lên nhánh `ai/*` trên repository GitHub đã gắn với dự án và mở Pull Request trên GitHub.

4. **Gắn link PR vào lượt chạy (`/runs/:id`):**
   - Khi lượt chạy đang ở trạng thái **Đang chạy** (`RUNNING`) và bạn có quyền `dispatch:execute`, dưới phần brief có
     trường **Gắn link Pull Request sau khi đẩy nhánh ai/*** (gợi ý `https://github.com/owner/repo/pull/123`).
   - Dán đúng URL PR trên GitHub (`https://github.com/<owner>/<repo>/pull/<số>`) thuộc repo đã gắn với dự án rồi bấm
     **Gắn link PR** (khi đang gửi hiện `Đang gắn...`).
   - Khi hợp lệ: link hiện ở mục **Pull Request đã gắn**, lượt chạy chuyển sang **Thành công** (`SUCCEEDED`), và task
     chuyển sang **Đang review** (`IN_REVIEW`) nếu đang ở `IN_PROGRESS`.

5. **Huỷ lượt chạy khi không còn cần (`/runs/:id` hoặc `/runs`):**
   - Khi lượt chạy đang ở trạng thái **Đang chờ worker** (`QUEUED`) hoặc **Đang chạy** (`RUNNING`), người có quyền
     `dispatch:execute` bấm nút **Hủy** trên trang `/runs/:id` hoặc ở cột **Thao tác** tại `/runs`.
   - Hộp thoại **Xác nhận hủy lượt chạy** hiện ra; bấm **Xác nhận hủy** để huỷ (hoặc **Không** để giữ nguyên). Lượt chạy
     chuyển sang **Đã huỷ** (`CANCELLED`). Việc huỷ lượt chạy không tự đưa task từ `IN_PROGRESS` quay lại `TODO`; sau khi
     huỷ, bạn có thể quay về trang task để tạo lượt chạy mới nếu task vẫn ở `TODO` hoặc `IN_PROGRESS`.

**Ý nghĩa các thông báo lỗi thường gặp (assisted run & huỷ lượt chạy):**

| Thông báo trên giao diện / mã lỗi | Nguyên nhân | Cách xử lý |
|---|---|---|
| *"Chỉ có thể chạy task ở trạng thái Cần làm hoặc Đang làm."* (`task_not_dispatchable`) | Task đang ở trạng thái khác (`Backlog`, `Đang review`, `Hoàn thành`, `Đã hủy`) | Đưa task về `Cần làm` hoặc `Đang làm` nếu cần chạy lại |
| *"Task đang bị chặn bởi các task phụ thuộc chưa hoàn thành."* (`task_blocked`) | Task có task phụ thuộc chưa `Hoàn thành` | Hoàn thành hoặc gỡ phụ thuộc của task chặn trước |
| *"Task đang có một lượt chạy chờ hoặc đang chạy. Chờ lượt đó kết thúc hoặc hủy nó trước khi chạy lại."* (`task_run_active`) | Đã có một lượt chạy đang `QUEUED` hoặc `RUNNING` cho task này | Chờ lượt chạy hiện tại kết thúc, gắn PR (nếu đang assisted), hoặc bấm **Hủy** trước |
| *"Chỉ có thể hủy lượt chạy đang ở hàng đợi hoặc đang chạy."* (`run_not_cancellable`) | Lượt chạy đã kết thúc (`SUCCEEDED`, `FAILED`, `CANCELLED`, `INTERRUPTED`) trước lúc xác nhận | Tải lại trang để xem trạng thái mới nhất |
| *"Bạn không có quyền thực hiện thao tác này."* (HTTP 403) | Tài khoản thiếu quyền `dispatch:execute` hoặc không có quyền ghi trên dự án | Liên hệ `org_admin` kiểm tra vai trò hoặc quyền dự án |
| *"Không tìm thấy dự án…"*, *"Không tìm thấy task…"*, *"Không tìm thấy lượt chạy…"* (HTTP 404) | Dự án đã lưu trữ/không tồn tại, hoặc số task / mã lượt chạy không tồn tại trong org | Kiểm tra lại org đang chọn và đường dẫn |
| *"Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại."* (HTTP 401) | Phiên làm việc đã hết hạn | Đăng nhập lại bằng GitHub |
| *"URL Pull Request không hợp lệ…"* (`invalid_pr_url`) | URL không đúng mẫu `https://github.com/<owner>/<repo>/pull/<số>` | Chép lại URL từ trang Pull Request trên GitHub |
| *"Dự án chưa liên kết repository GitHub nào…"* (`project_repo_not_linked`) | Dự án chưa gắn repo | Gắn repo ở tab **GitHub** của dự án rồi thử lại |
| *"Pull Request không thuộc repository đã liên kết…"* (`pr_repo_mismatch`) | PR thuộc repo khác | Kiểm tra lại URL hoặc repo đã gắn với dự án |
| *"Lượt chạy không còn ở trạng thái đang chạy (RUNNING)…"* (`run_not_linkable`) | Lượt chạy đã kết thúc hoặc đã huỷ | Tải lại trang, tạo lượt assisted mới nếu cần |

### 4.13 Tài liệu phát hành — bản nháp AI (`/projects/:slug/docs-drafts`)

Tab **Tài liệu phát hành** trong mỗi dự án giúp tạo và rà soát bản nháp release notes, FAQ và bảng đối chiếu tài
liệu người dùng cho từng bản phát hành theo quy trình 3 trạng thái: `Bản nháp (DRAFT)` → `Đã rà soát (REVIEWED)` →
`Đã xuất bản (PUBLISHED)`.

- **Hiện tại tính năng này đang tắt mặc định:** cờ cấu hình máy chủ `DOCS_DRAFT_ENABLED` mặc định là `false` (trạng
  thái bật trên môi trường production thực tế: `UNVERIFIED`). Khi cờ đang tắt, bạn vẫn xem được tab và danh sách (nếu
  đã có dữ liệu), nhưng bấm **Sinh bản nháp** sẽ bị máy chủ từ chối và không tiêu tốn ngân sách AI.
- **Nội dung do AI soạn phải có người kiểm tra:** bản nháp do AI sinh từ dữ liệu PR đã đồng bộ chỉ mang tính tham khảo.
  Con người bắt buộc phải đọc, đối chiếu thực tế (đặc biệt khi dữ liệu PR bị cắt ngắn theo giới hạn ký tự) trước khi
  rà soát và xuất bản.
- **Không tự duyệt tài liệu của mình:** tác giả không được rà soát hay xuất bản. Tác giả là người bấm **Sinh bản
  nháp** (dù AI soạn nội dung) và mọi người đã sửa nội dung. Người rà soát và người xuất bản có thể là cùng một người.
- **Rà soát gắn với đúng nội dung đã đọc:** trang chi tiết hiện **Digest nội dung** và **Digest release manifest**. Sửa
  nội dung sẽ làm lượt rà soát mất hiệu lực và phải rà soát lại.
- **Xuất bản cần bằng chứng deploy:** nút **Xuất bản** trên bản `REVIEWED` chỉ mở khi dự án có bản ghi deploy
  (`deployment_records`) khớp phiên bản phát hành và `target_sha` (và chưa bị rút lại `withdrawn`). Bản ghi deploy
  chỉ tự động tạo khi `release.sh` chạy ở **chế độ gate**; khi quy trình chạy `--manual-approval`, nút **Xuất bản**
  vẫn bị khoá và nêu rõ lý do.
- **PUBLISHED chỉ đánh dấu trong Control Center:** chuyển sang `PUBLISHED` chỉ cập nhật trạng thái bản ghi trong cơ sở
  dữ liệu; hệ thống **không** tự ghi file lên repository, **không** mở PR và **không** gửi nội dung ra bất kỳ dịch vụ
  bên ngoài nào.

**Vai trò theo từng bước:**

| Bước / Thao tác | Trạng thái | Quyền & vai trò được phép | Nút / nhãn trên giao diện |
|---|---|---|---|
| Xem danh sách & chi tiết bản nháp | Mọi trạng thái | `docs_draft:read` (`org_admin`, `maintainer`, `viewer`; `project_member` không xem được) | Tab **Tài liệu phát hành**, lọc **Tất cả** / **Bản nháp (DRAFT)** / **Đã rà soát (REVIEWED)** / **Đã xuất bản (PUBLISHED)**, link **Xem chi tiết** |
| Sinh bản nháp mới từ dữ liệu PR | Tạo mới ở `DRAFT` | `docs_draft:generate` (`org_admin`, `maintainer`) | Khối **Sinh bản nháp**: nhập **Phiên bản phát hành (X.Y.Z)**, **Target SHA (40 ký tự hex)** rồi bấm **Sinh bản nháp**. Hai giá trị phải khớp một release manifest đã đăng ký của dự án; bản nháp chỉ lấy các PR có trong manifest đó |
| Con người kiểm tra & rà soát | `DRAFT` → `REVIEWED` | `docs_draft:review` (`org_admin`, `maintainer`), không phải tác giả | Nút **Đánh dấu đã rà soát** |
| Đánh dấu đã xuất bản | `REVIEWED` → `PUBLISHED` | `docs_draft:publish` (chỉ `org_admin`; `maintainer` không thấy nút này), không phải tác giả, và bản phát hành đã deploy | Nút **Xuất bản** |

**Chi tiết các trạng thái và nội dung:**

- **Bản nháp (DRAFT):** luôn gắn nhãn `DRAFT — chưa được duyệt` và banner *"DRAFT — chưa được duyệt — Nội dung do AI
  soạn thảo chỉ mang tính tham khảo, cần người rà soát trước khi đánh dấu xuất bản."* AI không có công cụ ghi và không
  thể tự chuyển sang `REVIEWED` hoặc `PUBLISHED`.
- **Đã rà soát (REVIEWED):** sau khi người có quyền `docs_draft:review` đối chiếu 3 phần (**1. Ghi chú phát hành**,
  **2. Câu hỏi thường gặp (FAQ)**, **3. Bảng đối chiếu thay đổi tài liệu người dùng**) và bấm **Đánh dấu đã rà soát**.
- **Đã xuất bản (PUBLISHED):** sau khi `org_admin` bấm **Xuất bản**; trang hiện banner *"Đã đánh dấu xuất bản trong
  Control Center. Thao tác này chỉ cập nhật trạng thái bản ghi, không tự ghi file lên repo hay gọi GitHub."* Bản đã
  xuất bản không sửa được; tài liệu khác của cùng bản phát hành nhận số phiên bản tiếp theo.
- Nếu dữ liệu PR vượt giới hạn ký tự hoặc có PR chưa đồng bộ, trang chi tiết hiện cảnh báo *"Model không nhận đủ dữ liệu
  PR của release (vượt giới hạn ký tự hoặc PR chưa được đồng bộ); hãy đối chiếu bản nháp với danh sách PR trong release
  manifest."*

**Ý nghĩa các thông báo lỗi thường gặp (Tài liệu phát hành):**

| Thông báo trên giao diện | Nguyên nhân | Cách xử lý |
|---|---|---|
| *"Bạn chưa có quyền xem bản nháp tài liệu phát hành trong tổ chức này."* | Tài khoản là `project_member` hoặc không có `docs_draft:read` | Dùng tài khoản `viewer`, `maintainer` hoặc `org_admin` |
| *"Phiên bản phát hành phải có định dạng X.Y.Z (ví dụ 1.2.0)."* | Ô phiên bản không đúng dạng 3 cụm số `X.Y.Z` | Nhập lại đúng định dạng, ví dụ `0.16.0` |
| *"target_sha phải gồm đúng 40 ký tự hex viết thường."* | Chuỗi SHA ngắn/dài hơn 40 ký tự hoặc có ký tự ngoài `0-9`, `a-f` | Dán đầy đủ 40 ký tự commit SHA viết thường |
| *"Tính năng sinh bản nháp tài liệu bằng AI đang tắt trên máy chủ (DOCS_DRAFT_ENABLED=false)."* | Cờ `DOCS_DRAFT_ENABLED` trên máy chủ đang tắt | Liên hệ người vận hành nếu cần bật tính năng |
| *"Tổ chức chưa được cấu hình ngân sách AI (org_budgets), không thể sinh bản nháp tài liệu."* | Org chưa đặt hạn mức ngân sách AI | Nhờ người vận hành cấu hình ngân sách bằng CLI (`budget org set`) |
| *"Ngân sách AI hằng tháng của tổ chức đã vượt hạn mức, không thể sinh bản nháp tài liệu."* / *"Ngân sách tài khoản provider Anthropic đã vượt hạn mức."* / *"Ngân sách hệ thống đã vượt hạn mức."* | Hạn mức ngân sách tháng của org, provider account hoặc hệ thống đã hết | Chờ kỳ ngân sách mới hoặc nhờ người vận hành điều chỉnh hạn mức |
| *"Tài khoản Anthropic của tổ chức đang ở chế độ Hỗ trợ (assisted), không thể gọi API sinh bản nháp tự động."* | Tài khoản Anthropic của org đang ở chế độ Hỗ trợ | `org_admin` chuyển chế độ hoặc dùng tài khoản Anthropic chế độ API (cần passkey) |
| *"Tài khoản provider Anthropic không khả dụng hoặc chưa được duyệt."* / *"Chưa cấu hình API key Anthropic hợp lệ cho tổ chức."* | Org chưa có tài khoản Anthropic được duyệt giấy phép hoặc chưa đặt API key | Vào **Tài khoản provider** (mục 4.8) duyệt giấy phép và đặt API key |
| *"Chưa cấu hình đơn giá cho model sinh bản nháp trên máy chủ (model_pricing_missing)."* / *"Lỗi kết nối tới Claude API khi sinh bản nháp. Vui lòng thử lại sau."* | Máy chủ thiếu bảng giá model hoặc mất kết nối tới Claude API | Báo người vận hành kiểm tra cấu hình hoặc thử lại sau |
| *"Model AI đã từ chối sinh nội dung cho yêu cầu này."* / *"Đầu ra vượt quá giới hạn max_tokens khi sinh bản nháp."* / *"Đầu ra từ model AI không đúng định dạng yêu cầu."* | Model từ chối, nội dung quá dài vượt `DOCS_DRAFT_MAX_TOKENS`, hoặc JSON trả về sai cấu trúc | Kiểm tra lại dữ liệu PR trong release hoặc báo người vận hành điều chỉnh giới hạn token |
| *"Chưa có release manifest nào được đăng ký cho phiên bản và target SHA này trong dự án…"* | Phiên bản/SHA nhập sai hoặc manifest của bản phát hành chưa được đăng ký | Kiểm tra lại hai giá trị, hoặc nhờ người vận hành đăng ký manifest bằng CLI (`release manifest create`) |
| *"Phiên bản hoặc target SHA không khớp với release manifest đã chọn."* / *"Release manifest này không có danh sách pull request hợp lệ nên không thể sinh bản nháp."* | Yêu cầu gửi digest của bản phát hành khác, hoặc manifest có danh sách PR rỗng/không hợp lệ | Dùng đúng phiên bản và SHA của manifest; nhờ người vận hành đăng ký manifest có đủ danh sách PR |
| *"Chưa có pull request đã merge nào của release này trong dữ liệu đồng bộ…"* | Dự án liên kết sai repository hoặc GitHub chưa đồng bộ | Kiểm tra repository đã liên kết và lần đồng bộ GitHub gần nhất rồi thử lại |
| *"Bạn là tác giả của tài liệu này nên không được tự rà soát…"* / *"…không được tự xuất bản…"* | Bạn đã sinh hoặc sửa tài liệu này | Nhờ người khác có quyền rà soát, hoặc `org_admin` khác xuất bản |
| *"Nội dung tài liệu đã thay đổi so với bản bạn đang xem…"* | Có người sửa nội dung trong lúc bạn đọc | Tải lại trang, đọc lại rồi rà soát |
| *"Lượt rà soát không gắn với nội dung hiện tại…"* | Bản ghi được rà soát trước khi có digest, hoặc nội dung đã đổi | Nhờ một người không phải tác giả rà soát lại |
| *"Không tìm thấy release manifest khớp phiên bản và target SHA của tài liệu…"* | Manifest của bản phát hành chưa được đăng ký | Nhờ người vận hành đăng ký manifest bằng CLI (`release manifest create`) |
| *"Chưa thể xuất bản: hệ thống chưa có bằng chứng bản phát hành này đã được triển khai lên production."* | Chưa có bản ghi nào chứng minh việc deploy | Chờ Owner chọn nguồn bằng chứng; lượt duyệt production không thay thế được |
| *"Bản nháp này đã được đánh dấu đã rà soát trước đó."* / *"Cần đánh dấu đã rà soát (REVIEWED) trước khi xuất bản."* / *"Bản nháp này đã được xuất bản trước đó."* | Trạng thái bản nháp đã thay đổi trước khi bạn bấm nút hoặc chưa qua bước `REVIEWED` | Tải lại trang để cập nhật trạng thái hiện tại trước khi thao tác |

---

## 5. Release và approval (chỉ hiển thị)

### 5.1 Duyệt release — Approval Center (`/approvals`)

- **Quyền:** `approval:read` (org_admin, maintainer, viewer).
- **Hiển thị:**
  - Banner: *"Chỉ hiển thị. Quyết định được thực hiện bằng comment /approve-* trên PR."*
  - **Release chờ duyệt** và lịch sử biên nhận approval (link tới comment trên PR khi có).
  - Ba phần chỉ đọc: **Release train** (14 ngày gần nhất), **Hotfix đang mở**, **Hạn hiệu lực approval**.
  - Với release chờ duyệt: nút **sao chép lệnh duyệt** (chuỗi `/approve-…` kèm digest) và link **Duyệt trên GitHub**
    mở PR manifest. Người duyệt dán lệnh thành comment trên PR; Control Center **không** ghi quyết định.
  - Link sang **Lịch release** và (với org_admin) **Trình duyệt audit & xuất biên nhận**.
- **Lưu ý:** link PR/comment chỉ hiện khi máy chủ đã cấu hình repo chứa PR manifest (`APPROVAL_REPO`); trạng thái cấu
  hình trên môi trường thật `UNVERIFIED`. Deploy vẫn phải qua gate kiểm tra lúc deploy, không dựa vào màn hình này.

### 5.2 Lịch release (`/releases/calendar`)

- **Quyền:** `approval:read`.
- **Hiển thị:** lưới tháng (giờ `Asia/Ho_Chi_Minh`) các release train, manifest, approval, hotfix; nút quay về tháng hiện
  tại. Không có nút duyệt.

---

## 6. Hỗ trợ khách hàng (CSKH)

AI chỉ **gợi ý**; mức độ nghiêm trọng, phản hồi gửi người dùng và duyệt tài liệu KB do người quyết định.

| Màn hình | Đường dẫn | Quyền | Nội dung chính |
|---|---|---|---|
| Danh sách sản phẩm hỗ trợ | `/support` | `support_product:read` (org_admin, maintainer, viewer) | Sản phẩm hỗ trợ của org, số môi trường, trạng thái; org_admin thấy thêm mục "Dự án chưa có sản phẩm hỗ trợ" |
| Chi tiết sản phẩm | `/support/:slug` | đọc `support_product:read`; cấu hình `support_product:write` (org_admin) | Môi trường (`allowed_origins`, `publishable_key_id`, trạng thái secret "Đã cấu hình"/"Chưa cấu hình"), release theo môi trường; org_admin tạo/sửa/lưu trữ sản phẩm, thêm/sửa/xoá môi trường, đăng ký release |
| Tài liệu KB | `/support/:slug/kb` | đọc `support_product:read`; ghi `support_product:write` | Tài liệu mới nhất theo `doc_key`, lọc trạng thái, xem nội dung văn bản thuần, xem trước tra cứu; org_admin tạo bản nháp, **Duyệt**, **Lưu trữ** (có xác nhận) |
| Đề xuất sửa KB | `/support/:slug/kb/proposals` | xem `support_kb_proposal:read` (org_admin, maintainer); duyệt `support_kb_proposal:review` (org_admin) | Danh sách đề xuất theo trạng thái; **Duyệt đề xuất** / **Từ chối**. Không tự duyệt hay tự từ chối đề xuất của chính mình (nguyên tắc bốn mắt) |
| Ticket | `/support/:slug/tickets` | `support_ticket:read` (org_admin, maintainer) | Lọc trạng thái, phân trang, xem cột **SLA** và **Hotfix** |
| Chi tiết ticket | `/support/:slug/tickets/:ticketId` | `support_ticket:read`; thao tác đổi trạng thái, chốt SEV, gắn hotfix, xác nhận đã sửa, soạn gợi ý trả lời AI cần `task:write`; tạo đề xuất KB cần `support_kb_proposal:create` | Mô tả và evidence đã che PII, đổi trạng thái (`open`/`triaged`/`closed`), khối **SLA**, khối **Hotfix**, gợi ý xử lý, chốt SEV, bản nháp phản hồi `vi`/`en`, khối **Gợi ý trả lời từ tài liệu** (khi bật), khối **Xác nhận đã sửa**, tạo đề xuất sửa KB, bằng chứng ngoài (mục 6.1–6.2) |
| Widget chat nhúng | `/embed` | Công khai, giới hạn theo `publishable_key_id` + `allowed_origins` | Khung chat CSKH nhúng vào sản phẩm qua `iframe` |

Lưu ý:

- Secret xác minh danh tính (`identity_verification_secret_ref`) chỉ nhập dạng tham chiếu (`env:…` / `file:…`), không
  nhập giá trị secret; ô nhập luôn để trống, để trống nghĩa là giữ nguyên.
- Mã tenant và mã người dùng cuối chỉ hiển thị 8 ký tự đầu kèm `…`.
- `viewer` không xem được ticket vì ticket có thể chứa dữ liệu của người dùng cuối.
- Gateway CSKH tắt mặc định (`SUPPORT_GATEWAY_ENABLED`); trạng thái bật trên môi trường thật `UNVERIFIED`.

### 6.1 Bằng chứng ngoài: Sentry và link PostHog (P8-06)

Tính năng **tắt mặc định**. Chỉ hoạt động khi máy chủ đặt `SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true`; khi tắt, trang
hiển thị banner "chưa bật trên máy chủ" và không có form hay nút nào. Trạng thái bật trên production: `UNVERIFIED`
(điều kiện bật xem [SUPPORT_EVIDENCE_CONNECTORS.md](../operations/SUPPORT_EVIDENCE_CONNECTORS.md)).

**Cấu hình connector theo môi trường** (`/support/:slug`, mục **Connector Sentry**):

- Ai xem: mọi người có `support_product:read` (org_admin, maintainer, viewer) xem trạng thái bật/tắt, API Base URL,
  Org Slug, Project Ref, Sentry Environment và tham chiếu secret của từng môi trường.
- Ai sửa: chỉ org_admin (`support_product:write`), khi sản phẩm chưa lưu trữ.
- API Base URL chỉ nhận `https://sentry.io`. Project Ref là ID số của project trên Sentry. Sentry Environment để trống
  nghĩa là không lọc theo môi trường.
- Ô token chỉ nhận **tham chiếu** `env:AIDEV_SECRET_SUPPORT_<NAME>` hoặc `file:/run/secrets/support-<name>`, **không
  bao giờ** nhập token. Dán giá trị giống token sẽ bị từ chối và ghi audit (không ghi giá trị). Ô này luôn để trống,
  phải nhập lại tham chiếu mỗi lần lưu.

**Lấy bằng chứng cho ticket** (`/support/:slug/tickets/:ticketId`, khối **Bằng chứng ngoài**):

- Nút **Lấy bằng chứng** chỉ hiện khi đủ 4 điều kiện: tính năng đã bật trên máy chủ, có `support_ticket:read`, có
  `task:write` (org_admin, maintainer), và ticket có chấp thuận gửi bằng chứng (`evidence_consent`). Thiếu chấp thuận
  thì khối ghi "Ticket chưa có chấp thuận gửi bằng chứng".
- Hệ thống lấy sự kiện theo `sentry_event_id` trong evidence của ticket, dùng connector của đúng môi trường ticket.
  Môi trường chưa cấu hình hoặc connector đang tắt sẽ báo lỗi.
- Kết quả hiển thị trạng thái (`linked`, `scope_mismatch`, `not_found`, `failed`) kèm thông báo lỗi tiếng Việt, thời
  điểm lấy, **tóm tắt dạng văn bản thuần** (tiêu đề sự kiện đã che PII) và metadata đã che PII. Hệ thống không lưu
  stacktrace hay thông tin người dùng của sự kiện.
- Sự kiện không thuộc đúng project/môi trường đã cấu hình → `scope_mismatch`, không lưu tóm tắt và link.
- Link "Xem chi tiết trên Sentry" chỉ hiện khi là `https://`; link khác bị chặn và ghi "Liên kết ngoài bị chặn".

**Gắn link PostHog** (P8-06D, gắn thủ công; cùng khối **Bằng chứng ngoài**, cùng 4 điều kiện như nút **Lấy bằng chứng**):

- Không cần cấu hình connector hay secret và **không gọi API PostHog**. Nhân sự dán **Link replay PostHog** (chỉ chấp
  nhận `https://us.posthog.com` hoặc `https://eu.posthog.com`, không chứa userinfo/port, tối đa 2048 ký tự) kèm
  **PostHog Session ID** (`[A-Za-z0-9_-]{1,128}`).
- Link được lưu với trạng thái `linked` (`metadata_redacted: { source: "user_pasted" }`) và mở bằng
  `rel="noopener noreferrer"`. Control Center không tự kiểm tra nội dung replay.

### 6.2 Xử lý ticket: trạng thái, SLA, hotfix, xác nhận đã sửa và gợi ý trả lời từ KB

Tất cả các thao tác ghi dưới đây trên `/support/:slug/tickets/:ticketId` yêu cầu quyền `support_ticket:read` + `task:write` (`org_admin` hoặc `maintainer`, có quyền ghi trên dự án của ticket). `viewer` và `project_member` không xem được ticket.

- **Đổi trạng thái, đóng và mở lại ticket (`TICKET-STATUS-1`):**
  - Chuyển đổi hợp lệ: `Mở (open)` ↔ `Đã phân loại (triaged)` → `Đã đóng (closed)`, và `Đã đóng (closed)` → **Mở lại ticket** (`open`).
  - Luôn phải nhập **Lý do chuyển trạng thái** (5–500 ký tự, không ghi dữ liệu cá nhân). Bấm **Đóng ticket** hiện hộp thoại **Xác nhận đóng ticket** (ticket đã đóng có thể bị xoá sau thời hạn lưu trữ nếu job retention bật, và có thể mở lại trước đó).
  - Nếu ticket vừa bị người khác đổi trạng thái trước đó, hệ thống báo xung đột (`409`) kèm nút **Tải lại trang**.
- **Theo dõi SLA (`TICKET-SLA-1`):**
  - Hiển thị chỉ đọc trên `/support/:slug/tickets` và khối **SLA** ở chi tiết ticket (không tự gửi thông báo hay tự mở hotfix).
  - Khi chưa có SEV do **người** chốt, hệ thống hiện `Chưa có SEV nên chưa tính SLA` (không dùng SEV gợi ý).
  - Sau khi chốt SEV (`SEV1`: phản hồi đầu 15 phút / cập nhật 30 phút; `SEV2`: 60 / 120 phút; `SEV3`: 240 / 1440 phút; `SEV4`: 1440 / 4320 phút), đồng hồ tính liên tục **24/7** và hiển thị theo giờ `Asia/Ho_Chi_Minh`: `Đúng hạn`, `Sắp đến hạn` (còn ≤ 25% thời gian mục tiêu), `Quá hạn`, hoặc `Đã dừng (đã đóng)` khi đóng ticket. Chỉ các lần duyệt gửi qua khối **Bản nháp phản hồi cho người dùng** (**Gửi vào widget**) mới được tính là phản hồi SLA.
- **Gắn hotfix cho ticket SEV1/SEV2 (`TICKET-HOTFIX-1`):**
  - Khối **Hotfix** cho phép gắn ticket chưa đóng (thuộc một dự án, có SEV do **người** chốt mới nhất là `SEV1` hoặc `SEV2`) với một hotfix đã được operator mở sẵn trong cùng dự án (không ở trạng thái `CANCELLED`) bằng mã sự cố `INC-YYYYMMDD-NNN`.
  - Bấm **Gắn hotfix** để liên kết, hoặc **Gỡ liên kết** (có hộp thoại xác nhận). Mỗi ticket gắn tối đa một hotfix; gắn ticket không mở, không đổi trạng thái và không duyệt hotfix.
- **Xác nhận đã sửa sau deploy (`TICKET-FIXED-1`, `STACK-FIX-1`):**
  - Chỉ áp dụng cho ticket loại **Lỗi (bug)** tại khối **Xác nhận đã sửa**.
  - Nếu chưa có bản ghi deploy (`deployment_records` từ chế độ gate) khớp môi trường ticket, hệ thống hiện *"Chưa có bản ghi deploy cho phiên bản nào của môi trường này."* và khoá báo `"đã sửa"`.
  - Khi có phiên bản đủ điều kiện: chọn **Phiên bản đã deploy** và **Cách kiểm tra** (`UAT (uat)`, `Smoke test (smoke)`, `Người dùng xác nhận (user_confirmed)`), bấm **Xác nhận đã sửa** → xác nhận trong hộp thoại; hoặc ghi nhận **Chưa sửa xong** (tuỳ chọn ghi chú ≤ 500 ký tự).
  - Xác nhận `"đã sửa"` **chỉ mở khoá** loại thông báo `fixed` trong khối **Bản nháp phản hồi cho người dùng** (không tự gửi tin cho khách, không tự đóng ticket). Xác nhận tự mất hiệu lực nếu ghi nhận **Chưa sửa xong**, **Mở lại ticket**, bản deploy bị rút lại (`withdrawn`), hoặc có bản deploy mới hơn nhưng là phiên bản cũ hơn (`older_release_deployed`).
- **Gợi ý trả lời từ tài liệu KB bằng AI (`P8-03B`):**
  - Tính năng **tắt mặc định** (`SUPPORT_ANSWER_ENABLED=false`); khi tắt, khối **Gợi ý trả lời từ tài liệu** không hiển thị trên chi tiết ticket.
  - Khi được bật (và org có ngân sách `org_budgets` + tài khoản Anthropic `usage_mode='api'` đã duyệt): nhập **Câu hỏi tra cứu**, chọn ngôn ngữ (`Tiếng Việt (vi)` hoặc `English (en)`), bấm **Soạn gợi ý**.
  - Hệ thống chỉ gửi câu hỏi đã che PII và tối đa 5 đoạn KB `approved` (không gửi mô tả ticket, evidence hay định danh khách). Kết quả trả văn bản thuần kèm **Nguồn tài liệu đã trích dẫn** (`doc_key`, `revision`, `content_sha256`) và nút **Sao chép**, hoặc báo không có nguồn phù hợp. Luôn có cảnh báo *"Gợi ý do AI soạn, cần người kiểm tra trước khi gửi. Hệ thống không tự gửi."*

---

## 7. Quản trị nền tảng (`/platform/orgs`)

- **Quyền:** platform admin (`platform:org:read`, `platform:org:write`).
- **Thao tác:** **Tạo tổ chức** (slug không đổi được về sau), đổi tên, **Lưu trữ** (có xác nhận; thành viên mất truy cập
  cho tới khi khôi phục, dữ liệu giữ nguyên), **Khôi phục**. Không có chức năng xoá hẳn org.
- **Lưu ý:** platform admin chỉ thấy slug, tên, thời điểm của org; không thấy thành viên hay dữ liệu bên trong.

---

## 8. Câu hỏi thường gặp ngắn

| Câu hỏi | Trả lời |
|---|---|
| Đăng nhập được nhưng không thấy menu nào? | Bạn chưa có vai trò trong org nào. Liên hệ org_admin hoặc người vận hành để được gán vai trò. |
| Sao tôi không thấy nút duyệt release? | Theo thiết kế: duyệt release là comment `/approve-*` trên PR manifest. Control Center chỉ hiển thị và dẫn link. |
| Tôi nhập nhầm API key, xem lại được không? | Không. Key không bao giờ hiển thị lại; org_admin thay key mới (cần passkey). |
| Nút Giao việc bị khoá? | Với worker `remote_coding`, hợp đồng task phải ở trạng thái `Đã duyệt`. Kiểm tra cả quyền `dispatch:execute`. |
| Lệnh tool của agent tự bị từ chối? | Quá 30 phút không có người quyết định thì lệnh bị coi như từ chối. |
| Muốn đổi hạn mức ngân sách? | Màn hình Ngân sách chỉ đọc; nhờ người vận hành đặt bằng CLI `budget org set`. |

FAQ đầy đủ hơn ở trang `/guide` trong ứng dụng. Ghi chú thay đổi theo từng release dùng
[RELEASE_FAQ_TEMPLATE.md](../templates/RELEASE_FAQ_TEMPLATE.md) và
[USER_DOC_CHANGE_TEMPLATE.md](../templates/USER_DOC_CHANGE_TEMPLATE.md).

---

## Owner cần kiểm tra

- Mô tả quyền ở mỗi màn hình khớp với RBAC_MATRIX đã ký; mục platform admin vẫn `REQUIRES_OWNER_APPROVAL` theo RBAC_MATRIX.
- Các điểm `UNVERIFIED`: cấu hình `APPROVAL_REPO`, `SUPPORT_GATEWAY_ENABLED`, `SUPPORT_EVIDENCE_CONNECTORS_ENABLED`, `SUPPORT_ANSWER_ENABLED`, `DOCS_DRAFT_ENABLED` và `AUDIT_SEAL_ENABLED` trên môi trường thật.
- Tài liệu này mô tả code tới nhánh hiện tại ngày 01/01/2027; cập nhật mỗi release theo USER_DOC_CHANGE_TEMPLATE.
