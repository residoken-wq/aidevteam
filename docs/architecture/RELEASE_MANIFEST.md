# Release Manifest bất biến & Digest ổn định (P6-02)

> **Trạng thái:** đã có schema (`ReleaseManifestV1Schema`), hàm chuẩn hoá thuần, bảng `release_manifests` (bất biến bằng trigger) và lệnh CLI admin; các bước approval/gate thuộc P6-05 trở đi.

## 1. Schema (`ReleaseManifestV1Schema`)

Schema `.strict()` trong `packages/contracts/src/release-manifest.ts` (mọi key lạ bị từ chối với `manifest_invalid`; `issues` chỉ trả đường dẫn trường, tối đa 10, không kèm giá trị):

| Trường | Ràng buộc |
|---|---|
| `manifest_version` | Giá trị cố định `1` |
| `project_slug` | Slug project (`^[a-z0-9][a-z0-9-]{1,62}$`) |
| `release_version` | Semver `^\d+\.\d+\.\d+$` |
| `kind` | `"release_train"` hoặc `"emergency_hotfix"` |
| `incident_id` | Bắt buộc và khác rỗng khi `kind = "emergency_hotfix"`; phải vắng mặt khi `release_train` |
| `target_sha` | `^[0-9a-f]{40}$` |
| `images` | Mảng 1–10 `{ name, ref }`; `name` `^[a-z0-9-]{1,40}$` không trùng; `ref` `^[a-z0-9./-]+@sha256:[0-9a-f]{64}$` (**bắt buộc theo digest, cấm tag**) |
| `pipeline_runs` | Mảng 1–10 `{ workflow, run_id }`; `run_id` `^\d{1,20}$` |
| `pull_requests` | Mảng số nguyên dương, không trùng, tối đa 500 |
| `migrations` | Mảng tên `^\d{4}_[a-z0-9_]+$`, không trùng, tối đa 200 |
| `rollback_plan` | Chuỗi 1–4000 ký tự |
| `policy_version` | Thuộc `KNOWN_POLICY_VERSIONS` (`1.0.1`, `1.0.2`; manifest cũ vẫn đọc được — so với policy đang hiệu lực bằng `manifestMatchesEffectivePolicy`) (`packages/contracts/src/release-policy.ts`) |

Không có trường thời gian trong manifest; `created_at` lưu ở bảng `release_manifests` và không đi vào digest.

## 2. Quy tắc chuẩn hoá xác định (`canonicalizeReleaseManifest`)

1. Chuẩn hoá mọi chuỗi (key và giá trị string) sang Unicode **NFC**.
2. Sắp xếp các mảng tập hợp trước khi tuần tự hoá:
   - `images` theo `name` (thứ tự mã Unicode);
   - `pipeline_runs` theo `workflow`, rồi `run_id`;
   - `pull_requests` tăng dần theo giá trị số;
   - `migrations` theo chuỗi (thứ tự mã Unicode).
3. Sắp xếp key của mọi object theo thứ tự mã Unicode (code point).
4. Tuần tự hoá JSON không khoảng trắng; số chỉ là số nguyên an toàn (schema đã đảm bảo).
5. Tính digest: `sha256:` + hex chữ thường của SHA-256 trên UTF-8 của chuỗi canonical.

> **Lưu ý chuẩn hoá:** Cách làm này dựa trên ý tưởng của **RFC 8785 (JCS)**, giới hạn ở tập kiểu của `ReleaseManifestV1Schema` (object, mảng, chuỗi, số nguyên). **Không** khẳng định tương thích JCS đầy đủ với kiểu JSON tổng quát.

## 3. Lưu trữ bất biến & CLI admin

- Bảng `release_manifests` (migration `0031_release_manifests`) dùng FK ghép `(project_id, org_id)` tới `projects`, ràng buộc `UNIQUE (project_id, digest)`, giới hạn `canonical_json` ≤ 256 KiB và trigger `forbid_mutation()` chặn `UPDATE`, `DELETE`, `TRUNCATE`.
- Lệnh CLI (`packages/db/src/admin-cli.ts`):
  - Tạo (idempotent trên `(project_id, digest)`, ghi audit `admin.release_manifest_created` khi tạo mới, yêu cầu `github_user_id` trong allowlist):
    ```bash
    DATABASE_URL=… pnpm --filter @aidevteam/db admin release manifest create <org_slug> <project_slug> <file.json> <github_user_id>
    ```
  - Xem và kiểm chứng tính toàn vẹn:
    ```bash
    DATABASE_URL=… pnpm --filter @aidevteam/db admin release manifest show <org_slug> <project_slug> <digest>
    ```
  - Liệt kê (mới nhất trước):
    ```bash
    DATABASE_URL=… pnpm --filter @aidevteam/db admin release manifest list <org_slug> <project_slug>
    ```

## 4. Cách tính lại digest bằng tay

Lấy dòng đầu tiên (`canonical_json`) từ lệnh `release manifest show` (hoặc lưu vào biến/file không thêm ký tự xuống dòng) rồi băm UTF-8 bằng `sha256sum` hoặc `node -e`:

```bash
# Ví dụ lấy dòng 1 (canonical_json) từ lệnh show và tính lại digest:
CANONICAL=$(DATABASE_URL=… pnpm --silent --filter @aidevteam/db admin release manifest show <org_slug> <project_slug> <digest> | head -n 1)
printf '%s' "$CANONICAL" | sha256sum | awk '{print "sha256:" $1}'
# Hoặc bằng Node.js:
node -e 'const {createHash}=require("node:crypto"); console.log("sha256:"+createHash("sha256").update(process.argv[1],"utf8").digest("hex"));' "$CANONICAL"
```
