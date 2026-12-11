# Hướng dẫn giao diện & Responsive UI (`UX-02` — Design System v2)

> Tài liệu quy ước thiết kế giao diện thuần CSS cho **AI Dev Team Control Center** (`apps/web`).
> Không dùng thư viện CSS/icon ngoài, không dùng inline style tĩnh (`style={{…}}`).
> Icon sử dụng bộ SVG inline tự vẽ trong `apps/web/app/components/icons.tsx`.

---

## 1. Design Tokens v2 (`apps/web/app/globals.css`)

### 1.1 Bảng màu tối giản (Slate + Indigo) & Dark Mode (WCAG AA ≥ 4.5:1)
Tất cả cặp màu chữ/nền chính được kiểm tra tự động bằng công thức độ tương phản WCAG 2.1 trong `apps/web/app/theme-contrast.test.ts` cho cả chế độ sáng (`:root`) và tối (`@media (prefers-color-scheme: dark)`).

| Token | Light | Dark | Mục đích |
|---|---|---|---|
| `--bg-page` | `#f8fafc` | `#0b0f19` | Nền trang chính |
| `--bg-surface` | `#f1f5f9` | `#111827` | Nền sidebar, thead bảng |
| `--bg-elevated` | `#ffffff` | `#1e293b` | Header, card, bảng, ngăn chi tiết, modal, bottom nav |
| `--bg-subtle` | `#e2e8f0` | `#1f2937` | Khối code, nền phụ, skeleton |
| `--bg-active` | `#e0e7ff` | `#1e1b4b` | Mục nav đang chọn (`aria-current="page"`) |
| `--text-primary` | `#0f172a` | `#f8fafc` | Chữ chính |
| `--text-muted` | `#475569` | `#94a3b8` | Chú thích, nhãn phụ |
| `--link-color` | `#4338ca` | `#a5b4fc` | Liên kết & màu nhấn |
| `--btn-primary-bg` / `--btn-primary-text` | `#4338ca` / `#ffffff` | `#4f46e5` / `#ffffff` | Nút hành động chính |
| `--btn-secondary-bg` / `--btn-secondary-text` | `#ffffff` / `#0f172a` | `#1e293b` / `#f8fafc` | Nút phụ |
| `--btn-danger-bg` / `--btn-danger-text` | `#dc2626` / `#ffffff` | `#b91c1c` / `#ffffff` | Nút hành động nguy hiểm |
| `--status-success-bg` / `--status-success-text` | `#dcfce7` / `#166534` | `#052e16` / `#86efac` | Trạng thái đạt / đang chạy |
| `--status-warning-bg` / `--status-warning-text` | `#fef3c7` / `#854d0e` | `#422006` / `#fde047` | Cảnh báo / chờ / ước tính |
| `--status-danger-bg` / `--status-danger-text` | `#fee2e2` / `#991b1b` | `#450a0a` / `#fca5a5` | Lỗi / bị chặn / ngoại tuyến |
| `--status-info-bg` / `--status-info-text` | `#e0e7ff` / `#3730a3` | `#1e1b4b` / `#a5b4fc` | Thông tin / queued |
| `--status-neutral-bg` / `--status-neutral-text` | `#f1f5f9` / `#334155` | `#1e293b` / `#cbd5e1` | Trung tính / đã tắt |

### 1.2 Thang khoảng cách (bội số 4px)
- `--space-1`: `0.25rem` (4px)
- `--space-2`: `0.5rem` (8px)
- `--space-3`: `0.75rem` (12px)
- `--space-4`: `1rem` (16px)
- `--space-5`: `1.25rem` (20px)
- `--space-6`: `1.5rem` (24px)
- `--space-8`: `2rem` (32px)

### 1.3 Typography, Bo góc, Bóng, Z-index
- **Typography:** system font stack (`ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, …`), thang cỡ chữ `12 / 14 / 16 / 20 / 24 / 30` (`--text-xs` đến `--text-2xl`), `line-height: 1.5`. Tiêu đề co giãn bằng `clamp()` (`h1`, `h2`, `h3`). Số liệu dùng `font-variant-numeric: tabular-nums` (qua `.tabular-nums`, `.kpi-value`, bảng, `<time>`, `<code>`).
- **Bo góc:** `--radius-sm` (6px), `--radius-md` (8px), `--radius-lg` (12px), `--radius-pill` (999px).
- **Bóng:** `--shadow-sm`, `--shadow-md`, `--shadow-drawer`.
- **Z-index:** `--z-sticky` (20), `--z-bottom-nav` (30), `--z-backdrop` (900), `--z-drawer` (950), `--z-modal` (1000), `--z-skip` (1100).
- **Giảm chuyển động:** `@media (prefers-reduced-motion: reduce)` tắt animation/transition (kể cả drawer slide và skeleton pulse). Animation chỉ dùng `transform` và `opacity`.

---

## 2. Hệ thống Class & Thành Phần Tái Sử Dụng (`ui.tsx`, `icons.tsx`)

- **Bố cục:** `.stack`, `.stack-sm`, `.stack-lg`, `.cluster`, `.cluster-sm`, `.cluster-between`, `.grid`, `.section-block`, `.section-top`.
- **Tiêu đề trang & Trạng thái trống:** `.page-header` (`<PageHeader />`), `.kpi-card` (`.kpi-label`, `.kpi-value`, `.kpi-meta`), `.empty-state` (`<EmptyState />`), `.toolbar`.
- **Khối & thẻ:** `.card` (bo góc 12px, padding 20px), `.card-compact`, `.card-subtle`, `.code-block`, `.pre-wrap`, `.tabs` / `.tabs-nav`, `.pagination-nav`.
- **Nút & form:** `.btn`, `.btn-primary`, `.btn-secondary`, `.btn-ghost`, `.btn-danger`, `.btn-sm`, `.btn-link` (cao ≥ 40px trên desktop, ≥ 44px trên mobile), `.input`, `.select`, `.textarea`, `.field`, `.check-label`, `.form-inline`, `.form-inline-compact`, `.input-sm`, `.input-md`, `.input-mono`.
- **Trạng thái & thông báo:** `.badge` (pill), `.badge-success`, `.badge-warning`, `.badge-danger`, `.badge-info`, `.badge-neutral`, `.banner-warning`, `.banner-danger`, `.banner-info`, `.alert-error`, `.alert-success`, `.muted`.
- **Bảng:** `.table-wrap` (bởi component `TableWrap` trong `apps/web/app/components/ui.tsx`).
- **Kanban & Drawer:** `.kanban-board`, `.kanban-col`, `.kanban-card`, `.task-drawer`.
- **Skeleton tải trang:** `.skeleton`, `.skeleton-line`, `.skeleton-title`, `.skeleton-card`, `.skeleton-table` (qua `PageSkeleton` trong `apps/web/app/components/ui.tsx`).

**Quy tắc inline style:** Tuyệt đối không dùng `style={{…}}` cho style tĩnh; chỉ cho phép giá trị động tính lúc chạy (vd chiều rộng thanh tiến độ). Kiểm tra tự động bằng `apps/web/app/inline-styles.test.ts` (yêu cầu `<= 15`).

---

## 3. Breakpoint & Shell Responsive (`shell-client.tsx`)

| Breakpoint | Bố cục Sidebar / Nav | Hành vi |
|---|---|---|
| `>= 1024px` (Desktop) | Sidebar cố định bên trái (`248px`, sticky) | Hiển thị icon + nhãn, nhóm 6 khu vực (Tổng quan · Công việc · Agent & Worker · Release & Duyệt · Hỗ trợ KH · Quản trị), ẩn nút `☰` và bottom nav |
| `768px – 1023px` (Tablet) | Sidebar thu gọn chỉ icon (`68px`) | Có tooltip (`title`) và `aria-label`, bấm nút mở rộng (`data-testid="tablet-nav-expand"`) để mở rộng `240px` |
| `< 768px` (Mobile) | **Bottom Navigation** + Drawer | Bottom nav (`data-testid="mobile-bottom-nav"`) gồm 4 mục chính lọc theo quyền (Tổng quan, Task, Duyệt, Hỗ trợ) + nút "Thêm" mở drawer `#app-sidebar-nav`; tôn trọng `env(safe-area-inset-bottom)` và chừa padding đáy cho `.app-main-content`; drawer hỗ trợ focus trap, `Esc` và trả focus |

---

## 4. Quy tắc Bảng, Form & Kanban trên Mobile

### 4.1 Bảng (`.table-wrap` / `<TableWrap>`)
- Mọi `<table>` **bắt buộc** bọc trong `<TableWrap label="...">` render `<div className="table-wrap" tabIndex={0} role="region" aria-label="...">`.
- Bảng cuộn ngang bên trong `.table-wrap` (`overflow-x: auto`); trang không bao giờ tràn ngang (`scrollWidth <= innerWidth`).
- Các cột định danh/tên/trạng thái quan trọng đặt trước.

### 4.2 Form & Nút trên Mobile (`< 768px`)
- Mọi nút, ô nhập liệu, select, textarea, link điều hướng đạt vùng chạm tối thiểu `44×44px` (`min-height: 44px`). Checkbox/radio bọc trong `<label className="check-label">` đủ cao.
- `input`, `select`, `textarea` dùng cỡ chữ `16px` trên mobile để tránh trình duyệt iOS tự động zoom.
- Mọi control đều có `<label>` / `aria-label` rõ ràng; thông báo lỗi gắn `id` + `role="alert"` và nối với control qua `aria-describedby`.

### 4.3 Kanban & Tải trang mượt
- Trên `< 768px`, `.kanban-board` hiển thị các cột rộng `85vw` cuộn ngang với `scroll-snap-type: x mandatory` và `scroll-snap-align: start`. Trên desktop giữ nguyên kéo thả (`draggable` / `onDrop`) và `MoveControl`.
- Ngăn chi tiết task (`.task-drawer`) hiển thị toàn màn hình (`100vw × 100dvh`) trên mobile với nút đóng `.task-drawer-close` đạt tối thiểu `44×44px` và chừa `env(safe-area-inset-bottom)`.
- Các route nhóm chính (`dashboard`, `projects`, `tasks`, `projects/[slug]/tasks`, `runs`, `approvals`, `agents`, `metrics`, `usage`) có `loading.tsx` dùng `PageSkeleton` thuần CSS để phản hồi chuyển trang tức thì mà không gây layout shift.

### 4.4 Bảng responsive trên Mobile (`<TableWrap responsive>`, `UX-03` / `UX-03B`)
- Các trang danh sách (`projects`, `tasks`, `runs`, `agents`, `workers`, `provider-accounts`, `members`, `approvals`, `releases/calendar`, `support`, `kb`, `tickets`) dùng **một** `<TableWrap responsive>` duy nhất cho cả desktop (`>= 768px`) và mobile (`< 768px`).
- Dưới `768px`, `thead` ẩn bằng kỹ thuật visually-hidden để giữ ngữ nghĩa, mỗi `tr` hiển thị thành một card, và mỗi `td` hiện nhãn cột qua `td[data-label]:not([data-label=""])::before { content: attr(data-label) }`. Cột phụ dùng `.col-secondary` để ẩn trên mobile.
- Tuyệt đối không nhân bản DOM (không render đồng thời bảng desktop và danh sách thẻ mobile) để tránh trùng `data-testid` và link trong DOM.

### 4.5 Toolbar lọc (`FilterToolbar`) & Form dài (`UX-03`)
- `<FilterToolbar>` gom bộ lọc thành một hàng `.toolbar` trên desktop và thu gọn thành nút **"Bộ lọc"** (kèm badge số lượng filter đang bật, vùng chạm ≥ 44px) trên mobile.
- Form trên mobile tự động xếp 1 cột, nhãn phía trên (`.field`), hint (`.field-hint`) và lỗi (`.field-error`) ngay dưới trường; form dài dùng `.sticky-form-actions` để giữ nút chính dính phía trên bottom nav (chừa `env(safe-area-inset-bottom)`).
- Trang chi tiết ticket dùng `.detail-dl` xếp chồng gọn trên mobile và `.code-block-scroll` (`max-height: 22rem; overflow: auto`) cho JSON evidence để không tràn trang.

---

## 5. Dashboard, Breadcrumb, Khối Tạo & Empty State (`UX-04`)

- **Dashboard (`DashboardView`):**
  - Hàng KPI gọn (`kpi-open-tasks`, `kpi-runs-status`, `kpi-pending-approvals`, dự án/agent/worker). Chỉ hiển thị số liệu khi API trả về dữ liệu khác `null` (ẩn KPI khi API trả `null` do thiếu quyền hoặc chưa có).
  - Khối **"Việc cần làm của tôi"** (`dashboard-todo-section`): liên kết sâu tới `/inbox`, `/approvals`, `/tasks`, `/support` tùy theo quyền và dữ liệu API hiện có.
  - Khối **"Hoạt động gần đây"** (`dashboard-recent-activity`): hiển thị `recentRuns` từ `/dashboard`.
- **PageHeader thống nhất & Khối gập tạo mới (`PageWithCreate`):**
  - `<PageHeader>` hỗ trợ `breadcrumbs` (`<nav aria-label="Breadcrumb" className="breadcrumb">`).
  - Các trang có biểu mẫu tạo (`projects`, `agents`, `workers`, `provider-accounts`, `members`, `support/[slug]/kb`, `projects/[slug]/tasks`) dùng khối gập (`PageWithCreate` / nút `Ẩn biểu mẫu` / `Mở biểu mẫu` với `aria-expanded`), mặc định mở để không phá vỡ luồng E2E hiện có.
- **EmptyState có hướng dẫn theo quyền:**
  - Dùng `<EmptyState>` cho trạng thái trống trên mọi trang danh sách (`projects`, `tasks`, `agents`, `workers`, `provider-accounts`, `members`, `support`, `kb`, `tickets`). Chỉ hiển thị mô tả hướng dẫn tạo / CTA khi người dùng có quyền ghi tương ứng.
- **Phản hồi thao tác nhất quán:**
  - Thông báo lỗi dùng `role="alert"` (`.alert-error`); thông báo thành công dùng `role="status"` (`.alert-success`).

## Quy tắc `loading.tsx` và mã 404

- **Không** đặt `loading.tsx` bọc lên route có gọi `notFound()`. Khi có loading boundary, Next.js stream phản hồi với status 200 trước khi trang gọi `notFound()`, nên mã 404 bị mất. Các E2E chống lộ sự tồn tại tài nguyên (`project-github`, `run-control`) sẽ FAIL.
- Trang danh sách cần skeleton mà có route con động thì đặt trang danh sách vào route group: `app/projects/(list)/page.tsx` + `app/projects/(list)/loading.tsx`, tương tự `app/runs/(list)/`. URL không đổi.
- Trong E2E, bỏ qua `<table hidden>`: đó là khung React dùng khi streaming, không phải bảng thật.
