# ADR-011: GitHub App installation theo org

- **Trạng thái:** `ACCEPTED` (soạn theo D-2026-12-21-21; Owner duyệt bằng việc merge PR #332 ngày 22/12/2026, D-2026-12-22-02)
- **Ngày:** 21/12/2026
- **Người soạn:** Claude (AI)
- **Liên quan:**
  - [Plan đa tổ chức v1.1](proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md) mục 1 (F-02)
  - `docs/reports/MO-02_TENANT_SCOPE_INVENTORY.md` bảng B và C.3
  - [REAL_AGENT_RUN.md](REAL_AGENT_RUN.md)

---

## 1. Bối cảnh (code tại `af1cc56`)

- `config.ts:490` và `worker-config.ts` đọc **một** `GITHUB_APP_INSTALLATION_ID` cho cả instance. Token installation, đồng bộ repo và tạo PR nháp đều dùng installation này.
- `github_webhook_deliveries` và các bảng cache `github_*` (migration 0024, 0025) không có `org_id`. Liên kết tới org chỉ qua `project_repositories`.
- `project-github.controller.ts:331` lấy `max(received_at)` từ webhook của **mọi** org.
- Cooldown và lock đồng bộ repo (`installation-repo-sync.service.ts:201`) dùng chung toàn instance.
- Webhook xác minh HMAC bằng một `GITHUB_WEBHOOK_SECRET`.

## 2. Quyết định đề xuất

### 2.1 Mô hình

- Vẫn **một GitHub App** (một App ID, một private key, một webhook secret) cho cả instance. Mỗi org cài App lên tài khoản hoặc tổ chức GitHub của mình, tạo ra **installation riêng**.
- Bảng mới:

  ```text
  org_github_installations(
    org_id → orgs, installation_id bigint UNIQUE,
    account_login, account_id, created_by_user_id, created_at, revoked_at
  )
  ```

  - Một installation thuộc **đúng một** org (`installation_id` unique).
  - Một org có thể có nhiều installation.
- **Chỉ Platform Operator** gắn installation vào org (qua admin CLI, có ghi audit), sau khi xác nhận với Org Owner.
- `github_repositories` thêm `installation_id`. Repo chỉ liên kết được với project khi installation của repo thuộc cùng org với project.

### 2.2 Dùng token

- Token installation luôn xin theo installation của org sở hữu run hoặc project, không theo cấu hình toàn cục.
- Token ngắn hạn, chỉ xin cho repo cần thiết (tham số `repositories` khi tạo installation token, nếu dùng được; `UNVERIFIED`, phải đối chiếu tài liệu GitHub lúc làm).
- Không lưu token lâu dài.
- `GITHUB_APP_INSTALLATION_ID` cũ giữ làm installation của **org mặc định** khi migrate, rồi bỏ khỏi config sau khi chuyển xong.

### 2.3 Webhook

- Định tuyến theo `installation.id` trong payload **đã xác minh HMAC**, tra `org_github_installations`. Installation không có trong bảng thì lưu delivery với `org_id = NULL`, không xử lý tiếp, và ghi audit.
- Không định tuyến theo tên owner hay repo trong payload.
- `github_webhook_deliveries` thêm `org_id` (nullable cho dữ liệu cũ). Truy vấn "webhook gần nhất" lọc theo org.
- Cooldown và lock đồng bộ repo theo org: khoá `github_repo_sync:<org_id>`, cooldown đọc audit của chính org đó.

### 2.4 Branch và ruleset

- Token installation có quyền theo repo, **không** giới hạn được theo branch. Việc chặn push vào `main` dựa vào ruleset trên repo của org.
- Checklist onboarding (plan v1.1 §4.7) bắt buộc Org Owner bật ruleset cho branch mặc định trước khi bật run thật. Control Center chỉ tạo **PR nháp**.

## 3. Phương án đã cân nhắc

| Phương án | Kết quả |
|---|---|
| A. Một App, installation theo org | **Đề xuất.** Ít cấu hình, đúng mô hình GitHub App |
| B. Mỗi org một GitHub App riêng | Không chọn: phải quản lý nhiều private key và webhook secret |
| C. Giữ một installation, giới hạn repo bằng allowlist trong DB | Không chọn: quyền thật trên GitHub vẫn dùng chung |

## 4. Migration

- Additive:
  - bảng `org_github_installations`;
  - cột `installation_id` trên `github_repositories`;
  - cột `org_id` trên `github_webhook_deliveries`.
- Backfill: installation hiện tại gắn vào org mặc định, **chỉ khi** Owner xác nhận org đó. Không đoán.

## 5. Test bắt buộc

- T03: webhook của installation thuộc org B không cập nhật dữ liệu của org A. Installation lạ không được xử lý.
- Liên kết repo của installation org B vào project org A → từ chối.
- Org A đồng bộ repo không làm org B bị `429 sync_cooldown`.
- `last_webhook_at` của project org A không phản ánh webhook của org B.
- T13: run không push được vào `main` (ruleset) và chỉ tạo PR nháp.

## 6. Owner cần kiểm tra

- Org mặc định nhận installation hiện tại.
- Quy trình Org Owner cài App và báo `installation_id` cho Platform Operator.
