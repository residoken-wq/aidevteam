# Bảng kiểm Go/No-Go trước khi Owner duyệt release (`evaluateGoNoGo`)

> Phạm vi tài liệu: mô tả hàm thuần `evaluateGoNoGo` trong [`packages/contracts/src/release-go-no-go.ts`](../../packages/contracts/src/release-go-no-go.ts) (P10-05A).
> Hàm này **chỉ đánh giá đọc-only (advisory)**, luôn trả `requiresHuman: true`, không gọi mạng/AI/DB, không ghi approval và không thay thế quyết định của Owner.

## 1. Vị trí trong quy trình release

```text
[1] Đóng băng manifest.json + đăng ký vào bảng release_manifests (runbook A8)
        │
        ▼
[2] CI (ci + build-image) xanh trên target_sha
        │
        ▼
[3] Bảng kiểm Go/No-Go: evaluateGoNoGo(input)  ◄── ĐÂY (trước Owner duyệt)
        │  - Hỗ trợ kiểm tra SHA, digest, đăng ký manifest, CI, rollback/backup,
        │    migration, high-risk, release train và ngoại lệ có văn bản.
        │  - Kết quả chỉ là gợi ý GO / NO_GO cho người quyết định (requiresHuman: true).
        ▼
[4] Owner duyệt trên PR manifest: /approve-uat <digest>, /approve-production <digest>
        │
        ▼
[5] Chốt chặn lúc deploy: admin release gate (evaluateDeployGate, P6-08)
        │  - Kiểm tra tại thời điểm deploy: digest, target_sha, images, pipelineRunId,
        │    effective policy, trạng thái train/hotfix và biên nhận approval còn TTL.
        ▼
[6] Deploy production (operator chạy release.sh)
```

### Khác biệt giữa `evaluateGoNoGo` và `admin release gate` (`evaluateDeployGate`)

| Tiêu chí | `evaluateGoNoGo` (P10-05A) | `admin release gate` / `evaluateDeployGate` (P6-08) |
|---|---|---|
| **Thời điểm** | **Trước** khi Owner comment `/approve-uat` hoặc `/approve-production` | **Tại thời điểm deploy** (sau khi Owner đã comment duyệt) |
| **Mục đích** | Tổng hợp bằng chứng & độ sẵn sàng để Owner xem trước khi duyệt | Cưỡng chế hợp lệ trước khi chạy deploy trên VPS |
| **Đầu vào chính** | Manifest, digest khai báo & đã đăng ký, trạng thái CI (`ci`, `build-image`), evidence (rollback/backup/migration/high-risk), `exceptions`, `train` | Policy hiệu lực, manifest, digest lưu DB, deploy request (SHA, images, `pipelineRunId`), approval receipts + TTL, trạng thái train/hotfix |
| **Biên nhận approval** | Chưa cần (chạy trước bước duyệt) | Bắt buộc có approval production hợp lệ, chưa hết `ttl_minutes` |
| **Tác động** | Hàm thuần trong `@aidevteam/contracts`, không đụng DB/mạng | Chạy qua CLI DB (`admin release gate`) và ghi audit |

## 2. Quy tắc fail-closed và đầu ra

`evaluateGoNoGo(input)` xác thực toàn bộ đầu vào bằng `GoNoGoInputSchema` (Zod `.strict()`, từ chối ký tự null `\u0000`, `target_sha`/`head_sha` đúng 40 ký tự hex chữ thường, digest đúng `sha256:` + 64 hex chữ thường) và trả về:

```ts
{
  verdict: "GO" | "NO_GO",
  reasons: string[],            // danh sách mã lỗi đã sắp xếp cố định (deterministic)
  exceptions_applied: string[], // danh sách id ngoại lệ hợp lệ đã được áp dụng
  requiresHuman: true           // luôn luôn true
}
```

Mọi lỗi schema hoặc sai lệch dữ liệu đều fail-closed về `NO_GO`.

## 3. Bảng mã kết quả (`reasons`)

| Mã (`reason`) | Điều kiện kích hoạt | Có được miễn? |
|---|---|---|
| `input_invalid` | Payload không hợp lệ theo `GoNoGoInputSchema` (thiếu trường, thừa trường `.strict()`, `\u0000`, sai định dạng SHA/digest/ngày/giờ, trùng workflow trong `ci`, mô tả ngoại lệ ngoài `10..500` ký tự) | **Không** |
| `digest_mismatch` | `computeReleaseManifestDigest(manifest) !== manifest_digest_claimed` | **Không** |
| `manifest_not_registered` | `registered_digest === null` (manifest chưa được đăng ký trong `release_manifests`) | **Không** |
| `registered_digest_mismatch` | `registered_digest` khác `computeReleaseManifestDigest(manifest)` | **Không** |
| `ci_missing:<name>` | Thiếu workflow bắt buộc (`ci` hoặc `build-image`) trong `input.ci` | **Không** |
| `ci_not_success:<name>` | `conclusion` của workflow bắt buộc là `failure`, `cancelled` hoặc `pending` | **Không** |
| `ci_sha_mismatch:<name>` | `head_sha` của workflow bắt buộc khác `manifest.target_sha` | **Không** |
| `ci_run_mismatch:<name>` | `manifest.pipeline_runs` có ghi `workflow === <name>` nhưng `run_id` trong `input.ci` không khớp | **Không** |
| `rollback_plan_missing` | `evidence.rollback_plan_present === false` hoặc `manifest.rollback_plan` rỗng sau trim | **Không** |
| `backup_plan_missing` | `evidence.backup_plan_present === false` | **Có** (chỉ khi có ngoại lệ hợp lệ) |
| `migrations_unknown` | `evidence.migrations_additive === null` (chưa xác định tính tương thích additive) | **Có** (chỉ khi có ngoại lệ hợp lệ) |
| `migrations_not_additive` | `evidence.migrations_additive === false` (migration phá huỷ / không additive) | **Không** |
| `high_risk_not_acknowledged` | `evidence.high_risk_triggers.length > 0` nhưng `evidence.high_risk_acknowledged === false` | **Không** |
| `train_missing` | `manifest.kind === "release_train"` nhưng `train === null` (lưu ý: `emergency_hotfix` cho phép `train === null`) | **Không** |

## 4. Danh sách không được miễn (`NON_WAIVABLE_REASONS`) và quy tắc ngoại lệ

> **D-2026-12-09-05:** mỗi exception miễn **đúng một** lý do, ghi bằng `id` là mã lý do (`migrations_unknown` hoặc `backup_plan_missing`) kèm `decision_ref` hợp lệ. Exception có `id` tự do không miễn gì. Muốn miễn cả hai lý do thì ghi hai exception.

Hằng số `NON_WAIVABLE_REASONS` trong [`packages/contracts/src/release-go-no-go.ts`](../../packages/contracts/src/release-go-no-go.ts) khoá cứng các mã **không bao giờ được bỏ qua**, kể cả khi có bản ghi ngoại lệ:

- Toàn vẹn manifest & đăng ký: `input_invalid`, `digest_mismatch`, `manifest_not_registered`, `registered_digest_mismatch`.
- Bằng chứng CI bắt buộc (`ci`, `build-image`): `ci_missing:ci`, `ci_missing:build-image`, `ci_not_success:ci`, `ci_not_success:build-image`, `ci_sha_mismatch:ci`, `ci_sha_mismatch:build-image`, `ci_run_mismatch:ci`, `ci_run_mismatch:build-image` (và mọi mã bắt đầu bằng `ci_`).
- An toàn vận hành bắt buộc: `rollback_plan_missing`, `migrations_not_additive`, `high_risk_not_acknowledged`, `train_missing`.

### Điều kiện để miễn `migrations_unknown` hoặc `backup_plan_missing`

Chỉ hai mã trong `WAIVABLE_REASONS` (`migrations_unknown`, `backup_plan_missing`) được xem xét bỏ qua khi có ít nhất một mục trong `exceptions` thoả mãn đồng thời:

1. `decision_ref` khớp đúng biểu thức `^D-\d{4}-\d{2}-\d{2}-\d{2}$` (ví dụ `D-2026-12-08-01`).
2. `description` sau trim có độ dài `10..500` ký tự, không chứa `\u0000`.
3. `decided_by_github_user_id` là số nguyên dương.
4. `id` không nằm trong `NON_WAIVABLE_REASONS` (và không bắt đầu bằng `ci_`). Nếu `id` đặt trùng tên một mã trong `WAIVABLE_REASONS` (ví dụ `migrations_unknown`), ngoại lệ đó chỉ miễn đúng mã tương ứng.

## 5. Chạy trong `pnpm release:dossier` (`P10-05B`)

`scripts/release-dossier.mjs` gọi `evaluateGoNoGo` khi soạn nháp và in kết quả ở §9 của hồ sơ. Chỉ những gì script đọc được mới được coi là có; phần còn lại truyền `null`/`false`:

| Trường đầu vào | Giá trị script truyền | Lý do luôn hoặc có thể xuất hiện |
|---|---|---|
| `manifest`, `manifest_digest_claimed` | Manifest và digest vừa tạo. Hai giá trị cùng nguồn nên `digest_mismatch` không phát hiện được sửa đổi về sau | — |
| `registered_digest` | `null` (nằm trong DB production) | `manifest_not_registered` (luôn có) |
| `ci` | Run `ci` và `build-image` từ GitHub API, `head_sha` do GitHub trả về. Thiếu `head_sha` thì bỏ run đó | `ci_missing:*`, `ci_sha_mismatch:*` |
| `evidence.rollback_plan_present` | `true` chỉ khi đọc được image api và web của bản trước | `rollback_plan_missing` |
| `evidence.backup_plan_present` | `false` (chưa có bằng chứng backup) | `backup_plan_missing` (luôn có) |
| `evidence.migrations_additive` | `true` khi danh sách migration không đổi so với bản trước, ngược lại `null` | `migrations_unknown` |
| `evidence.high_risk_*` | Schema không có giá trị "chưa biết", nên truyền trigger `not_assessed_by_release_dossier` và `acknowledged: false` | `high_risk_not_acknowledged` (luôn có) |
| `exceptions` | `[]` (ngoại lệ do người quyết định) | — |
| `train` | `null`, kể cả khi có `--window` (khung dự kiến, không phải train đã mở) | `train_missing` (luôn có) |

`evaluateGoNoGo` không có đầu vào approval. Hồ sơ ghi riêng rằng approval UAT/production chưa có; approval production do `admin release gate` kiểm lúc deploy.

## 6. Câu hỏi cần Owner chốt

1. **Q1 — Điều kiện bổ sung trong bảng kiểm:** Ngoài các kiểm tra hiện có (`manifest` digest + đăng ký, `ci`, `build-image`, rollback/backup, migration, high-risk, release train), Owner có muốn bổ sung điều kiện nào khác trước khi comment `/approve-*` không (ví dụ: trạng thái job `e2e` trên PR cuối cùng, kết quả kiểm tra `ruleset:evidence` / `branch_protection`, hoặc kiểm tra cờ tính năng trong `app.env`)?
2. **Q2 — Thẩm quyền ghi ngoại lệ (`decided_by_github_user_id`):** Ai được phép ký ngoại lệ trong `exceptions`: chỉ mình Owner (`owner_decision.github_owner_user_id`), hay bao gồm cả `owner_absence.alternate_approver` / `org_admin` trong allowlist?

## 7. Tham chiếu

- Mẫu tổng hợp đánh giá RC cho pilot: [`docs/operations/RC_EVALUATION.md`](RC_EVALUATION.md).
