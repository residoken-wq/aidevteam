# Hành trình Gợi ý Hỗ trợ Đầu-Cuối (P8-11A)

| Thuộc tính | Giá trị |
|---|---|
| Phạm vi hiện tại | Hàm thuần trong [`packages/contracts/src/support-journey.ts`](../../packages/contracts/src/support-journey.ts) (`buildSupportSuggestionBundle`) + mô phỏng kiểm thử 6 bước trong [`packages/contracts/src/support-journey.test.ts`](../../packages/contracts/src/support-journey.test.ts) |
| Trạng thái | `PROPOSED` (chưa kết nối API/UI, chưa chạy pilot thật) |
| Ràng buộc PACE §1 & §6 | **Chỉ đọc & chỉ gợi ý (`requiresHuman: true` luôn luôn).** Không gọi AI/LLM, không gọi mạng, không đọc/ghi DB, không tạo task thật, không gửi thông báo thật. |

> Đây là phần đầu (`P8-11A`) chuẩn bị cho luồng pilot đầu-cuối (`P8-11`). Toàn bộ xử lý dùng các hàm thuần đã export từ `P8-05A..P8-10A`, kiểm chứng bằng dữ liệu giả (`Học viên Test 01`, `product-alpha`).

---

## 1. Sơ đồ chữ các bước & điểm cần con người quyết định (`requiresHuman: true`)

```text
[Bước 1: Báo cáo từ người dùng cuối]
  • Input ticket (kind: bug | question | feature, title, description, has_evidence, status)
  • Toàn bộ văn bản tự do là DỮ LIỆU KHÔNG TIN CẬY; mọi schema dùng .strict() và rejectNullBytes (\u0000)
        │
        ▼  buildSupportSuggestionBundle(input)  [chỉ đọc, requiresHuman: true]
        ├─ 1a. triageSupportReport()            ──▶ phân loại gợi ý + escalate / matchedRuleIds
        ├─ 1b. findDuplicateCandidates()        ──▶ tối đa 10 ứng viên cùng product (security: luôn rỗng)
        ├─ 1c. suggestSeverity()                ──▶ gợi ý SEV1..SEV4 + SLA tham khảo (security >= SEV2)
        ├─ 1d. draftEngineeringTaskFromTicket() ──▶ bản nháp task rào UNTRUSTED (viewer -> null + role_not_allowed)
        └─ 1e. draftStatusFeedback()            ──▶ bản nháp phản hồi theo trạng thái hiện tại (KHÔNG bao giờ "fixed")
        │
        ▼
[Bước 2: CẦN NGƯỜI — CSKH / Maintainer / Org Admin xem bundle]
  • Kiểm tra phân loại, xem xét các ticket trùng gợi ý (không tự gộp/đóng)
  • Chọn / xác nhận mức SEV chính thức qua applyHumanSeverityOverride()
        │
        ▼
[Bước 3: CẦN NGƯỜI — Duyệt & tạo Engineering Task thật]
  • Người có thẩm quyền rà lại khối <<<UNTRUSTED_TICKET_CONTENT>>> trong task_draft
  • Chỉnh sửa phạm vi và bấm xác nhận tạo task thật (ngoài phạm vi P8-11A, chờ P8-08B)
        │
        ▼
[Bước 4: CẦN NGƯỜI — Sửa lỗi, QA, và Duyệt Release]
  • Phát triển bản sửa lỗi, kiểm thử QA / UAT
  • Owner duyệt release theo RELEASE_POLICY.md (target_sha 40 hex, manifest digest, deploy)
  • Ghi nhận bằng chứng release (version, target_sha, deployed_at) + bằng chứng xác minh sau deploy
    (verified_by_github_user_id, verified_at >= deployed_at, method: uat | smoke | user_confirmed)
        │
        ▼  draftStatusFeedback({ ticket, evidence: { release, verification } })
        │  • Thiếu release / thiếu verification / verified_at < deployed_at -> CHẶN "fixed" (fix_pending_release)
        │  • Đủ bằng chứng và verified_at >= deployed_at -> mới sinh bản nháp messageKind: "fixed"
        ▼
[Bước 5: CẦN NGƯỜI — Duyệt & bấm gửi thông báo cho người dùng]
  • CSKH / người được ủy quyền kiểm tra bản nháp thông báo và bấm gửi (chờ P8-10B)
  • (Tuỳ chọn) Nếu phát hiện tài liệu KB thiếu/cũ -> dùng proposeKbEdit() (P9-06A) đề xuất chỉnh KB cho người duyệt
```

---

## 2. Ánh xạ hàm thuần theo từng bước

| Bước | Hàm sử dụng | Module nguồn | Ràng buộc an toàn chính |
|---|---|---|---|
| Phân loại gợi ý | `triageSupportReport` | [`support-triage.ts`](../../packages/contracts/src/support-triage.ts) | Rule-based, cắt text ≤ 8000 ký tự, `security` luôn `escalate: true`, `requiresHuman: true` |
| Dò ticket trùng | `findDuplicateCandidates` | [`support-duplicates.ts`](../../packages/contracts/src/support-duplicates.ts) | Tối đa 500 ứng viên cùng `product`; bỏ qua chéo product; ticket `security` trả `candidates: []` + `reasons: ["security_never_grouped"]` |
| Gợi ý mức SEV & SLA | `suggestSeverity` | [`support-severity.ts`](../../packages/contracts/src/support-severity.ts) | Đơn điệu (chỉ nâng về `SEV1`, không hạ); `triage_category === "security"` hoặc `security_reported === true` áp sàn `>= SEV2` |
| Xác nhận / đổi SEV bởi người | `applyHumanSeverityOverride` | [`support-severity.ts`](../../packages/contracts/src/support-severity.ts) | Bắt buộc `github_user_id` + `reason` (10..500 ký tự); giữ nguyên `suggested` song song `selected` |
| Soạn bản nháp task kỹ thuật | `draftEngineeringTaskFromTicket` | [`support-task-bridge.ts`](../../packages/contracts/src/support-task-bridge.ts) | Chặn `viewer` (`role_not_allowed`); `draft.title` không chép text thô; trung hoà fence/command/mention/HTML comment/bidi trong khối rào |
| Soạn bản nháp thông báo trạng thái | `draftStatusFeedback` | [`support-status-feedback.ts`](../../packages/contracts/src/support-status-feedback.ts) | Fail-closed: tuyệt đối không trả `"fixed"` nếu thiếu `release`, thiếu `verification`, hoặc `verified_at < deployed_at` |
| Đề xuất sửa KB (nhánh bổ sung) | `proposeKbEdit` | [`support-kb-feedback.ts`](../../packages/contracts/src/support-kb-feedback.ts) | Chỉ đề xuất metadata + trích đoạn rào `UNTRUSTED FEEDBACK`; chặn khác product & chuỗi giống secret |
| Ghép bundle chỉ đọc | `buildSupportSuggestionBundle` | [`support-journey.ts`](../../packages/contracts/src/support-journey.ts) | Không truyền ngưỡng mới; giữ nguyên mặc định của từng hàm; kiểm tra bất biến `security` và chặn `"fixed"` |

---

## 3. Các chỗ bắt buộc có con người (`requiresHuman: true`)

1. **Chọn / xác nhận mức SEV:** Hệ thống chỉ gợi ý `severity.suggested`; người vận hành phải xác nhận hoặc ghi đè qua `applyHumanSeverityOverride` kèm lý do và `github_user_id`. Nếu là `SEV1`/`SEV2`, cờ `hotfixEligible: true` **không** tự mở hotfix — phải qua phê duyệt Owner theo `RELEASE_POLICY.md`.
2. **Duyệt & tạo task kỹ thuật:** `buildSupportSuggestionBundle` chỉ sinh `task_draft` (hoặc `null` với `task_draft_denied_reason: "role_not_allowed"` nếu `role === "viewer"`). Con người phải đọc khối dữ liệu không tin cậy, kiểm tra phạm vi, rồi mới tạo task thật.
3. **Duyệt release & xác minh sau deploy:** Việc deploy và phát hành bản sửa lỗi thuộc quy trình release có Owner duyệt; sau deploy phải có con người xác minh (`uat` / `smoke` / `user_confirmed`) tại thời điểm `verified_at >= deployed_at`.
4. **Duyệt & bấm gửi thông báo:** Kể cả khi `draftStatusFeedback` sinh được bản nháp `"fixed"` hoặc `"acknowledged"`/`"in_progress"`, `requiresHuman` luôn là `true` — con người phải kiểm tra và bấm gửi.

---

## 4. Các ngưỡng mặc định (đã duyệt / còn chờ Owner)

`buildSupportSuggestionBundle` **không** đặt ngưỡng hay SLA mới; hàm dùng nguyên giá trị mặc định của từng module bên dưới. Trạng thái theo `DECISION_LOG.md` ngày 09/12/2026:

- **Triage (`DEFAULT_SUPPORT_TRIAGE_RULES`):**
  - `minScoreMargin = 0.75`, `minConfidence = 0.5` (còn chờ Owner).
- **Dò trùng (`SUPPORT_DUPLICATES.md`):**
  - `DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE = 0.6` (Owner duyệt, D-2026-12-09-01), `SUPPORT_DUPLICATE_MAX_TICKETS = 500`, `SUPPORT_DUPLICATE_MAX_CANDIDATES = 10`.
- **Mục tiêu SLA (`DEFAULT_SUPPORT_SLA_TARGETS`, `SUPPORT_SLA_APPROVAL_STATUS = "OWNER_APPROVED"`, D-2026-12-09-02):**
  - `SEV1`: phản hồi đầu `15` phút, cập nhật mỗi `30` phút.
  - `SEV2`: phản hồi đầu `60` phút, cập nhật mỗi `120` phút.
  - `SEV3`: phản hồi đầu `240` phút, cập nhật mỗi `1440` phút.
  - `SEV4`: phản hồi đầu `1440` phút, cập nhật mỗi `4320` phút.
- **RBAC & kênh gửi thông báo (`SUPPORT_TASK_BRIDGE.md`, `SUPPORT_STATUS_FEEDBACK.md`, `SUPPORT_DUPLICATES.md`):**
  - Người bấm gửi thông báo: `maintainer` + `org_admin` sau khi đọc bản nháp, có audit (D-2026-12-09-04). Role xem gợi ý trùng, tạo/duyệt task thật, override SEV: còn chờ Owner.
  - Từ khoá trong ticket chỉ nâng gợi ý tối đa `SEV2`; `SEV1` cần tín hiệu có cấu trúc (D-2026-12-09-03).
  - Kênh gửi thông báo giai đoạn đầu (hiển thị trong Widget Embed vs email/manual).

---

## 5. Việc còn thiếu trước khi chạy pilot thật (`P8-11` — chờ Owner)

1. **Tầng API & DB tích hợp (`P8-05B`..`P8-10B`):** Đã có endpoint chỉ đọc `GET /support/products/:id/tickets/:ticketId/suggestions` (`P8-07B`) và endpoint xác nhận tạo task `POST /support/products/:id/tickets/:ticketId/task` (`P8-08B`, yêu cầu `confirm: true`, `support_product:write` + `task:write` trên project, idempotent qua `support_ticket_task_links`, chặn ticket bảo mật). Còn thiếu: lưu quyết định override SEV và hàng đợi/audit gửi thông báo trạng thái.
2. **Giao diện người vận hành (Web UI):** Đã có panel gợi ý trên trang chi tiết ticket (`P8-07B`) và form xác nhận tạo task (`P8-08B`, checkbox bắt buộc trước khi bật nút). Còn thiếu: nút xác nhận SEV, nhập bằng chứng xác minh sau deploy, và duyệt gửi thông báo.
3. **Dữ liệu sản phẩm & môi trường pilot thật:** Chưa cấu hình Product Registry thật, `allowed_origins`, `identity_verification_secret_ref`, danh sách release thực tế, và tài liệu KB đã duyệt cho sản phẩm pilot (chỉ thực hiện sau khi Owner cung cấp thông tin và phê duyệt các ngưỡng ở mục 4).

---

## Owner cần kiểm tra

- [ ] Phê duyệt các ngưỡng mặc định đang dùng trong bundle (`DEFAULT_SUPPORT_TRIAGE_RULES`, `DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE = 0.6`, `DEFAULT_SUPPORT_SLA_TARGETS`).
- [ ] Quyết định phân quyền vai trò (`org_admin` / `maintainer` / `viewer`) cho từng điểm cần người ở mục 3 trước khi nối API/UI.
- [ ] Xác nhận sản phẩm và phạm vi cho pilot đầu-cuối (`P8-11`) khi đủ điều kiện API/UI.
