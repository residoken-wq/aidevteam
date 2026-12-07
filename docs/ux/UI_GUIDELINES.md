# Hướng dẫn giao diện & Responsive UI (`UX-01`)

> Tài liệu quy ước thiết kế giao diện thuần CSS cho **AI Dev Team Control Center** (`apps/web`).
> Không dùng thư viện CSS/icon ngoài, không dùng inline style tĩnh (`style={{…}}`).

---

## 1. Design Tokens (`apps/web/app/globals.css`)

### 1.1 Bảng màu & Dark Mode (WCAG AA ≥ 4.5:1)
Tất cả cặp màu chữ/nền chính được kiểm tra tự động bằng công thức độ tương phản WCAG 2.1 trong `apps/web/app/theme-contrast.test.ts` cho cả chế độ sáng (`:root`) và tối (`@media (prefers-color-scheme: dark)`).

| Token | Light | Dark | Mục đích |
|---|---|---|---|
| `--bg-page` | `#ffffff` | `#0d1117` | Nền trang chính |
| `--bg-surface` | `#f6f8fa` | `#161b22` | Nền header, sidebar, thead bảng |
| `--bg-elevated` | `#ffffff` | `#1c2128` | Card, bảng, ngăn chi tiết, modal |
| `--bg-subtle` | `#f3f4f6` | `#21262d` | Khối code, nền phụ, skeleton |
| `--bg-active` | `#e6edf2` | `#263040` | Mục nav đang chọn (`aria-current="page"`) |
| `--text-primary` | `#1f2328` | `#e6edf3` | Chữ chính |
| `--text-muted` | `#57606a` | `#9ca3af` | Chú thích, nhãn phụ |
| `--link-color` | `#0757b8` | `#58a6ff` | Liên kết |
| `--btn-primary-bg` / `--btn-primary-text` | `#0757b8` / `#ffffff` | `#1858c2` / `#ffffff` | Nút hành động chính |
| `--btn-secondary-bg` / `--btn-secondary-text` | `#ffffff` / `#1f2328` | `#21262d` / `#e6edf3` | Nút phụ |
| `--status-success-bg` / `--status-success-text` | `#dafbe1` / `#116329` | `#12261e` / `#56d364` | Trạng thái đạt / đang chạy |
| `--status-warning-bg` / `--status-warning-text` | `#fff8c5` / `#6e4400` | `#2b2111` / `#e3b341` | Cảnh báo / chờ / ước tính |
| `--status-danger-bg` / `--status-danger-text` | `#ffebe9` / `#a40e26` | `#2d1418` / `#ff8e8a` | Lỗi / bị chặn / ngoại tuyến |
| `--status-info-bg` / `--status-info-text` | `#ddf4ff` / `#0550ae` | `#122338` / `#79c0ff` | Thông tin / queued |
| `--status-neutral-bg` / `--status-neutral-text` | `#eaeef2` / `#424a53` | `#262c34` / `#adbac7` | Trung tính / đã tắt |

### 1.2 Thang khoảng cách (bội số 4px)
- `--space-1`: `0.25rem` (4px)
- `--space-2`: `0.5rem` (8px)
- `--space-3`: `0.75rem` (12px)
- `--space-4`: `1rem` (16px)
- `--space-5`: `1.25rem` (20px)
- `--space-6`: `1.5rem` (24px)
- `--space-8`: `2rem` (32px)

### 1.3 Typography, Bo góc, Bóng, Z-index
- **Typography:** cỡ chữ cơ sở `16px` (`1rem`), `line-height: 1.5`. Tiêu đề co giãn bằng `clamp()` (`h1`, `h2`, `h3`). Số liệu dùng `font-variant-numeric: tabular-nums` (qua `.tabular-nums`, bảng, `<time>`, `<code>`).
- **Bo góc:** `--radius-sm` (4px), `--radius-md` (6px), `--radius-lg` (8px), `--radius-pill` (999px).
- **Bóng:** `--shadow-sm`, `--shadow-md`, `--shadow-drawer`.
- **Z-index:** `--z-sticky` (20), `--z-backdrop` (900), `--z-drawer` (950), `--z-modal` (1000), `--z-skip` (1100).
- **Giảm chuyển động:** `@media (prefers-reduced-motion: reduce)` tắt animation/transition (kể cả drawer slide và skeleton pulse). Animation chỉ dùng `transform` và `opacity`.

---

## 2. Hệ thống Class Tái Sử Dụng

- **Bố cục:** `.stack`, `.stack-sm`, `.stack-lg`, `.cluster`, `.cluster-sm`, `.cluster-between`, `.grid`, `.section-block`, `.section-top`.
- **Khối & thẻ:** `.card`, `.card-compact`, `.card-subtle`, `.code-block`, `.pre-wrap`, `.tabs-nav`, `.pagination-nav`.
- **Nút & form:** `.btn`, `.btn-primary`, `.btn-secondary`, `.btn-sm`, `.btn-link`, `.field`, `.check-label`, `.form-inline`, `.form-inline-compact`, `.input-sm`, `.input-md`, `.input-mono`.
- **Trạng thái & thông báo:** `.badge`, `.badge-success`, `.badge-warning`, `.badge-danger`, `.badge-info`, `.badge-neutral`, `.banner-warning`, `.banner-danger`, `.banner-info`, `.alert-error`, `.alert-success`, `.muted`.
- **Bảng:** `.table-wrap` (bởi component `TableWrap` trong `apps/web/app/components/ui.tsx`).
- **Kanban & Drawer:** `.kanban-board`, `.kanban-col`, `.kanban-card`, `.task-drawer`.
- **Skeleton tải trang:** `.skeleton`, `.skeleton-line`, `.skeleton-title`, `.skeleton-card`, `.skeleton-table` (qua `PageSkeleton` trong `apps/web/app/components/ui.tsx`).

**Quy tắc inline style:** Tuyệt đối không dùng `style={{…}}` cho style tĩnh; chỉ cho phép giá trị động tính lúc chạy (vd chiều rộng thanh tiến độ). Kiểm tra tự động bằng `apps/web/app/inline-styles.test.ts` (yêu cầu `<= 15`).

---

## 3. Breakpoint & Shell Responsive (`shell-client.tsx`)

| Breakpoint | Bố cục Sidebar | Hành vi |
|---|---|---|
| `>= 1024px` (Desktop) | Sidebar cố định bên trái (`240px`, sticky) | Luôn hiển thị, ẩn nút `☰` |
| `768px – 1023px` (Tablet) | Sidebar thu gọn (`176px`) | Luôn hiển thị với padding/chữ gọn, ẩn nút `☰` |
| `< 768px` (Mobile) | Drawer ẩn mặc định, mở bằng nút `☰` | Có `aria-expanded` & `aria-controls="app-sidebar-nav"`; đóng bằng `Esc`, click nền ngoài (`.sidebar-backdrop`), nút Đóng, hoặc khi đổi route; focus trap trong drawer & trả focus về nút `☰` khi đóng; khoá cuộn `body` (`body.drawer-open`). |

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
- Trên `< 768px`, `.kanban-board` hiển thị các cột rộng `82vw` cuộn ngang với `scroll-snap-type: x mandatory` và `scroll-snap-align: start`. Trên desktop giữ nguyên kéo thả (`draggable` / `onDrop`) và `MoveControl`.
- Các route nhóm chính (`dashboard`, `projects`, `tasks`, `projects/[slug]/tasks`, `runs`, `approvals`, `agents`, `metrics`, `usage`) có `loading.tsx` dùng `PageSkeleton` thuần CSS để phản hồi chuyển trang tức thì mà không gây layout shift.

## Quy tắc `loading.tsx` và mã 404

- **Không** đặt `loading.tsx` bọc lên route có gọi `notFound()`. Khi có loading boundary, Next.js stream phản hồi với status 200 trước khi trang gọi `notFound()`, nên mã 404 bị mất. Các E2E chống lộ sự tồn tại tài nguyên (`project-github`, `run-control`) sẽ FAIL.
- Trang danh sách cần skeleton mà có route con động thì đặt trang danh sách vào route group: `app/projects/(list)/page.tsx` + `app/projects/(list)/loading.tsx`, tương tự `app/runs/(list)/`. URL không đổi.
- Trong E2E, bỏ qua `<table hidden>`: đó là khung React dùng khi streaming, không phải bảng thật.
