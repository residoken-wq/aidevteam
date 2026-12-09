# Chính sách & Đặc tả: Hồ sơ Tài liệu Phát hành Bất biến (P9-05A)

| Thuộc tính | Giá trị |
|---|---|
| Spec ID | `ai-dev-team-doc-artifacts` |
| Trạng thái | `PROPOSED — REQUIRES_OWNER_APPROVAL` |
| Phạm vi hiện tại (P9-05A) | Hàm thuần trong [`packages/contracts/src/doc-artifact.ts`](../../packages/contracts/src/doc-artifact.ts) |
| Tham chiếu | Master Plan P9-05 ("Review required; approved artifacts immutable/versioned"), [`release-manifest.ts`](../../packages/contracts/src/release-manifest.ts), [`scripts/release-notes.mjs`](../../scripts/release-notes.mjs) (P9-02A) |
| Ràng buộc cứng | **Không tự xuất bản, không ghi quyết định, không gọi GitHub/AI/mạng/DB/FS.** Review của bot hoặc Claude không được tính là phê duyệt của con người (`REQUIRES_OWNER_APPROVAL`). |

> Tài liệu này đặc tả phần hàm thuần trong `@aidevteam/contracts` (**P9-05A**). Việc lưu trữ, API ghi nhận review, và bước xuất bản thực tế thuộc phần tiếp theo của **P9-05** sau khi Owner phê duyệt các câu hỏi tại mục 4.

---

## 1. Luồng hoạt động đề xuất

1. **Sinh bản nháp tài liệu:** Công cụ cục bộ (như `scripts/release-notes.mjs` của P9-02A hoặc trình soạn thảo) tạo các tệp tài liệu (`release_notes`, `changelog`, `faq`, `guide`, `screenshot`, `video`) gắn với `release_version`, `target_sha` (40 hex thường), và `release_manifest_digest` (`sha256:` + 64 hex).
2. **Đóng gói manifest bất biến (`DocArtifactManifestSchema`):**
   - Mỗi artifact khai báo `path` tương đối, `kind`, `sha256` (64 hex thường của nội dung tệp), `bytes` (≥ 1), và `locale` (`vi` hoặc `en`).
   - `computeDocArtifactManifestDigest(manifest)` chuẩn hoá JSON (`canonicalJson`), sắp xếp `artifacts` theo `path` tăng dần theo từ điển và tính SHA-256 (`sha256:<hex>`). Kết quả hoàn toàn tất định, không phụ thuộc thứ tự khoá hay thứ tự mảng đầu vào.
3. **Review gắn chặt digest (`manifest_digest`):**
   - Người duyệt xem nội dung và gửi quyết định (`approve` hoặc `request_changes`) gắn đúng `manifest_digest` đang đánh giá.
   - Bất kỳ thay đổi nào trên manifest (thêm/bớt/sửa `sha256` hoặc đổi `target_sha`/`release_version`) đều tạo ra digest mới (có thể đối chiếu qua `diffDocArtifactManifests(a, b)`), khiến mọi `approve` trước đó trở thành `review_for_stale_digest`. Nhờ đó bản đã duyệt được chứng minh là bất biến.
4. **Kiểm tra điều kiện xuất bản (`evaluateDocPublishReadiness`):**
   - Chỉ được xem là `ready: true` khi có ít nhất một `approve` còn hiệu lực từ người không phải tác giả trên đúng digest hiện tại, không có reviewer nào mà review mới nhất trên digest hiện tại là `request_changes`, và bản phát hành khớp `release_version` + `target_sha` đã được deploy (`deployed !== null`).
   - Trường `requiresHuman` **luôn là `true`**.

---

## 2. Danh sách mã chặn `blocked` (`DOC_PUBLISH_BLOCKED_REASONS`)

| Mã `blocked` | Điều kiện kích hoạt | Ý nghĩa vận hành |
|---|---|---|
| `review_missing` | Không có review `approve` nào cho digest hiện tại và không có `approve` nào cho digest cũ. | Chưa có ai duyệt bộ tài liệu. |
| `review_for_stale_digest` | Không có `approve` còn hiệu lực cho digest hiện tại, nhưng có `approve` gắn với digest khác (cũ hơn). | Tài liệu hoặc manifest đã thay đổi sau khi duyệt; cần review lại digest mới. |
| `self_review_only` | Có `approve` cho digest hiện tại nhưng tất cả reviewer có `approve` mới nhất đều nằm trong `author_github_user_ids`. | Không cho phép tự duyệt tài liệu của chính mình. |
| `changes_requested_latest` | Với bất kỳ reviewer nào trên digest hiện tại, review mới nhất (sắp theo `reviewed_at`, rồi `id`) có `decision = "request_changes"`. | Có yêu cầu chỉnh sửa chưa được reviewer đó gỡ bỏ bằng một `approve` mới hơn trên cùng digest. |
| `version_not_deployed` | `deployed === null` hoặc `deployed.version !== manifest.release_version`. | Tài liệu chỉ được xuất bản cho phiên bản đã deploy thực tế. |
| `target_sha_mismatch` | `deployed !== null` và `deployed.target_sha !== manifest.target_sha`. | Mã nguồn đã deploy không khớp commit mà bộ tài liệu mô tả. |

---

## 3. Giới hạn & Trách nhiệm của lớp gọi (`REQUIRES_OWNER_APPROVAL`)

- **Hàm thuần không phân biệt được người thật với bot/Claude:** `evaluateDocPublishReadiness` chỉ nhận `reviewer_github_user_id` dạng số. Theo quy tắc cứng trong [`CLAUDE.md`](../../CLAUDE.md) mục 2 (`#6`), review của bot hoặc `claude-review` **không** được tính là phê duyệt của con người. Vì vậy, lớp gọi (API / worker / CLI trong phần tích hợp sau này) **bắt buộc** phải lọc danh sách review theo nguồn tài khoản GitHub (`type === "User"`) và allowlist người duyệt hợp lệ trước khi truyền vào hàm.
- **Không ghi quyết định & không xuất bản:** Hàm chỉ trả về đánh giá `{ ready, blocked, requiresHuman: true }`. Việc lưu audit log, lưu quyết định duyệt, và xuất bản tệp thuộc tầng dịch vụ về sau.
- **Nguồn tin cậy cho `author_github_user_ids` và `deployed`:** Lớp gọi phải lấy danh sách tác giả và bản đang deploy từ cơ sở dữ liệu / bản ghi release đã xác minh, không lấy từ payload không tin cậy.
- **Giới hạn schema (fail-closed):**
  - `schema_version` cố định `1`; `release_version` theo SemVer; `target_sha` đúng 40 hex thường; `release_manifest_digest` đúng `sha256:<64 hex>`.
  - `artifacts` từ `1` đến `200` phần tử; `path` duy nhất, tối đa `512` ký tự, chỉ gồm `[A-Za-z0-9._/-]`, không bắt đầu/kết thúc bằng `/`, không chứa `..`, `.` segment hoặc `//`.
  - Mọi chuỗi đều từ chối ký tự null byte (`\u0000`) và mọi object schema dùng `.strict()`.

---

## 4. Câu hỏi cho Owner (`REQUIRES_OWNER_APPROVAL`)

1. **Ai được quyền duyệt tài liệu phát hành trước khi xuất bản?**
   - *Bối cảnh:* Hiện approval production chỉ do Owner (`residoken-wq`) nắm giữ; với tài liệu hướng dẫn / release notes, dự án có thể có thêm `org_admin` hoặc `maintainer`.
   - *Phương án:* A) Chỉ Owner (`residoken-wq`); B) Owner hoặc `org_admin` trong allowlist (với điều kiện không phải tác giả); C) Owner cho `release_notes`/`changelog`, còn `faq`/`guide` cho phép `org_admin`/`maintainer` không phải tác giả.
   - *Đề xuất:* **B** (`Owner` hoặc `org_admin` thuộc allowlist người duyệt và không nằm trong `author_github_user_ids`).
2. **Có cho phép tác giả = người duyệt (self-review) khi dự án chỉ có 1 người vận hành hay không?**
   - *Bối cảnh:* Hiện `evaluateDocPublishReadiness` mặc định chặn `self_review_only` để bảo đảm tách biệt người soạn thảo và người kiểm duyệt. Khi chỉ có 1 người (solo Owner) vừa tạo bản nháp vừa duyệt xuất bản, rule này sẽ chặn nếu chính Owner là tác giả duy nhất.
   - *Phương án:* A) Giữ nguyên chặn `self_review_only` tuyệt đối (nếu bot/automation tạo bản nháp không gán ID Owner vào `author_github_user_ids`, Owner vẫn duyệt được; nếu Owner tự sửa tay thì cần người thứ 2); B) Cho phép ngoại lệ bằng cấu hình chính sách rõ ràng khi Owner duyệt trực tiếp (`override` có audit); C) Bỏ chặn `self_review_only` riêng cho tài liệu.
   - *Đề xuất:* **A** (giữ nguyên chặn `self_review_only` trong hàm thuần; bản nháp sinh tự động không gắn Owner làm tác giả cá nhân trừ khi Owner trực tiếp biên tập, nếu cần ngoại lệ solo-Owner sẽ mở ở tầng policy có ghi audit).
3. **Nơi lưu trữ artifact tài liệu đã duyệt (immutable storage) là ở đâu?**
   - *Bối cảnh:* P9-05 yêu cầu tài liệu đã duyệt phải bất biến và gắn phiên bản (`approved artifacts immutable/versioned`). Repo hiện có GitHub Releases, Git repository (`docs/releases/<version>/`), và VPS production.
   - *Phương án:* A) Đính kèm vào GitHub Release theo tag `v<release_version>` + lưu manifest và SHA-256 trong PostgreSQL Control Center; B) Lưu trong thư mục versioned trên object storage / VPS (read-only theo digest) và phục vụ qua Control Center; C) Commit trực tiếp artifact nhị phân (`screenshot`/`video`) vào repo git.
   - *Đề xuất:* **A** (manifest + digest lưu bất biến trong PostgreSQL, tệp tài liệu/media đính kèm GitHub Release hoặc storage riêng ngoài git để không làm phình lịch sử git).

---

## Owner cần kiểm tra

- [ ] Xác nhận schema `DocArtifactManifestSchema` và 6 mã chặn `DOC_PUBLISH_BLOCKED_REASONS`.
- [ ] Trả lời 3 câu hỏi tại mục 4 (người duyệt, ngoại lệ solo-Owner, nơi lưu artifact bất biến) trước khi mở task tích hợp P9-05 tiếp theo.
- [ ] Xác nhận quy tắc bắt buộc lớp gọi phải lọc bỏ review của bot / `claude-review`.
