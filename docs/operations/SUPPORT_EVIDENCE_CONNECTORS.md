# Vận hành connector bằng chứng ngoài (P8-06)

> Áp dụng cho `apps/api/src/support/evidence/*` (P8-06C, PR #436), giao diện `/support/:slug` và chi tiết ticket
> (P8-06E, PR #437), schema/migration của P8-06B (PR #431). Thiết kế: [P8-06_EVIDENCE_CONNECTORS.md](../architecture/proposals/P8-06_EVIDENCE_CONNECTORS.md).
> Luồng giao diện: [UX_FLOWS.md](../ux/UX_FLOWS.md) F-12 · hướng dẫn người dùng: [USER_GUIDE.md](../guides/USER_GUIDE.md) §6.1.
> Ngày: 28/12/2026. Trạng thái trên production: **TẮT** (mặc định); bật thật `UNVERIFIED`.

---

## 1. Flag `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` làm gì

- Biến môi trường của service `api`. Chỉ giá trị đúng chuỗi `true` mới bật; thiếu biến hoặc giá trị khác đều là tắt.
- Khi tắt, cả 4 endpoint trả `404` (sau kiểm session/RBAC, trước khi đọc dữ liệu connector/ticket hay gọi mạng):
  - `GET|PUT /support/products/:id/environments/:envId/connectors/sentry` (đọc cần `support_product:read`, ghi cần
    `support_product:write`)
  - `GET|POST /support/products/:id/tickets/:ticketId/evidence-links` (cần `support_ticket:read`; `POST` cần thêm
    `task:write`)
- Giao diện web suy ra trạng thái từ các endpoint này: khi tắt, `/support/:slug` và chi tiết ticket chỉ hiện banner
  "chưa bật trên máy chủ", không có form hay nút.
- Khi bật, api chỉ gọi Sentry khi người dùng bấm **Lấy bằng chứng** trên một ticket đã có `evidence_consent` và
  `evidence.sentry_event_id` hợp lệ, và connector của đúng environment của ticket đang `enabled`. Không có job nền.

Hành vi gọi mạng (theo code `sentry-client.ts`):

| Kiểm soát | Giá trị trong code |
|---|---|
| Origin được phép | Chỉ `https://sentry.io` (`SENTRY_ALLOWED_ORIGINS`); contract `PUT` cũng chỉ nhận đúng giá trị này. Origin vùng khác hoặc self-hosted cần quyết định Owner và sửa code |
| Phương thức | Chỉ `GET` một sự kiện; `redirect: "error"` (chuyển hướng bị chặn) |
| Timeout | Mặc định 8 000 ms, trần 15 000 ms |
| Kích thước phản hồi | Tối đa 256 KiB |
| Dữ liệu giữ lại | Tiêu đề sự kiện đã redact (tối đa 2 000 ký tự) và metadata `eventID`, `groupID`, `projectID`, `platform`, `dateCreated`, `environment`; không giữ stacktrace, user, breadcrumb |
| Kiểm phạm vi | `projectID` phải khớp Project Ref; nếu cấu hình Sentry Environment thì tag `environment` phải khớp — sai thì `scope_mismatch`, không lưu tóm tắt/link |
| Token | Đọc qua `secret_ref` chỉ cho từng request, không lưu, không ghi log |
| Audit | `support_connector.configured`, `support_ticket.evidence_linked`, `support_ticket.evidence_fetch_failed`, `security.secret_like_rejected` — chỉ ID và mã kết quả, không có URL, token, tóm tắt |

---

## 2. Điều kiện trước khi bật trên production

Thiếu một mục → giữ tắt. PostHog (`P8-06D`) chỉ hỗ trợ **gắn link replay do nhân sự dán**: không gọi API PostHog, không
cần secret, vì endpoint lấy một session recording chưa xác minh được trong tài liệu chính thức (KI-028). Link PostHog
dùng chung cờ `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` với Sentry.

1. **Owner xác nhận gói dịch vụ và điều khoản Sentry (Q6)** và ghi vào [DECISION_LOG.md](../governance/DECISION_LOG.md).
   Tại ngày 28/12/2026 chưa có quyết định này (KI-028).
2. **Token chỉ đọc:** tạo token Sentry với scope tối thiểu `project:read` (theo tài liệu Sentry đối chiếu ngày
   28/12/2026, ghi ở KI-028). Không cấp thêm scope. Việc tạo token là của Owner/người vận hành, không dán token vào chat,
   issue, PR hay repo.
3. **Đưa token vào `secret_ref`**, không nhập token trên giao diện. Contract chỉ nhận 2 dạng:
   - `env:AIDEV_SECRET_SUPPORT_<NAME>` — biến môi trường trong container `api`, ví dụ đặt trong `app.env` (file
     `env_file` của service `api` trong `deploy/compose.yaml`).
   - `file:/run/secrets/support-<name>` — file trong container `api`. `deploy/compose.yaml` hiện **chưa** mount
     đường dẫn `/run/secrets/support-*` nào, nên dạng này cần PR sửa compose trước khi dùng.
   - Tham chiếu khác (kể cả `env:AIDEV_SECRET_*` không có tiền tố `SUPPORT_`) bị từ chối `422`.
4. **Origin:** chỉ `https://sentry.io`. Tài khoản Sentry ở vùng khác hoặc self-hosted không dùng được với code hiện tại.
5. **Pentest connector trên staging trước:** `docs/reports/PENTEST_PLAN.md` chưa có trên `main`; theo kế hoạch pentest
   P10-01E. Tối thiểu kiểm: SSRF/origin ngoài allowlist, chuyển hướng, phản hồi quá lớn, token giả/sai scope, ticket
   cross-org/cross-product, thiếu consent, rò token/PII trong log và audit. Kết quả ghi vào bằng chứng release.
6. Cấu hình connector cho từng environment trên `/support/:slug` (org_admin), để `enabled` tắt cho tới khi kiểm xong
   trên staging.

---

## 3. Bật / tắt

`env_file` chỉ được đọc khi tạo container, nên sau khi sửa `app.env` phải **tạo lại** `api` (`restart` không đủ) — cùng
lý do và cùng kiểu lệnh như [KEK_ROTATION.md](./KEK_ROTATION.md) Bước 3. `/opt/aidevteam/release.env` chỉ `root` đọc
được, nên lệnh `docker compose` dùng file này phải chạy với `sudo` (KI-029).

**Bật:**

1. Trong `app.env` của `api` (quyền `0600`), thêm biến chứa token theo tên đã chọn ở mục 2.3 và dòng:

   ```env
   SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true
   ```

2. Tạo lại `api`:

   ```sh
   sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml up -d --no-deps --force-recreate api
   ```

3. Kiểm tra: `/support/:slug` hiện mục **Connector Sentry** theo từng environment thay cho banner "chưa bật". Lấy thử
   bằng chứng trên một ticket dữ liệu giả; kết quả `linked` hoặc mã lỗi rõ ràng. Lệnh trên chưa chạy cho flag này trên
   VPS: `UNVERIFIED`.

**Tắt / rollback:** đặt `SUPPORT_EVIDENCE_CONNECTORS_ENABLED=false` (hoặc xoá dòng) trong `app.env` rồi chạy lại lệnh
tạo lại `api` ở bước 2. Mọi endpoint trở về `404`, giao diện hiện banner. Cấu hình connector và bằng chứng đã lấy vẫn
nằm trong DB và hiển thị lại khi bật. Muốn chỉ dừng một environment thì org_admin bỏ chọn **Bật Connector Sentry** cho
environment đó (`409 connector_disabled` khi lấy bằng chứng), không cần tạo lại container.

Thu hồi token: xoá/đổi token trên Sentry, rồi xoá biến khỏi `app.env` và tạo lại `api`; lần lấy sau sẽ báo
`503 connector_secret_unavailable` hoặc `failed` (`unauthorized`).

---

## 4. Lỗi thường gặp

| Hiện tượng | Nguyên nhân theo code |
|---|---|
| `404` trên mọi endpoint, banner "chưa bật" | Flag tắt; hoặc product chưa có environment nào (trang `/support/:slug` khi đó cũng hiện banner) |
| `409 connector_not_configured` / `connector_disabled` | Environment của ticket chưa cấu hình hoặc connector đang tắt |
| `409 support_product_archived` | Sửa cấu hình khi product đã lưu trữ |
| `422 evidence_consent_required` | Ticket chưa có `evidence_consent` |
| `422 invalid_sentry_event_id` | Evidence của ticket không có `sentry_event_id` hợp lệ (32 hex hoặc UUID) |
| `503 connector_secret_unavailable` | Biến/file trong `secret_ref` không có trong container `api` |
| `failed` + `unauthorized` / `forbidden` | Token sai, hết hạn hoặc thiếu scope `project:read` |
| `scope_mismatch` | Sự kiện thuộc project/environment khác cấu hình |

---

## Owner cần kiểm tra

- [ ] Ghi quyết định Q6 (gói dịch vụ, điều khoản Sentry) vào `DECISION_LOG.md` trước khi bật.
- [ ] Chọn dạng `secret_ref` (`env:` qua `app.env`, hay `file:` kèm PR mount compose).
- [ ] Xác nhận phạm vi pentest connector trên staging (P10-01E) trước production.
- [ ] PostHog: lấy dữ liệu replay tự động vẫn chờ xác minh endpoint (KI-028); hiện chỉ gắn link thủ công.
