# Hướng dẫn sử dụng AI Dev Team Control Center (P9-02B)

> Ngày: 28/12/2026 · Trạng thái: `DRAFT — chờ người review`.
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
| Thành viên dự án | `/projects/:slug/members` | `project:assign` (org_admin) | Giao/gỡ quyền `read`/`write` của `project_member` trên dự án |

Ghi chú tab GitHub: nếu webhook đang tắt, repo mới được cấp quyền cho GitHub App không tự hiện; bấm
**Đồng bộ từ GitHub** sau khi cấp quyền.

### 4.3 Task: Kanban, chi tiết, hợp đồng

- **Kanban** (`/projects/:slug/tasks`): tạo task; kéo thả thẻ giữa các cột. Chuyển trạng thái không hợp lệ (theo
  `docs/architecture/STATE_MACHINES.md`) sẽ được hoàn tác kèm thông báo.
- **Chi tiết task** (`/projects/:slug/tasks/:number`): mô tả, phụ thuộc, PR và review liên quan, khối
  **Giao việc cho agent** 3 bước (chọn worker → kiểm tra → giao việc). Với worker `remote_coding`, nút giao việc bị
  **khoá** cho tới khi hợp đồng task ở trạng thái `Đã duyệt`; worker `mock` không bị khoá. Giao việc cần
  `dispatch:execute`.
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
- **Chi tiết** (`/runs/:id`): trạng thái, log dạng văn bản đã che thông tin nhạy cảm, khối **Kết quả & việc tiếp
  theo**, nút làm mới, nút huỷ (khi được phép).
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
  lưu trữ), sửa, lưu trữ; nút **Hiện cả mục đã lưu trữ**.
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
- **Thao tác:** **Gán vai trò** cho thành viên bằng GitHub User ID; **Gỡ** từng vai trò. Người được gán phải có trong
  allowlist đăng nhập; nếu chưa có, API từ chối (`user_not_allowlisted`).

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
| Ticket | `/support/:slug/tickets` | `support_ticket:read` (org_admin, maintainer) | Lọc trạng thái, phân trang |
| Chi tiết ticket | `/support/:slug/tickets/:ticketId` | `support_ticket:read`; ghi quyết định mức độ cần `task:write`; tạo đề xuất KB cần `support_kb_proposal:create` | Mô tả và evidence đã che PII, gợi ý xử lý (chỉ đọc), quyết định mức độ nghiêm trọng, bản nháp phản hồi `vi`/`en`, tạo đề xuất sửa KB, bằng chứng ngoài từ Sentry / link PostHog (mục 6.1) |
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

---

### 4.x Chế độ chạy assisted (người dùng tự chạy trên máy cá nhân — MO-16C)

Khi không dùng worker/API tự động trên server, thành viên có quyền `dispatch:execute` (`org_admin`, `maintainer`, hoặc `project_member` được gán quyền ghi) có thể giao task ở trạng thái `TODO` hoặc `IN_PROGRESS` theo chế độ **assisted**:

1. Tại trang chi tiết task (`/projects/:slug/tasks/:number`), chọn công cụ local (`Claude Code CLI`, `Codex CLI`, hoặc `Antigravity (agy)`) và bấm **Giao chế độ assisted**. Server không gọi LLM API, không spawn tiến trình CLI và không ghi `provider_usage`.
2. Trên trang lượt chạy (`/runs/:id`), sao chép **Task brief an toàn** (tiêu đề, mô tả, acceptance criteria đã lọc secret/PII bằng `redactDeep`, kèm nhắc nhở O-06/O-10: chỉ dùng mã nguồn repo được PACE duyệt, không đăng nhập subscription trên server, không đưa secret/dữ liệu khách hàng).
3. Thực hiện thay đổi trên máy cá nhân, đẩy code lên nhánh `ai/*` và mở Pull Request trên GitHub repo gắn với dự án.
4. Dán link PR (`https://github.com/<owner>/<repo>/pull/<n>`) vào ô **Gắn link PR** trên trang lượt chạy. Hệ thống kiểm tra đúng repo gắn với dự án (từ chối và ghi audit `run.assisted_pr_rejected` nếu sai repo hoặc sai định dạng), chuyển lượt chạy sang `SUCCEEDED` và chuyển task sang `IN_REVIEW` (nếu đang `IN_PROGRESS`).

---

### 4.y Bản nháp tài liệu phát hành bằng AI (P9-01)

Tại mỗi dự án, tab **Tài liệu phát hành** (`/projects/:slug/docs-drafts`) hỗ trợ soạn bản nháp release notes, FAQ và bảng đối chiếu tài liệu người dùng theo quy trình 3 bước `DRAFT` → `REVIEWED` → `PUBLISHED`:

- **Tắt mặc định (`DOCS_DRAFT_ENABLED=false`):** Khi cờ trên máy chủ đang tắt, thao tác sinh bản nháp bị từ chối (fail closed) và không tiêu tốn ngân sách API của tổ chức.
- **Chỉ sinh `DRAFT`:** Khi cờ được bật, `org_admin` và `maintainer` (`docs_draft:generate`) nhập `releaseVersion` và `targetSha` rồi bấm **Sinh bản nháp**. Hệ thống chỉ dùng dữ liệu PR đã đồng bộ trong org/project, kiểm tra ngân sách 3 tầng và tạo bản ghi ở trạng thái `DRAFT` kèm banner **DRAFT — chưa được duyệt** (không có tool use, không tự rà soát hay xuất bản).
- **Con người rà soát và xuất bản:**
  - `org_admin` và `maintainer` (`docs_draft:review`) kiểm tra nội dung rồi bấm **Đánh dấu đã rà soát** (`DRAFT` → `REVIEWED`).
  - Chỉ `org_admin` (`docs_draft:publish`) mới có quyền bấm **Xuất bản** (`REVIEWED` → `PUBLISHED`). Trạng thái `PUBLISHED` chỉ đánh dấu bản ghi trong Control Center, không tự ghi file lên repo hay gọi GitHub.
  - `viewer` (`docs_draft:read`) chỉ xem danh sách và chi tiết bản nháp.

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
- Các điểm `UNVERIFIED`: cấu hình `APPROVAL_REPO` và `SUPPORT_GATEWAY_ENABLED` trên môi trường thật.
- Tài liệu này mô tả code tại `origin/main` ngày 28/12/2026; cập nhật mỗi release theo USER_DOC_CHANGE_TEMPLATE.
