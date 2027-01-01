# ADR-016: Cho platform tự chạy agent bằng Google Gemini

- **Trạng thái:** `PROPOSED`. Owner duyệt bằng việc merge PR của ADR này.
- **Ngày:** 25/12/2026
- **Người soạn:** Claude (AI)
- **Yêu cầu:** Owner chọn "Lập ADR tích hợp agy tự động" trên form trong phiên 25/12/2026 (D-2026-12-25-05).
- **Liên quan:**
  - O-06, D-2026-11-30-14, R-30, `docs/operations/AGY_TERMS_INQUIRY.md`, `docs/operations/PROVIDER_COMPLIANCE.md`;
  - ADR-010 §2.3 (runtime subscription chỉ chạy `assisted`), ADR-013 (worker `sdk_agent`), ADR-015 (key mã hoá trên UI).

---

## 1. Bối cảnh (code tại `43abbb6`)

| Thành phần | Hiện trạng |
|---|---|
| Provider account `google` | Chỉ là bản ghi kiểm kê và giấy phép. Resolver key chỉ nhận `provider = 'anthropic'` (`provider-secret-resolver.ts`) |
| Worker tự động | `WORKER_TYPES = ["mock", "remote_coding", "sdk_agent"]`. Cả hai loại thật đều gọi Claude |
| Adapter | `ProviderAdapter` (`apps/api/src/providers/provider-adapter.ts`) chỉ có một cài đặt: `ClaudeCodingAdapter`, đề xuất patch dạng unified diff và không chạy lệnh |
| Code agy CLI | `packages/worker-runtime/src/agy/` (argv, env allowlist, stream-json, outcome) chỉ test bằng mock. `AGY_REAL_EXECUTION_ALLOWED = false`: gọi thật thì báo lỗi `execution_gated` |
| Điều khoản | `internal_data_approval: APPROVED` (PACE), `provider_terms: UNVERIFIED`. Thư hỏi Google (`AGY_TERMS_INQUIRY.md`) vẫn là **BẢN NHÁP, CHƯA GỬI** |
| R-30 | Nhân viên Google trả lời trên forum (không ràng buộc pháp lý): chạy `agy` headless chỉ được hỗ trợ cho một người dùng cá nhân. Tự động hoá quy trình được hướng sang **Gemini API key** hoặc Antigravity Automations |

Từ bảng trên: chạy agy bằng **tài khoản thuê bao cá nhân** trên server để phục vụ nhiều org là cách dùng có rủi ro vượt điều khoản cao nhất.

## 2. Các phương án

| Phương án | Mô tả | Điều khoản | Kỹ thuật | Kết luận |
|---|---|---|---|---|
| **A. Adapter Gemini API (key trả phí)** | Thêm `GeminiCodingAdapter` cài `ProviderAdapter`, cùng mô hình với `ClaudeCodingAdapter` (đề xuất patch, không chạy lệnh). Key theo org lưu bằng ADR-015 (`db:`) | Điều khoản thương mại của Gemini API là nhánh mà R-30 được hướng tới. Vẫn phải đọc và ghi link điều khoản chính thức (**UNVERIFIED**) | Dùng lại ngân sách theo org, audit, resolver, mã hoá key. Không cần đăng nhập trình duyệt trên server | **Đề xuất** |
| B. agy CLI headless trên runner, đăng nhập thuê bao | Mở `AGY_REAL_EXECUTION_ALLOWED`, thêm worker type `agy`, chạy trong gVisor như `sdk_agent` | **Bị chặn** cho tới khi có trả lời bằng văn bản của Google cho phép (D-2026-11-30-14) | Credential đăng nhập nằm trong HOME, khó tách theo org. Cờ CLI chưa xác minh (CLAUDE.md §6.2-2) | Giữ GATED. Chỉ xem lại khi có văn bản của Google |
| C. Antigravity Automations | Dịch vụ tự động hoá của Google | Chưa đọc tài liệu (**UNVERIFIED**) | Chưa rõ API | Không chọn lúc này. Nghiên cứu khi Owner yêu cầu |
| D. Giữ chế độ `assisted` | Người dùng tự chạy Gemini/agy trên máy mình | Không đổi | Không đổi | Vẫn giữ song song với A |

## 3. Quyết định đề xuất (phương án A)

### 3.1 Adapter

- `GeminiCodingAdapter` cài `ProviderAdapter`:
  - nhận cùng `CodingPatchInput`, trả `CodingPatchProposal`;
  - kiểm tra kết quả bằng `verifyCodingPatch` như adapter Claude;
  - khai báo `metadata` chỉ đọc, đóng băng (`id`, `provider`, `capabilities: ["propose_patch"]`, `auth`, `license` với điều khoản ghi `UNVERIFIED` tới khi xong GEM-0) theo `AdapterMetadataSchema` (`apps/api/src/providers/provider-adapter.ts`); `buildCodingAdapterRegistry` kiểm khớp `provider`, schema hợp lệ và capability `propose_patch` lúc khởi động (fail closed).
- **Không** cho model chạy lệnh hay dùng tool ở giai đoạn này: chỉ đề xuất patch. Việc áp patch, chạy test và mở PR vẫn do pipeline `remote_coding` hiện có làm.
- **Prompt:**
  - tách phần chỉ dẫn hệ thống khỏi dữ liệu không tin cậy (thẻ `<untrusted_task_data>`, như `CODING_SYSTEM_PROMPT`);
  - không đưa secret hay dữ liệu cá nhân vào prompt.
- **Thư viện:** SDK chính thức của Google cho Gemini API (dự kiến `@google/genai`). Tên gói, phiên bản, license, cách gọi structured output và cách tính token đều **UNVERIFIED**, phải đối chiếu tài liệu chính thức khi làm GEM-1, sau đó pin trong lockfile.

### 3.2 Key và quyền

- Key Gemini của org lưu bằng ADR-015: `org_admin` nhập trên UI, cần step-up passkey, lưu `secret_ref = db:<id>`.
- Resolver mở rộng cho `provider = 'google'`, giữ đủ các điều kiện:
  - cùng org;
  - giấy phép `approved`;
  - chưa lưu trữ;
  - fail closed khi lỗi.
- **Không fallback** sang key mặc định cho provider `google`. Instance không có key Gemini mặc định.
- Tài khoản `google` dùng cho `assisted` và tài khoản dùng Gemini API phân biệt bằng trường mới `usage_mode` (`assisted` | `api`). UI chỉ hiện ô nhập key khi `usage_mode = api`.

### 3.3 Ngân sách và chi phí

- Ghi `provider_usage` với `provider = 'google'`. Ngân sách theo org (ADR-010 §2.1) cần thêm hạn mức cho `google`. Không có hạn mức thì từ chối.
- Bảng giá Gemini đặt trong pricing table, có nguồn và ngày đối chiếu. Giá chưa xác minh thì ghi `UNVERIFIED` và **không** bật adapter.

### 3.4 Chọn adapter cho agent

- Agent gắn provider account `google` có `usage_mode = api` thì dùng `GeminiCodingAdapter`; tài khoản `anthropic` thì dùng adapter Claude như hiện nay.
- Cờ `GEMINI_CODING_ENABLED`, mặc định `false`. Bật trên production cần Owner duyệt riêng.

### 3.5 agy CLI (phương án B) vẫn GATED

- Giữ nguyên `AGY_REAL_EXECUTION_ALLOWED = false` và D-2026-11-30-14.
- Agy trên máy điều phối của đội dev (agy1) vẫn chạy theo O-06 và không liên quan tới platform.
- Nếu Google trả lời bằng văn bản là cho phép: soạn ADR riêng cho worker type `agy`, cách ly như `sdk_agent` (gVisor, mạng `none` + relay) và giải quyết việc tách credential theo org.

## 4. Rủi ro

- **Điều khoản Gemini API:** cần Owner hoặc PACE đọc và xác nhận điều khoản thương mại, cùng chính sách dữ liệu (có dùng dữ liệu để huấn luyện không, theo gói) trước khi bật. Claude không tự kết luận về pháp lý.
- **Chất lượng patch khác Claude:** pipeline vẫn chạy test và người vẫn review PR. Không tự merge dựa trên kết quả của adapter.
- **Thêm dependency SDK:** ghi lý do, pin phiên bản, kiểm tra SCA (`pnpm audit`).

## 5. Kế hoạch triển khai

| Task | Nội dung | Phụ thuộc | Review |
|---|---|---|---|
| **GEM-0** | Owner/PACE: (1) quyết định gửi hay bỏ thư `AGY_TERMS_INQUIRY.md`; (2) đọc và xác nhận điều khoản Gemini API cùng gói sẽ dùng; (3) tạo key Gemini cho org thử | — | Owner (việc ngoài repo) |
| **GEM-1** | `GeminiCodingAdapter` + SDK chính thức; pricing; test bằng client giả (patch hợp lệ, JSON sai → FAILED, prompt injection trong dữ liệu task không đổi được chỉ dẫn, không lộ key) | ADR-016 ACCEPTED | Owner: providers, dependency |
| **GEM-2** | Cột `usage_mode` cho provider account + migration; resolver cho `google`; ngân sách `google` theo org; chọn adapter theo account; cờ `GEMINI_CODING_ENABLED` | SEC-1, GEM-1 | Owner: migration, `secret_ref`, config |
| **GEM-3** | UI: chọn `usage_mode`; ô nhập key chỉ hiện với `api` (dùng SEC-3); nhãn "Không cần" với `assisted` | SEC-3, GEM-2 | Owner |
| **GEM-4** | E2E thật với key Gemini của org thử (bằng chứng cho Owner), sau khi GEM-0 xong | GEM-0..3 | Owner |

## 6. Owner cần kiểm tra

- Chọn phương án A (Gemini API key) thay cho agy thuê bao trên server: có đồng ý không.
- Thư hỏi Google (`AGY_TERMS_INQUIRY.md`) vẫn chưa gửi. Gửi hay bỏ.
- Ai ở PACE xác nhận điều khoản và chính sách dữ liệu của Gemini API, và gói nào sẽ dùng.
- Hạn mức ngân sách `google` khởi tạo cho từng org.
