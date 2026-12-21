# Quy trình & Đặc tả Đề xuất Chỉnh sửa Knowledge Base từ Phản hồi CSKH (P9-06A)

> Áp dụng cho hợp đồng thuần trong [`packages/contracts/src/support-kb-feedback.ts`](../../packages/contracts/src/support-kb-feedback.ts).
> Quy trình tạo và phê duyệt revision Knowledge Base chính thức tuân theo P8-03A ([`packages/contracts/src/support-kb.ts`](../../packages/contracts/src/support-kb.ts)).

---

## 1. Phạm vi và nguyên tắc an toàn

- `proposeKbEdit(input)` và `isProposalStale(proposal, currentDoc)` là **hàm thuần** (pure functions) chạy được trên cả trình duyệt và server: **không** dùng AI/LLM, **không** gọi mạng, **không** truy cập DB, **không** dùng `node:*`.
- **Chỉ tạo đề xuất (`requiresHuman: true` luôn luôn):**
  - Không bao giờ sửa trực tiếp tài liệu KB hiện có.
  - Không bao giờ sinh nội dung Markdown/hướng dẫn KB mới từ nội dung ticket (tránh "hướng dẫn bịa" / prompt injection).
  - Đề xuất chỉ gồm metadata tham chiếu phiên bản gốc (`document_id`, `base_revision`, `base_content_sha256`), `change_kind`, danh sách mã ghi chú cố định cho reviewer (`reviewer_notes`), các cờ kiểm tra (`checks`), cảnh báo (`warnings`), và trích đoạn phản hồi đã trung hoà được rào nhãn `UNTRUSTED FEEDBACK — do not copy into KB without verification`.

---

## 2. Luồng xử lý (End-to-End Flow)

```text
[Ticket phản hồi từ CSKH]
        │  (dữ liệu không tin cậy: excerpt ≤ 2000 ký tự, kind, release_version?)
        ▼
[proposeKbEdit(input)]  ──(lỗi product_mismatch / secret_like_content)──▶ Từ chối { ok: false, reason, requiresHuman: true }
        │
        │ (ok: true, requiresHuman: true)
        ▼
[Đề xuất cho Reviewer]
  • reviewer_notes (mã cố định)
  • checks + warnings (version_not_covered, contains_command_or_url)
  • untrusted_feedback_excerpt (đã trung hoà & rào nhãn UNTRUSTED FEEDBACK)
        │
        ▼
[Reviewer kiểm chứng độc lập]
  1. Kiểm tra stale: isProposalStale(proposal, currentDoc) === false
     (nếu true → tài liệu KB đã đổi revision hoặc content_sha256, cần tạo đề xuất lại trên bản mới)
  2. Đối chiếu mã nguồn / tài liệu kỹ thuật / release thực tế (không chép lệnh/URL từ ticket nếu chưa kiểm)
  3. Soạn bản thảo revision mới qua luồng P8-03A (SupportKbDocumentCreateSchema)
        │
        ▼
[Phê duyệt KB theo luồng P8-03A]
  • Chuyển trạng thái draft → approved (revision bất biến sau khi duyệt)
```

---

## 3. Bảng kiểm tra chống "hướng dẫn bịa" (`checks`) và cảnh báo

| Tên kiểm tra (`checks`) | Điều kiện kích hoạt | Hành vi khi kích hoạt | Mã lỗi / cảnh báo |
|---|---|---|---|
| `product_matches` | `feedback.product === kb_document.product` | Nếu khác `product` → fail closed ngay lập tức, không tạo đề xuất | Trả `{ ok: false, reason: "product_mismatch", requiresHuman: true }` |
| `excerpt_contains_secret_like` | Phát hiện chuỗi giống token/key (`ghp_`, `sk-`, `AKIA`, `Bearer`, JWT, PEM, `password=`, chuỗi hex ≥ 32 ký tự không có tiền tố `sha256:`, chuỗi base64 dài) | Fail closed ngay lập tức và **không** đưa `excerpt` vào bất kỳ trường nào của output | Trả `{ ok: false, reason: "secret_like_content", requiresHuman: true }` |
| `version_applicable` | `feedback.release_version` nằm ngoài `kb_document.applies_to_versions` (khoảng `[min_release_version, max_release_version]` theo `isDocApplicable` hoặc danh sách phiên bản) hoặc không phải semver hợp lệ khi doc có giới hạn phiên bản | Cho phép tạo đề xuất (`version_applicable: false`) và gắn cảnh báo để reviewer kiểm tra phạm vi phiên bản | Warning `version_not_covered`; note `check_target_release_version_bounds` |
| `excerpt_contains_command` | `excerpt` chứa URL (`https://...`), đường dẫn tệp (`/etc/...`, `C:\...`), hoặc lệnh shell (`curl`, `pnpm`, `bash`, `\|`, `$(...)`...) | Cho phép tạo đề xuất (`excerpt_contains_command: true`) và nhắc reviewer tự kiểm chứng, tuyệt đối không chép nguyên văn vào KB | Warning `contains_command_or_url`; note `verify_commands_and_urls_independently` |
| `stale_base` | `isProposalStale(proposal, currentDoc)` so khớp `document_id`, `base_revision` và `base_content_sha256` với tài liệu KB hiện hành | Trả `true` nếu `revision`, `content_sha256`, hoặc `document_id` đã thay đổi so với lúc tạo đề xuất | `isProposalStale(...) === true` (chặn áp dụng mù trên bản cũ ở tầng API/UI) |

### Trung hoà dữ liệu không tin cậy (`untrusted_feedback_excerpt`)

Trước khi gắn vào đề xuất, trích đoạn phản hồi (`excerpt`) đi qua `neutralizeUntrustedFeedbackExcerpt`:
1. Loại bỏ ký tự điều khiển hướng đọc Unicode Bidi / RTL override (bao gồm `U+202E` `‮`, `U+2066..U+2069`, `U+200E..U+200F`, `U+061C`, BOM `U+FEFF`).
2. Loại bỏ ký tự điều khiển C0/DEL/C1 (chỉ giữ `\n` và `\t`, chuẩn hoá `\r\n`/`\r` thành `\n`).
3. Escape `<` / `>` thành `&lt;` / `&gt;` để vô hiệu hoá comment HTML (`<!--`) và thẻ HTML (`<script>`).
4. Chèn zero-width space (`\u200B`) vào `@mention`, Markdown code fence (```` ``` ````, `~~~`), và slash command (`/approve-uat`, `/approve-production`, `/deploy`...).
5. Chống thoát rào nhãn nếu trích đoạn chứa chuỗi `UNTRUSTED FEEDBACK` và bọc trong khung:
   `[BEGIN UNTRUSTED FEEDBACK — do not copy into KB without verification]` ... `[END UNTRUSTED FEEDBACK — do not copy into KB without verification]`.

---

## 4. Giới hạn và ràng buộc đầu vào

- Tất cả schema đầu vào/đầu ra dùng Zod `.strict()` và từ chối ký tự null `\u0000` qua `rejectNullBytes`.
- Định dạng ID và product: `kb_document.id` và `feedback.ticket_id` là UUID (`support-kb.ts` / `support-ticket.ts`); `product` dùng `SupportProductSlugSchema` (`[a-z0-9][a-z0-9-]{1,62}`); `content_sha256` gồm 64 ký tự hex thường; `revision` là số nguyên ≥ 1; `proposed_by.github_user_id` là số nguyên dương an toàn.
- Giới hạn độ dài:
  - `kb_document.content`: tối đa **50 000** ký tự (không rỗng sau trim).
  - `feedback.excerpt`: tối đa **2 000** ký tự (không rỗng sau trim).
  - `feedback.release_version`: tối đa **128** ký tự (tuỳ chọn).
  - `kb_document.applies_to_versions`: khoảng `{ min_release_version, max_release_version }` (với `min <= max`) hoặc mảng tối đa **100** phiên bản semver (tuỳ chọn).
- Giới hạn của pha thuần hợp đồng (`P9-06A`):
  - Kiểm tra secret-like và lệnh/URL/đường dẫn dựa trên heuristic regex + phân tích token, không thay thế bước review thủ công hay bộ quét chuyên sâu ở tầng vận hành.
  - Chưa có bảng lưu trữ DB, API endpoints, thông báo hay giao diện duyệt đề xuất (thuộc phạm vi phần tích hợp P9-06B sau khi Owner trả lời các câu hỏi bên dưới).

---

## 5. Câu hỏi cho Owner (`Owner cần kiểm tra`)

> **Đã trả lời 09/12/2026 (D-2026-12-09-06):** tiếp tục chặn mọi chuỗi hex ≥ 32 ký tự (kể cả SHA commit) như nội dung giống secret.

1. **Quyền đề xuất và quyền duyệt chỉnh sửa KB (P9-06B):** Ai được phép tạo đề xuất chỉnh sửa KB từ ticket (`org_admin`, `maintainer`, hoặc nhân viên CSKH được phân quyền), và ai được quyền duyệt/tạo revision KB mới từ đề xuất (`org_admin` hay cả `maintainer` / CSKH Lead)? Người tạo đề xuất có bị chặn tự duyệt đề xuất của chính mình (four-eyes principle) hay không?
2. **Quyền hiển thị với vai trò `viewer`:** Các đề xuất chỉnh sửa KB (`proposal` + `untrusted_feedback_excerpt`) có được hiển thị ở chế độ chỉ đọc cho vai trò `viewer` trong Control Center hay chỉ hiển thị cho `maintainer` và `org_admin` (vì trích đoạn phản hồi có thể chứa thông tin ngữ cảnh sự cố trước khi được biên tập vào KB chính thức)?

---

## 6. Tích hợp lưu trữ, duyệt four-eyes và UI (P9-06B — theo D-2026-12-20-16)

- **Lưu trữ (`0049_support_kb_edit_proposals`):** Bảng `support_kb_edit_proposals` lưu metadata đề xuất, `checks`, `warnings`, `reviewer_notes` và `untrusted_feedback_excerpt` đã trung hoà. Ràng buộc DB `reviewed_by_github_user_id <> created_by_github_user_id` bảo đảm nguyên tắc bốn mắt; bản ghi đã `approved`/`rejected` bất biến qua trigger.
- **Quyền RBAC:** `maintainer` và `org_admin` có `support_kb_proposal:read` và `support_kb_proposal:create`; chỉ `org_admin` có `support_kb_proposal:review` (duyệt/từ chối). `viewer` và `project_member` bị từ chối (403).
- **API (`/support/products/:id/kb/proposals`):**
  - `POST` chạy `proposeKbEdit`; nếu `ok: false` trả 422 với `reason`, không lưu DB và audit chỉ ghi `reason`.
  - `GET` danh sách và chi tiết trả thêm cờ `stale` từ `isProposalStale` so với revision KB hiện hành.
  - `POST …/approve` và `…/reject`: chặn tự duyệt (`403 self_review_forbidden`), chặn duyệt khi `stale` (`409 proposal_stale`), và **không** tự sửa KB (người duyệt vẫn soạn revision mới qua luồng P8-03A).
- **UI:** Trang chi tiết ticket có nút "Đề xuất sửa KB" (chỉ hiện với `maintainer` và `org_admin`); trang `/support/[slug]/kb/proposals` hiển thị trích đoạn dạng text thuần trong khung "Phản hồi chưa kiểm chứng" và nút Duyệt/Từ chối có xác nhận trong trang cho `org_admin`.
