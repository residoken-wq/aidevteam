# Chính sách & Đặc tả: Hồ sơ Tài liệu Phát hành Bất biến (P9-05A, P9-05B)

| Thuộc tính | Giá trị |
|---|---|
| Spec ID | `ai-dev-team-doc-artifacts` |
| Trạng thái | `POLICY_APPROVED (D-2026-12-20-14, D-2026-12-31-11)`; hàm thuần: P9-05A, P9-05B; lưu trữ và chặn xuất bản: P9-05C; GitHub Release: chưa làm |
| Phạm vi hiện tại (P9-05A, P9-05B) | Hàm thuần trong [`packages/contracts/src/doc-artifact.ts`](../../packages/contracts/src/doc-artifact.ts) |
| Tham chiếu | Master Plan P9-05 ("Review required; approved artifacts immutable/versioned"), [`DECISION_LOG.md`](../governance/DECISION_LOG.md) (`D-2026-12-20-14`), [`release-manifest.ts`](../../packages/contracts/src/release-manifest.ts), [`scripts/release-notes.mjs`](../../scripts/release-notes.mjs) (P9-02A) |
| Ràng buộc cứng | **Không tự xuất bản, không ghi quyết định, không gọi GitHub/AI/mạng/DB/FS.** Review của bot hoặc `claude-review` không được tính là phê duyệt của con người (`D-2026-12-20-14`). |

> Tài liệu này đặc tả phần hàm thuần trong `@aidevteam/contracts` (**P9-05A** và **P9-05B** theo quyết định [`D-2026-12-20-14`](../governance/DECISION_LOG.md)). Việc lưu trữ (GitHub Release + PostgreSQL theo `Q3 = A`), API ghi nhận review/audit, và bước xuất bản thực tế thuộc phần tích hợp P9-05 tiếp theo.

---

## 0. Phần đã nối vào hệ thống (P9-05C)

`docs_drafts` (migration `0066_docs_publications`) nay dùng `evaluateDocPublishReadiness` khi xuất bản. Tải lên GitHub Release chưa làm.

| Quy tắc | Cách thực hiện |
|---|---|
| Digest nội dung | `computeDocsDraftDigest`: digest của manifest tài liệu gồm một artifact (JSON chuẩn hoá của nội dung), nên bao trùm nội dung, phiên bản, `target_sha` và digest release manifest |
| Rà soát | Người rà soát gửi `contentDigest` đã đọc; khác digest hiện tại thì `409 docs_draft_digest_mismatch`. Lưu `reviewed_digest`, `reviewed_by`, `reviewed_at` |
| Tác giả | Người yêu cầu sinh bản nháp (`created_by`; Claude chỉ soạn thay) và mọi người trong `editor_user_ids`. Trigger bắt buộc ghi người sửa khi nội dung đổi. Hiện **chưa có API sửa nội dung** |
| Không tự duyệt (`D-2026-12-31-11`) | So user ID phía máy chủ: `403 docs_draft_self_review` / `403 docs_draft_self_publish`; CHECK trong DB chặn lần nữa. `self_review_exception` ở mục 2.1 **không được dùng**: lớp gọi luôn truyền `null` |
| Sửa sau rà soát | Trigger `docs_drafts_enforce_mutation` đưa bản ghi về `DRAFT` và xoá lượt rà soát |
| Bản đã xuất bản | Một dòng `docs_publications` chỉ ghi thêm (không UPDATE/DELETE/TRUNCATE), `version` tăng dần trong cùng bản phát hành; nội dung nguồn bị khoá |
| Người rà soát hợp lệ | Lúc xuất bản vẫn trong allowlist và còn quyền `docs_draft:review` trong org |
| Bản ghi cũ không có digest | Không xuất bản được cho tới khi rà soát lại |

**Bằng chứng deploy (DEPLOY-REC-1):** đọc từ bảng `deployment_records` do `deploy/release.sh` ghi sau khi health check và smoke đạt (`RELEASE_AUTOMATION.md` §5.2). Chỉ xuất bản được khi bản ghi **đang hiện hành** của đúng org và project khớp cả phiên bản, `target_sha` và digest release manifest, với health, smoke và smoke công khai đều `passed`. Thiếu một điều kiện thì vẫn từ chối với `version_not_deployed`.

- **Bản đã bị thay thế hoặc rollback:** không xuất bản được, dù trước đó đã deploy thật. Đây là mặc định an toàn: tài liệu mới xuất bản luôn mô tả bản người dùng đang dùng. Tài liệu đã xuất bản trước đó không bị ảnh hưởng.
- **Smoke công khai bị bỏ qua (`--skip-public-smoke`) hoặc chưa cấu hình `PUBLIC_URL`:** chưa đủ bằng chứng, từ chối.
- **Không dùng làm bằng chứng:** `release_approvals`, `release_trains` và audit `release.deploy_gate_checked` (chỉ cho biết được phép deploy); `hotfix_events` và `support_product_releases.deployed_at` (người gõ vào).
- **Hiện tại chưa có bản ghi nào trên production:** quy trình 3 bước còn chạy `--manual-approval`, nên mọi lần xuất bản vẫn bị từ chối.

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
   - Chỉ được xem là `ready: true` khi có ít nhất một `approve` còn hiệu lực từ người duyệt hợp lệ (thuộc `eligible_reviewer_github_user_ids` nếu được cung cấp) trên đúng digest hiện tại và không phải tác giả (trừ khi có `self_review_exception` hợp lệ), không có reviewer nào mà review mới nhất trên digest hiện tại là `request_changes`, và bản phát hành khớp `release_version` + `target_sha` đã được deploy (`deployed !== null`).
   - Kết quả luôn có trường `overrides` (`["self_review_exception"]` khi ngoại lệ tự duyệt được áp dụng, ngược lại là `[]`) để lớp gọi ghi audit, và `requiresHuman` **luôn là `true`**.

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
| `reviewer_not_eligible` | `eligible_reviewer_github_user_ids` được truyền vào, có ít nhất một `approve` cho digest hiện tại nhưng không còn `approve` nào sau khi loại bỏ người không nằm trong danh sách (kể cả khi danh sách rỗng `[]`). | Không có phê duyệt nào đến từ Owner hoặc `org_admin` trong allowlist (`D-2026-12-20-14`, Q1 = B). Không thay thế bằng `review_missing`. |
| `self_review_exception_invalid` | Kích hoạt `self_review_only` và có `self_review_exception`, nhưng `approved_by_github_user_id` là tác giả hoặc không nằm trong `eligible_reviewer_github_user_ids` (nếu có). | Ngoại lệ tự duyệt không hợp lệ; giữ nguyên mã chặn `self_review_only` (fail-closed). |

---

## 2.1. Người duyệt hợp lệ, ngoại lệ tự duyệt & `overrides` (P9-05B — `D-2026-12-20-14`)

Theo quyết định `D-2026-12-20-14` (`Q1 = B`, `Q2 = B`), `EvaluateDocPublishReadinessInputSchema` bổ sung 2 trường **tuỳ chọn** (caller cũ không truyền vẫn chạy tương thích ngược với `overrides: []`):

1. **`eligible_reviewer_github_user_ids?: number[]`** (tối đa `DOC_ARTIFACT_MAX_AUTHORS` = `200` ID nguyên dương):
   - Danh sách GitHub user ID của Owner và `org_admin` thuộc allowlist do lớp gọi cung cấp từ dữ liệu đã xác minh.
   - Khi được truyền vào, các `approve` từ reviewer **không** thuộc danh sách bị bỏ qua. Nếu sau khi lọc không còn `approve` hợp lệ nào cho digest hiện tại, hàm trả về mã chặn `reviewer_not_eligible` (không trả `review_missing`).
   - Mảng rỗng `[]` nghĩa là **không có ai hợp lệ** (fail-closed), không phải bỏ qua kiểm tra.
2. **`self_review_exception?: { enabled: true; approved_by_github_user_id: number; reason: string; recorded_at: string } | null`**:
   - Object `.strict()`: bắt buộc `enabled: true`, `approved_by_github_user_id` nguyên dương, `reason` dài `10..500` ký tự (sau trim, chặn null byte `\u0000`), và `recorded_at` là timestamp ISO-8601 có múi giờ.
   - **Phạm vi hiệu lực:** Ngoại lệ **chỉ** gỡ được `self_review_only`. Nó **không** bao giờ gỡ `review_missing`, `review_for_stale_digest`, `changes_requested_latest`, `reviewer_not_eligible`, `version_not_deployed` hay `target_sha_mismatch`.
   - **Điều kiện hợp lệ:** `approved_by_github_user_id` **không** nằm trong `author_github_user_ids`, và nếu có `eligible_reviewer_github_user_ids` thì người đó **phải** nằm trong danh sách. Nếu không thoả, hàm giữ `self_review_only` và thêm `self_review_exception_invalid`.
3. **Trường đầu ra `overrides: ("self_review_exception")[]`** (luôn có mặt trong `DocPublishReadinessResultSchema`):
   - Khi `self_review_exception` được áp dụng để gỡ `self_review_only`, kết quả trả về `overrides: ["self_review_exception"]` để lớp gọi bắt buộc ghi nhận vào audit log. Khi không áp dụng, `overrides: []`.

---

## 3. Giới hạn & Trách nhiệm của lớp gọi (`REQUIRES_OWNER_APPROVAL`)

- **Hàm thuần không phân biệt được người thật với bot/Claude:** `evaluateDocPublishReadiness` chỉ nhận `reviewer_github_user_id` dạng số. Theo quy tắc cứng trong [`CLAUDE.md`](../../CLAUDE.md) mục 2 (`#6`), review của bot hoặc `claude-review` **không** được tính là phê duyệt của con người. Vì vậy, lớp gọi (API / worker / CLI trong phần tích hợp sau này) **bắt buộc** phải lọc danh sách review theo nguồn tài khoản GitHub (`type === "User"`) và allowlist người duyệt hợp lệ trước khi truyền vào hàm.
- **Không ghi quyết định & không xuất bản:** Hàm chỉ trả về đánh giá `{ ready, blocked, overrides, requiresHuman: true }`. Việc lưu audit log (bao gồm `overrides`), lưu quyết định duyệt, và xuất bản tệp thuộc tầng dịch vụ về sau.
- **Nguồn tin cậy cho `author_github_user_ids` và `deployed`:** Lớp gọi phải lấy danh sách tác giả và bản đang deploy từ cơ sở dữ liệu / bản ghi release đã xác minh, không lấy từ payload không tin cậy.
- **Giới hạn schema (fail-closed):**
  - `schema_version` cố định `1`; `release_version` theo SemVer; `target_sha` đúng 40 hex thường; `release_manifest_digest` đúng `sha256:<64 hex>`.
  - `artifacts` từ `1` đến `200` phần tử; `path` duy nhất, tối đa `512` ký tự, chỉ gồm `[A-Za-z0-9._/-]`, không bắt đầu/kết thúc bằng `/`, không chứa `..`, `.` segment hoặc `//`.
  - Mọi chuỗi đều từ chối ký tự null byte (`\u0000`) và mọi object schema dùng `.strict()`.

---

## 4. Quyết định của Owner (`D-2026-12-20-14` — ĐÃ CHỐT)

Owner (`residoken-wq`) đã chốt các câu hỏi dưới đây tại [`DECISION_LOG.md`](../governance/DECISION_LOG.md) (`D-2026-12-20-14`, ngày 20/12/2026):

1. **Ai được quyền duyệt tài liệu phát hành trước khi xuất bản? → ĐÃ CHỐT: Q1 = B**
   - *Quyết định:* Owner hoặc `org_admin` trong allowlist và không phải tác giả. (Áp dụng qua `eligible_reviewer_github_user_ids` trong P9-05B.)
2. **Có cho phép tác giả = người duyệt (self-review) khi dự án chỉ có 1 người vận hành hay không? → ĐÃ CHỐT: Q2 = B**
   - *Đã thay bằng `D-2026-12-31-11`: không cho tự duyệt, không còn ngoại lệ.* Nội dung cũ để tra cứu:
   - *Quyết định:* Cho phép ngoại lệ tự duyệt khi được bật bằng cấu hình; bắt buộc có người override (không phải tác giả) và ghi audit. (Áp dụng qua `self_review_exception` và `overrides` trong P9-05B; khác đề xuất ban đầu A.)
3. **Nơi lưu trữ artifact tài liệu đã duyệt (immutable storage) là ở đâu? → ĐÃ CHỐT: Q3 = A**
   - *Quyết định:* Đính kèm vào GitHub Release theo tag + lưu manifest và SHA-256 trong PostgreSQL Control Center (thuộc task tích hợp P9-05 sau).

---

## Owner đã xác nhận (`D-2026-12-20-14`)

- [x] Xác nhận schema `DocArtifactManifestSchema` và 6 mã chặn ban đầu của `DOC_PUBLISH_BLOCKED_REASONS` (P9-05B bổ sung 2 mã `reviewer_not_eligible`, `self_review_exception_invalid` ở cuối mảng).
- [x] Trả lời 3 câu hỏi tại mục 4 (`Q1 = B`, `Q2 = B`, `Q3 = A`) tại `D-2026-12-20-14`.
- [x] Xác nhận quy tắc bắt buộc lớp gọi phải lọc bỏ review của bot / `claude-review`.
