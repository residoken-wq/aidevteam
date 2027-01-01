# Gợi ý mức nghiêm trọng (SEV) và mục tiêu SLA cho Support Ticket (P8-09A)

> Áp dụng cho hợp đồng thuần trong [`packages/contracts/src/support-severity.ts`](../../packages/contracts/src/support-severity.ts).
> Quy trình hotfix khẩn cấp `SEV1`/`SEV2` xem tại [RELEASE_POLICY.md](./RELEASE_POLICY.md) §7 (chỉ dẫn mục, không sao chép hay thay đổi policy).

---

## 1. Phạm vi và nguyên tắc chỉ gợi ý (PACE policy §6)

- `suggestSeverity(input)` và `applyHumanSeverityOverride(suggestion, override)` là **hàm thuần** (pure functions) chạy được trên cả trình duyệt và server: không gọi AI, không gọi mạng, không truy cập DB, không dùng `node:*`.
- **Chỉ mang tính gợi ý (`requiresHuman: true` luôn luôn):**
  - Hệ thống **không** tự đặt mức `SEV` chính thức cho ticket.
  - Hệ thống **không** tự mở luồng hotfix và **không** tự deploy.
  - Trường `hotfixEligible` chỉ trả `true` khi `suggested ∈ {SEV1, SEV2}`. Giá trị `hotfixEligible = true` **không** đồng nghĩa với việc mở hotfix — mọi hotfix đều phải qua quy trình xác nhận và phê duyệt riêng của Owner theo [RELEASE_POLICY.md](./RELEASE_POLICY.md) §7.

---

## 2. Bảng luật gợi ý mức SEV (`suggestSeverity`)

Thứ tự nghiêm trọng: `SEV1` (cao nhất) > `SEV2` > `SEV3` > `SEV4` (thấp nhất).

**Nguyên tắc đơn điệu (chỉ nâng mức, không bao giờ hạ mức):**
- Khởi đầu từ mức nền theo `kind`, sau đó lần lượt xét từng luật bên dưới. Mỗi luật chỉ có thể **nâng** mức lên cao hơn (về phía `SEV1`), **không bao giờ** hạ mức đã được nâng bởi tín hiệu có cấu trúc hoặc luật khác.
- `security_reported === true`, `triage_category === "security"`, hoặc `data_loss_reported === true` luôn áp sàn tối thiểu **`SEV2`** (không bao giờ gợi ý `SEV3` hoặc `SEV4`).
- Từ khoá tiếng Việt (có dấu hoặc không dấu) và tiếng Anh được chuẩn hoá qua `normalizeTriageText` và so khớp theo ranh giới từ (`escapeRegExp` + Unicode word boundary), chỉ dùng để **nâng** mức khi chưa đạt ngưỡng tương ứng, không bao giờ hạ mức.

| Mã lý do (`reasons`) | Điều kiện kích hoạt | Mức tối thiểu | Ghi chú |
|---|---|---|---|
| `baseline_question_or_feature` | `kind === "question"` hoặc `kind === "feature"` | `SEV4` | Mức nền cho câu hỏi / đề xuất tính năng |
| `baseline_bug` | `kind === "bug"` | `SEV3` | Mức nền cho báo lỗi thông thường |
| `triage_category_bug` | `triage_category === "bug"` | `SEV3` | Nâng ticket phân loại nhầm sang tối thiểu `SEV3` |
| `triage_category_security` | `triage_category === "security"` | `SEV2` | Sàn bảo mật tối thiểu `SEV2` |
| `security_reported_floor` | `security_reported === true` | `SEV2` | Sàn bảo mật tối thiểu `SEV2` (kể cả non-prod hoặc có workaround) |
| `security_production_unmitigated` | `security_reported === true` AND `production === true` AND `workaround_available !== true` | `SEV1` | Sự cố bảo mật trên production chưa có workaround |
| `data_loss_reported_floor` | `data_loss_reported === true` | `SEV2` | Sàn mất dữ liệu tối thiểu `SEV2` (kể cả non-prod hoặc có workaround) |
| `data_loss_production_no_workaround` | `data_loss_reported === true` AND `production === true` AND `workaround_available === false` | `SEV1` | Mất dữ liệu trên production và không có workaround |
| `payment_production_no_workaround` | `payment_or_billing === true` AND `production === true` AND `workaround_available === false` | `SEV1` | Lỗi thanh toán/tính phí trên production không có workaround |
| `payment_production_with_workaround` | `payment_or_billing === true` AND `production === true` AND `workaround_available !== false` | `SEV2` | Lỗi thanh toán/tính phí trên production nhưng còn workaround hoặc chưa rõ |
| `payment_non_production` | `payment_or_billing === true` AND `production !== true` | `SEV3` | Lỗi thanh toán/tính phí ngoài production |
| `prod_mass_outage_no_workaround` | `production === true` AND `affected_users_estimate >= 100` AND `workaround_available === false` | `SEV1` | Gián đoạn diện rộng trên production (≥ 100 người dùng) không có workaround |
| `mass_users_affected` | `affected_users_estimate >= 100` | `SEV2` | Ảnh hưởng diện rộng (≥ 100 người dùng) |
| `prod_multi_users_no_workaround` | `production === true` AND `affected_users_estimate >= 10` AND `workaround_available === false` | `SEV2` | Ảnh hưởng nhiều người dùng trên production (≥ 10) không có workaround |
| `prod_bug_no_workaround` | `kind === "bug"` AND `production === true` AND `workaround_available === false` | `SEV2` | Lỗi trên production không có workaround |
| `multi_users_affected` | `affected_users_estimate >= 2` | `SEV3` | Ảnh hưởng từ 2 người dùng trở lên |
| `kw_critical_outage` | Tiêu đề/mô tả khớp từ khoá sập hệ thống nghiêm trọng (vi/en) | `SEV2` (tối đa; D-2026-12-09-03) | Chỉ nâng mức, không hạ mức |
| `kw_security_indicator` | Tiêu đề/mô tả khớp từ khoá lộ dữ liệu / bảo mật (vi/en) | `SEV2` | Áp sàn `SEV2`, chỉ nâng mức |
| `kw_data_loss_indicator` | Tiêu đề/mô tả khớp từ khoá mất/hỏng dữ liệu (vi/en) | `SEV2` | Áp sàn `SEV2`, chỉ nâng mức |
| `kw_major_impact` | Tiêu đề/mô tả khớp từ khoá lỗi 500 / không đăng nhập / lỗi thanh toán (vi/en) | `SEV2` | Chỉ nâng mức, không hạ mức |
| `kw_bug_indicator` | Tiêu đề/mô tả khớp từ khoá lỗi chức năng (vi/en) | `SEV3` | Chỉ nâng mức, không hạ mức |

---

## 3. Mục tiêu SLA (`DEFAULT_SUPPORT_SLA_TARGETS`) — Owner duyệt (D-2026-12-09-02)

> **Trạng thái:** Owner duyệt ngày 09/12/2026 (D-2026-12-09-02); `SUPPORT_SLA_APPROVAL_STATUS = "OWNER_APPROVED"`.

| Mức SEV | Phản hồi đầu tiên (`first_response_minutes`) | Chu kỳ cập nhật (`update_interval_minutes`) | Quy đổi tham khảo |
|---|---|---|---|
| `SEV1` | `15` phút | `30` phút | Phản hồi trong 15 phút; cập nhật mỗi 30 phút |
| `SEV2` | `60` phút | `120` phút | Phản hồi trong 1 giờ; cập nhật mỗi 2 giờ |
| `SEV3` | `240` phút | `1440` phút | Phản hồi trong 4 giờ; cập nhật mỗi 24 giờ |
| `SEV4` | `1440` phút | `4320` phút | Phản hồi trong 24 giờ; cập nhật mỗi 72 giờ |

### 3.1 Tính hạn SLA và đánh dấu quá hạn (`computeTicketSla`, TICKET-SLA-1)

Hàm thuần `computeTicketSla({ severity, status, createdAt, closedAt, responses, now })` trong [`packages/contracts/src/support-ticket-sla.ts`](../../packages/contracts/src/support-ticket-sla.ts) tính trạng thái SLA chỉ để hiển thị nội bộ (không gửi thông báo, không tự đổi SEV/trạng thái, không tự mở hotfix; widget/người dùng cuối không thấy):

- **Chưa chốt SEV (`severity === null`):** trả về `state: "no_severity"`, không có hạn (`first_response = null`, `next_update = null`). **Không** dùng mức SEV gợi ý thay cho quyết định SEV của con người.
- **Giả định đồng hồ liên tục 24/7:** mọi hạn SLA được tính theo thời gian trôi liên tục 24/7 (chưa áp dụng lịch giờ làm việc hành chính hay ngày nghỉ).
- **Nguồn "phản hồi":** chỉ tính các lần người vận hành duyệt và gửi phản hồi cho đúng ticket qua luồng publish `status-feedback` (ghi nhận tại `audit_events` với `action = 'support_ticket.status_published'`, `target_type = 'support_ticket'`, `target_id = ticket.id`, cùng `org_id` trong cùng transaction). Tin `support_messages.role = 'system'` do widget tự động trả lời **không** được tính là phản hồi SLA.
- **Hạn phản hồi đầu tiên:** `createdAt + first_response_minutes`. Đã có phản hồi thì đánh dấu `met` nếu phản hồi đầu `<= hạn`, `breached` nếu quá hạn dù chỉ 1 ms. Đúng bằng hạn (`<=`) chưa bị coi là quá hạn.
- **Hạn cập nhật định kỳ kế tiếp:** `lần phản hồi gần nhất + update_interval_minutes`; chỉ tính sau khi đã có phản hồi đầu và khi ticket chưa đóng.
- **Khi ticket đóng (`status === "closed"`):** đồng hồ SLA dừng tại `closedAt` (`state: "stopped"`), không sinh hạn cập nhật kế tiếp; tin gửi sau `closedAt` (ví dụ thông báo đóng) không tính là phản hồi. Nếu đóng khi chưa từng phản hồi: `met` nếu `closedAt <= hạn phản hồi đầu`, ngược lại `breached`. Khi mở lại (`closedAt = null`), đồng hồ SLA tính lại theo `now` từ máy chủ DB (`now()`).
- **Ngưỡng sắp đến hạn (`due_soon`):** khi hạn đang chạy còn không quá `25%` khoảng thời gian mục tiêu (`remainingMs * 4 <= intervalMs`).
- **Mốc `now` và múi giờ hiển thị:** API luôn lấy `now` từ giờ DB (`now()`), không lấy từ client; giao diện quản trị hiển thị nhãn tiếng Việt (không chỉ dựa vào màu) kèm giờ `Asia/Ho_Chi_Minh`.

---

## 4. Ghi nhận override của con người (`applyHumanSeverityOverride`)

- Đầu vào bắt buộc qua `SupportSeverityOverrideInputSchema` (`.strict()`):
  - `github_user_id`: số nguyên dương an toàn (định danh người duyệt/xác nhận theo `CLAUDE.md` §9).
  - `severity`: `"SEV1" | "SEV2" | "SEV3" | "SEV4"`.
  - `reason`: chuỗi dài `10..500` ký tự sau khi `.trim()`, từ chối ký tự null (`\u0000`).
- Đầu ra luôn giữ nguyên cả hai giá trị:
  - `suggested`: mức hệ thống đã gợi ý ban đầu (không bị ghi đè hay sửa đổi).
  - `selected`: mức do người chọn.
  - `overridden`: `true` nếu `selected !== suggested`, `false` nếu người xác nhận giữ nguyên gợi ý.
  - `requiresHuman`: luôn là `true`.
- Đây là hàm thuần chuyển đổi dữ liệu; RBAC, lưu DB và audit nằm ở tầng API/DB (mục 4.1, P8-09B).

### 4.1 Lưu quyết định SEV của con người (P8-09B)

- Endpoint: `POST /support/products/{id}/tickets/{ticketId}/severity`, body `.strict()` gồm `severity` và `reason` (10..500 ký tự sau `trim`). Client **không** được gửi `github_user_id`: người quyết định lấy từ session (GitHub user ID số).
- Quyền: `support_ticket:read` **và** `task:write`, tức `org_admin` và `maintainer`. `viewer`, `project_member` nhận 403. Khác org, khác product hoặc ticket không tồn tại trả 404. Có kiểm tra CSRF Origin như mọi API ghi. Owner đã duyệt ngày 12/12/2026 (D-2026-12-12-01).
- Server tự tính lại gợi ý (`suggestSeverity` qua bundle P8-11A) rồi gọi `applyHumanSeverityOverride`. Client không gửi được giá trị `suggested`.
- **Sàn SEV cho ticket bảo mật** (fail closed): ticket có `kind = security` hoặc triage `category = security` chỉ được chọn `SEV1`/`SEV2`; giá trị khác bị từ chối 422 `security_ticket_severity_floor`.
- `reason` đi qua bộ redact (token, email, SĐT, CCCD) trước khi lưu và trả về.
- Bảng `support_ticket_severity_decisions` (migration `0044`):
  - mỗi quyết định là một dòng mới; quyết định hiện hành là dòng mới nhất;
  - `UPDATE` bị chặn bằng trigger;
  - dòng bị xoá theo ticket (`ON DELETE CASCADE`) để job lưu giữ dữ liệu ticket sau này (D-3) không bị chặn;
  - lịch sử append-only nằm ở `audit_events`, action `support_ticket.severity_decided`, metadata chỉ gồm product, ticket, `suggested`, `selected`, `overridden`, không có nội dung lý do hay ticket.
- `GET …/suggestions` trả thêm `severity_decision` (quyết định mới nhất hoặc `null`). Trang chi tiết ticket hiển thị quyết định này và form chốt SEV cho người có `task:write`.
- Không tự động mở hotfix, không gửi thông báo: `hotfix_eligible` chỉ là thông tin hiển thị; hotfix vẫn theo [RELEASE_POLICY.md](./RELEASE_POLICY.md) §7 với Owner duyệt riêng.

### 4.2 Liên kết ticket SEV1/SEV2 với hotfix đã mở (TICKET-HOTFIX-1)

- Hotfix do operator mở bằng CLI (`admin release hotfix open`, bảng `hotfixes`); gắn ticket không mở, không đổi trạng thái và không duyệt hotfix.
- Endpoint:
  - `POST /support/products/{id}/tickets/{ticketId}/hotfix` body `.strict()` `{ incident_id }` (`^INC-\d{8}-\d{3}$`): khoá ticket `FOR UPDATE`, tìm hotfix theo `org_id` + project của ticket + `incident_id` (không thấy → `404`, không lộ hotfix ở project khác).
  - `DELETE /support/products/{id}/tickets/{ticketId}/hotfix`: gỡ liên kết khi gắn nhầm; không có liên kết → `404`.
- Quyền & guard: giống `POST …/severity` và `POST …/status` (`support_ticket:read` + `task:write` cho `org_admin`/`maintainer`, kiểm tra project scope `write` và CSRF Origin; `viewer`/`project_member` nhận `403`).
- Ràng buộc nghiệp vụ:
  - Chỉ gắn được khi SEV do **người** chốt mới nhất trong `support_ticket_severity_decisions` là `SEV1` hoặc `SEV2` (nếu chưa chốt hoặc là `SEV3`/`SEV4` → `422 severity_not_hotfix_eligible`, không dùng SEV gợi ý);
  - Ticket đã đóng (`status = 'closed'`) → `409 ticket_closed`;
  - Hotfix ở trạng thái `CANCELLED` → `409 hotfix_cancelled`;
  - Ticket không có project → `422 ticket_has_no_project`;
  - Gắn lại đúng hotfix cũ → `200` (idempotent, không ghi thêm); đã gắn hotfix khác → `409 ticket_hotfix_already_linked`.
- Lưu trữ & retention: bảng `support_ticket_hotfix_links` (migration `0068`, `UNIQUE (org_id, ticket_id)` — một ticket gắn tối đa một hotfix, một hotfix có nhiều ticket). `support-retention.ts` xoá link cùng ticket quá hạn trước khi xoá ticket (không xoá bản ghi `hotfixes`).
- Audit trong cùng transaction: `support_ticket.hotfix_linked` và `support_ticket.hotfix_unlinked`, metadata chỉ gồm các ID (`productId`, `ticketId`, `hotfix_id`) và `incident_id`, không chép nội dung ticket.
- Danh sách và chi tiết ticket quản trị (`GET …/tickets`, `GET …/tickets/{ticketId}`) trả thêm `hotfix: { incident_id, severity, state } | null` (gộp trong truy vấn trang `adminTicketSql`, không N+1); widget `/support/embed/*` không nhận trường này.

---

## 5. Giới hạn và ràng buộc an toàn

- Nội dung `title` (tối đa 200 ký tự) và `description` (tối đa 8000 ký tự) là **dữ liệu không tin cậy**: không eval, không sinh code/shell, không ghép regex chưa escape (`escapeRegExp`), từ chối `\u0000` qua `rejectNullBytes`.
- Tất cả schema đầu vào dùng `.strict()` để chặn field lạ (ví dụ không cho client tự truyền `severity` hay `auto_open_hotfix` trong payload gợi ý).
- Giới hạn của bước thuần hợp đồng (`P8-09A`): chưa có cấu hình SLA theo từng product/tenant, chưa có tính giờ làm việc (business hours) hay đếm ngược SLA tự động, và chưa lưu lịch sử override vào DB (đã bổ sung ở P8-09B, mục 4.1).

---

> **Đã trả lời 09/12/2026:** SLA duyệt như mục 3 (D-2026-12-09-02); từ khoá chỉ nâng tối đa SEV2, SEV1 cần tín hiệu có cấu trúc (D-2026-12-09-03).

## 6. Câu hỏi cần Owner quyết định (`Owner cần kiểm tra`)

1. **Mục tiêu SLA (`DEFAULT_SUPPORT_SLA_TARGETS`)** (*đã trả lời 09/12/2026, D-2026-12-09-02: duyệt các ngưỡng ở mục 3*)**:** Owner có đồng ý với các ngưỡng đề xuất ở mục 3 (`SEV1: 15/30 phút`, `SEV2: 60/120 phút`, `SEV3: 240/1440 phút`, `SEV4: 1440/4320 phút`) hay muốn điều chỉnh lại trước khi tích hợp ở P8-09B?
2. **Quyền human override mức SEV** (*đã trả lời 12/12/2026, D-2026-12-12-01: `org_admin` và `maintainer`*)**:** Chỉ `org_admin` được quyền xác nhận/override mức SEV của ticket hay `maintainer` (hoặc vai trò CSKH Lead tương ứng) cũng được phép?
3. **Phạm vi sử dụng `SEV3`/`SEV4`** (*đã trả lời 20/12/2026, D-2026-12-20-11: dùng đủ 4 mức; `SEV3`/`SEV4` đi theo release train, `SEV1`/`SEV2` trình hotfix theo RELEASE_POLICY §7*)**:** Tuyến hỗ trợ CSKH có dùng đủ 4 mức `SEV1..SEV4` (trong đó `SEV3`/`SEV4` gom theo release train chuẩn, còn `SEV1`/`SEV2` mới đủ điều kiện trình Owner xem xét hotfix theo [RELEASE_POLICY.md](./RELEASE_POLICY.md) §7), hay chỉ gắn nhãn `SEV1`/`SEV2` cho sự cố nghiêm trọng?
