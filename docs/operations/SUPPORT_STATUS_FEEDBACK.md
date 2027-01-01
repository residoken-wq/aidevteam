# Chính sách & Đặc tả Đề xuất: Bản nháp Thông báo Trạng thái Ticket cho Người dùng cuối (P8-10A)

| Thuộc tính | Giá trị |
|---|---|
| Policy / Spec ID | `ai-dev-team-support-status-feedback` |
| Trạng thái | `PROPOSED` — người gửi đã chốt (D-2026-12-09-04); kênh gửi và tích hợp chờ P8-10B |
| Phạm vi áp dụng | Hàm thuần trong [`packages/contracts/src/support-status-feedback.ts`](../../packages/contracts/src/support-status-feedback.ts) (`draftStatusFeedback`, `sanitizeWorkaroundText`) |
| Ràng buộc PACE §1 | **Chỉ sinh bản nháp (`requiresHuman: true`).** Không gửi email/Zalo/webhook, không gọi AI/mạng, không truy cập DB/API/UI. Gửi thông báo ra ngoài cho người dùng cuối bắt buộc có con người xác nhận. |

> Tài liệu này mô tả giai đoạn hàm thuần trong `@aidevteam/contracts` (**P8-10A**). Việc tích hợp vào API, hàng đợi gửi tin và giao diện duyệt/gửi thuộc phạm vi task **P8-10B** sau khi Owner phê duyệt các câu hỏi ở mục 4.

---

## 1. Luật cứng "Không báo fixed sai" ("No false 'fixed' until deployed & verified")

1. **Điều kiện bắt buộc để phát hành thông điệp `messageKind = "fixed"` (claim `fixed_in_release`):**
   - Phải có **đủ cả hai** bằng chứng:
     1. `evidence.release`: gồm `version` (semver hợp lệ), `target_sha` (**đúng 40 ký tự hex thường** `^[0-9a-f]{40}$`), và `deployed_at` (ISO-8601 có múi giờ hợp lệ).
     2. `evidence.verification`: gồm `verified_by_github_user_id` (số nguyên dương), `verified_at` (ISO-8601 có múi giờ hợp lệ), và `method` (`"uat" | "smoke" | "user_confirmed"`).
   - Phải thỏa mãn **`verified_at >= deployed_at`** (so sánh theo mốc thời gian UTC chuẩn).
2. **Hạ cấp bắt buộc (fail-closed) khi thiếu hoặc sai thứ tự bằng chứng:**
   - Thiếu `release` hoặc thiếu `verification` hoặc `verified_at < deployed_at` → **tuyệt đối không** trả `messageKind = "fixed"`, **không** gắn claim `fixed_in_release` hay `ticket_closed`, và phải hạ xuống `in_progress` hoặc `fix_pending_release` kèm mã lý do trong `blocked`:
     - `fixed_requires_deploy_evidence`: thiếu `evidence.release`.
     - `fixed_requires_verification`: thiếu `evidence.verification`.
     - `verification_before_deploy`: có cả hai nhưng `verified_at < deployed_at`.
3. **Thông điệp đóng ticket (`messageKind = "closed"`):**
   - Chỉ được phép khi ticket có `status = "closed"` và `kind` là `"question"` hoặc `"feature"` (không có bằng chứng sửa lỗi dở dang/lỗi).
   - Ticket `kind = "bug"` ở trạng thái `"closed"` mà thiếu bằng chứng deploy + verify sẽ bị chặn đóng/báo fixed và hạ xuống `in_progress` (khi thiếu cả hai) hoặc `fix_pending_release` (khi thiếu một phần hoặc verify trước deploy).
4. **An toàn nội dung & không rò rỉ dữ liệu không tin cậy:**
   - **Không bao giờ hứa ngày sửa** (không ETA, không SLA cứng) trong mọi mẫu câu `vi` và `en`.
   - **Không chèn tên, email người dùng** hay bất kỳ chuỗi tự do nào từ ticket (`id`, `title`, `description`, `version`, `target_sha`...) vào `subject` hoặc `body`.
   - Phần ngoại lệ duy nhất là `evidence.workaround_text` (tối đa 1000 ký tự): được trim khoảng trắng, chuẩn hóa `\r\n`, loại bỏ chuỗi ANSI/ký tự điều khiển; mọi đầu vào chứa null byte (`\u0000`) bị từ chối ở tầng schema Zod `.strict()` (`rejectNullBytes`).
   - Mọi đầu ra đều khóa cứng `requiresHuman: true`.

---

## 2. Bảng quyết định: Trạng thái ticket × Bằng chứng → `messageKind`

| `ticket.status` | `ticket.kind` | Bằng chứng `release` & `verification` | `messageKind` | `claims` (cố định) | `blocked` |
|---|---|---|---|---|---|
| `open` | `bug` / `question` / `feature` | Không có | `acknowledged` | `ticket_received` | `[]` |
| `triaged` | `bug` | Không có | `in_progress` | `ticket_triaged`, `investigation_in_progress` | `[]` |
| `triaged` | `question` / `feature` | Không có | `in_progress` | `ticket_triaged`, `request_under_review` | `[]` |
| `open` / `triaged` / `closed` | `bug` / `question` / `feature` | Chỉ có `verification` (thiếu `release`) | `fix_pending_release` | `fix_pending_release` | `["fixed_requires_deploy_evidence"]` |
| `open` / `triaged` / `closed` | `bug` / `question` / `feature` | Chỉ có `release` (thiếu `verification`) | `fix_pending_release` | `fix_pending_release` | `["fixed_requires_verification"]` |
| `open` / `triaged` / `closed` | `bug` / `question` / `feature` | Có cả hai nhưng `verified_at < deployed_at` | `fix_pending_release` | `fix_pending_release` | `["verification_before_deploy"]` |
| `closed` | `bug` | Không có cả `release` và `verification` | `in_progress` | `investigation_in_progress` | `["fixed_requires_deploy_evidence", "fixed_requires_verification"]` |
| `closed` | `question` / `feature` | Không có | `closed` | `ticket_closed` | `[]` |
| `open` / `triaged` | `bug` / `question` / `feature` | Có đủ `release` + `verification`, `verified_at >= deployed_at` | `fixed` | `fixed_in_release`, `verified_after_deploy` | `[]` |
| `closed` | `bug` / `question` / `feature` | Có đủ `release` + `verification`, `verified_at >= deployed_at` | `fixed` | `fixed_in_release`, `verified_after_deploy`, `ticket_closed` | `[]` |

> Nếu có `evidence.workaround_text` hợp lệ và khác rỗng sau khi làm sạch, hệ thống nối thêm mục hướng dẫn tạm thời vào `body` và gắn thêm claim `workaround_included`.

---

## 3. Hợp đồng dữ liệu (Zod `.strict()`)

- **Đầu vào (`DraftStatusFeedbackInputSchema`):**
  - `ticket`: `{ id (1..128), status ("open"|"triaged"|"closed"), kind ("bug"|"question"|"feature"), locale ("vi"|"en") }`
  - `evidence` (tùy chọn):
    - `release` (tùy chọn): `{ version (semver), target_sha (40 hex thường), deployed_at (ISO-8601 có timezone) }`
    - `verification` (tùy chọn): `{ verified_by_github_user_id (số nguyên dương), verified_at (ISO-8601 có timezone), method ("uat"|"smoke"|"user_confirmed") }`
    - `workaround_text` (tùy chọn, ≤ 1000 ký tự, không chứa `\u0000`)
- **Đầu ra (`DraftStatusFeedbackOutputSchema`):**
  - `{ messageKind, subject, body, claims, blocked, requiresHuman: true }`

---

## 4. Câu hỏi cho Owner (`REQUIRES_OWNER_APPROVAL`)

> **Đã trả lời 09/12/2026 (D-2026-12-09-04):** người bấm gửi là `maintainer` và `org_admin`, sau khi đọc bản nháp; mỗi lần gửi ghi audit. Không tự động gửi. Đề xuất A bên dưới không được chọn.

1. **Ai được quyền bấm gửi thông báo trạng thái ticket cho người dùng cuối (P8-10B)?**
   - *Bối cảnh:* Hiện endpoint quản trị support đang yêu cầu quyền ghi (`org_admin`, hoặc đang cân nhắc mở rộng cho `maintainer`). Gửi tin ra cho khách hàng là thao tác hướng ngoại theo PACE §1.
   - *Phương án:* A) Chỉ `org_admin` (hoặc nhân sự CSKH được Owner gán quyền gửi cụ thể) mới được bấm gửi; B) Cho phép cả `maintainer` bấm gửi bản nháp sau khi hệ thống tạo sẵn; C) Chỉ Owner bấm gửi đối với `messageKind = "fixed"`.
   - *Đề xuất:* **A (`org_admin` hoặc vai trò CSKH được Owner phê duyệt rõ ràng)** để bảo đảm trách nhiệm giải trình trước khi phát hành thông điệp ra bên ngoài.
2. **Kênh gửi thông báo giai đoạn đầu ở P8-10B là kênh nào?**
   - *Bối cảnh:* Người dùng cuối gửi ticket qua Support Widget SDK (`support-registry.ts` / `support-ticket.ts`). Chưa có cấu hình SMTP/Zalo OA chính thức trong Control Center.
   - *Phương án:* A) Hiển thị thông báo trạng thái đã duyệt ngay trong Widget Embed của sản phẩm (pull theo `conversation_id` / `ticket_id`, không cần gửi email/Zalo); B) Gửi qua email nếu sản phẩm có cấu hình webhook/SMTP; C) Giai đoạn đầu chỉ tạo bản nháp để CSKH copy-paste thủ công và ghi audit đã gửi.
   - *Đề xuất:* **A kết hợp C** (hiển thị bản tin đã duyệt trong Widget Embed + ghi nhận audit xác nhận thủ công, chưa gửi email/Zalo tự động).
3. **Có cần duyệt từng tin (`requiresHuman: true`) cho mọi loại thông báo không?**
   - *Bối cảnh:* Các tin `fixed` và `closed` có rủi ro cao nếu thông báo sai sự thật cho người dùng; tin `acknowledged` chỉ xác nhận đã nhận ticket.
   - *Phương án:* A) Duyệt thủ công từng tin cho **mọi** `messageKind` (giữ nguyên `requiresHuman: true` ở cả P8-10B); B) Tự động gửi `acknowledged` khi tạo ticket, nhưng bắt buộc duyệt tay từng tin đối với `in_progress`, `fix_pending_release`, `fixed`, `closed`.
   - *Đề xuất:* **A** (duyệt tay từng tin trong giai đoạn đầu để tuân thủ chặt PACE §1, sau đó mới đánh giá tách riêng `acknowledged` nếu cần).

---

## Owner cần kiểm tra

- [ ] Phê duyệt bảng ánh xạ trạng thái × bằng chứng → `messageKind` và 3 mã chặn `blocked`.
- [x] Trả lời 3 câu hỏi mục 4 (ai bấm gửi, kênh gửi, quy trình duyệt từng tin) trước khi triển khai **P8-10B** / **P8-10C** (xem D-2026-12-09-04 và D-2026-12-20-12).
- [ ] Xác nhận nội dung mẫu câu cố định `vi` / `en` trong `packages/contracts/src/support-status-feedback.ts`.

---

## 5. Gửi bản tin đã duyệt vào widget (P8-10C)

- **Endpoint quản trị:** `POST /support/products/:id/tickets/:ticketId/status-feedback/publish` với body `{ locale, messageKind, expectedDraftSha256 }`. Không nhận `subject`/`body` tự do từ client.
- **Chống sai lệch & Fail-closed:** Server dựng lại bản nháp từ trạng thái ticket hiện tại bằng `draftStatusFeedback`, tính `canonicalStatusFeedbackDraftSha256(draft)`:
  - Nếu lệch `expectedDraftSha256` hoặc `messageKind` → trả `409 draft_changed`.
  - Nếu `draft.blocked.length > 0` → trả `422 status_feedback_blocked` và không gửi.
- **Quyền & cách ly:** Yêu cầu `support_ticket:read` + `task:write` (`org_admin`, `maintainer`), `org_id` lấy từ session (cross-org trả `404`).
- **Kênh A (Widget):** Chèn một message vai trò `system` (text thuần, không HTML) vào `support_messages` gắn với `conversation_id` của ticket; người dùng cuối của đúng hội thoại đó xem qua `GET /support/embed/messages`.
- **Audit:** Ghi sự kiện `support_ticket.status_published` với metadata chỉ gồm các ID, `messageKind`, `locale`, `draftSha256` (không chép nội dung tin nhắn).

---

## 6. Xác nhận lỗi đã sửa sau deploy (`TICKET-FIXED-1`, D-2026-12-31-10)

- **Nguyên tắc:** Theo quyết định Owner D-2026-12-31-10, `org_admin` và `maintainer` xác nhận lỗi (`kind = "bug"`) đã được sửa sau deploy; chỉ khi **đã deploy** và **có xác nhận còn hiệu lực** thì `buildStatusFeedbackInputFromTicket` mới truyền `evidence.release` + `evidence.verification` vào `draftStatusFeedback` để mở khoá `messageKind = "fixed"`.
- **Điều kiện release đủ điều kiện:** Bản ghi `support_product_releases` tự nó không đủ. Release chỉ hợp lệ khi thuộc đúng `org_id` + `product_id` + `product_env_id` của ticket, có `release_manifest_digest` khác `null`, và khớp một dòng `deployment_records` (`kind = 'deployed'`) cùng `org_id`, `project_id`, `release_manifest_digest` và `target_sha`. `deployed_at` luôn lấy từ `deployment_records.deployed_at`.
- **Ràng buộc bảng & giữ lịch sử (`0069_support_ticket_fix_verifications`):**
  - Append-only (`seq` identity, `UPDATE` bị chặn bởi trigger `forbid_mutation()`, xoá theo ticket qua `ON DELETE CASCADE` để job retention D-3 chạy bình thường).
  - `outcome = 'fixed'` bắt buộc đủ `product_release_id`, `deployment_record_id`, `method` (`uat | smoke | user_confirmed`); `outcome = 'not_fixed'` để 3 cột này `null` và tuỳ chọn `reason` (đã redact, tối đa 500 ký tự). Thời điểm xác nhận do DB ghi (`now()`), không nhận từ client.
- **Hết hiệu lực (fail-closed):** Xác nhận `fixed` mất hiệu lực ngay khi:
  1. Có dòng `deployment_records` `kind = 'withdrawn'` của project với `seq` lớn hơn `deployment_record_id` gắn với xác nhận; hoặc
  2. Bản deploy mới nhất có phiên bản **thấp hơn** bản đã xác nhận (quay về bản cũ qua gate, không có dòng `withdrawn`), lý do `older_release_deployed`; hoặc
  3. Có quyết định mới hơn là `not_fixed`; hoặc
  4. Ticket được mở lại từ `closed` sang `open` (`changeTicketStatus` tự ghi thêm dòng `not_fixed` trong cùng transaction).
  - Nếu có release mới hơn được deploy nhưng bản deploy gắn với xác nhận chưa bị `withdrawn`, xác nhận cũ vẫn còn hiệu lực.
  - **Giới hạn:** chỉ so số phiên bản. Hotfix có số cao hơn nhưng dựng từ nền cũ, không chứa bản sửa, vẫn được coi là còn hiệu lực; người vận hành phải ghi `not_fixed`.
- **Endpoint & khoá giao dịch:**
  - `GET /support/products/:id/tickets/:ticketId/fix-verification`: trả về quyết định mới nhất, trạng thái còn hiệu lực và danh sách release đủ điều kiện (tối đa 20, mới nhất trước).
  - `POST /support/products/:id/tickets/:ticketId/fix-verification` (body `.strict()`, quyền `support_ticket:read` + `task:write`, kiểm tra CSRF Origin & project scope, khoá ticket `FOR UPDATE`): release không thuộc ticket → `404`; thiếu bản ghi deploy/digest → `422 release_not_deployed`; đã `withdrawn` → `409 deployment_withdrawn`; bản đang chạy cũ hơn → `409 older_release_deployed`; ticket từng xác nhận `fixed` rồi bị mở lại (`closed -> open`) mà bản deploy đang dùng không khác hoặc không có `deployment_records.seq` lớn hơn bản của lần `fixed` gần nhất trước khi mở lại → `409 newer_deployment_required` (`not_fixed` không bị ràng buộc này); ticket không phải `bug` → `422 ticket_not_a_bug`. Audit `support_ticket.fix_verified` / `support_ticket.fix_rejected` cùng transaction (chỉ ghi ID, không chép nội dung).
  - Cả `GET .../status-feedback` và `POST .../status-feedback/publish` đều đọc lại trạng thái ticket và bằng chứng trong transaction khoá `FOR UPDATE` trên ticket. Widget (`/support/embed/*`) không thấy dữ liệu xác nhận.
