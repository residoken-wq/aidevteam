# AI Dev Team: Chính sách Release & Human Approval (bản nháp v1.0.3)

| Thuộc tính | Giá trị |
|---|---|
| Policy ID | `ai-dev-team-release-governance` |
| Phiên bản | `1.0.3` (thay `1.0.2`) |
| Người soạn | Claude (AI), ngày 06/12/2026 |
| Trạng thái | **BẢN NHÁP, CHƯA CÓ HIỆU LỰC.** Bản đang có hiệu lực là `docs/operations/RELEASE_POLICY.md` (1.0.2) |
| File cấu hình đi kèm | `policies/proposals/approval-policy-v1.0.3.yaml` |

> Bản này giữ **nguyên** toàn bộ 1.0.2 và chỉ thêm hai quyết định Owner ngày 06/12/2026. Tài liệu dưới đây chỉ liệt kê phần thay đổi. Khi kích hoạt, văn bản đầy đủ = 1.0.2 + các thay đổi này.

## 1. Thay đổi so với 1.0.2

| # | Mục 1.0.2 | Thay đổi | Nguồn |
|---|---|---|---|
| 1 | §4 Kênh duyệt; YAML `approval_channel` | `<release_manifest_digest>` trong lệnh `/approve-*` là **digest của manifest JSON chuẩn hoá** (`computeReleaseManifestDigest`, P6-02), dạng `sha256:<64 hex>`. Không còn dùng SHA-256 của file `RELEASE_MANIFEST.md`. YAML: `release_manifest_digest: json_canonical_sha256` | D-2026-12-06-02 |
| 2 | §4; YAML `approval_channel` | Manifest JSON phải được **đăng ký vào bảng `release_manifests`** (lệnh `admin release manifest create`) **trước** khi Owner comment. File `.md` chỉ là bản đọc và phải in digest JSON. YAML: `manifest_registered_before_approval: true` | D-2026-12-06-02 |
| 3 | §8, §9 "chưa cấu hình"; YAML `audit.notification_channels` | Kênh thông báo là **email**. Server gửi email tới Owner mỗi khi xác minh một comment `/approve-*`, dù hợp lệ hay bị từ chối. Email **chỉ báo tin**, không bao giờ là kênh duyệt (`chat_or_notification_is_approval: false` giữ nguyên). YAML: `notification_channels: [email]` | D-2026-12-06-01, O-08 |

**Giữ nguyên như 1.0.2:**
- mọi literal an toàn;
- train 14:00, TTL 120 phút, không staging, UAT sau deploy;
- danh sách gate và trigger rủi ro cao;
- `owner_absence.alternate_approver: null`;
- `verification.backend_automated: optional`.

## 2. Hệ quả khi kích hoạt

- `RELEASE_APPROVAL_VERIFY_ENABLED` (P6-05) **được phép bật** khi đủ cả ba điều kiện:
  1. 1.0.3 có hiệu lực;
  2. gửi email thông báo đã chạy được trên production;
  3. Owner quyết định bật.

  Bật là quyết định riêng, không tự động theo policy.
- Release đầu tiên sau khi kích hoạt dùng digest JSON. Hồ sơ 0.1–0.3 giữ nguyên digest `.md` đã duyệt.
- Evaluator cần hỗ trợ `1.0.3` (task code riêng, như P6-01b): thêm 2 khoá vào schema strict, khoá `release_manifest_digest` bằng `z.literal("json_canonical_sha256")`, và `notification_channels` chỉ nhận giá trị trong danh sách đã biết (`email`).

## 3. Cách kích hoạt (như 1.0.2)

1. Owner đọc và duyệt bản nháp này (merge PR đề xuất).
2. PR kích hoạt:
   - đưa YAML vào `policies/approval-policy.yaml`, văn bản đầy đủ vào `docs/operations/RELEASE_POLICY.md`;
   - lưu 1.0.2 vào `archive/`;
   - evaluator chỉ nạp `1.0.3`;
   - ghi quyết định vào DECISION_LOG.
3. Trạng thái chỉ được ghi `ENFORCEMENT_VERIFIED` khi test P6-12 pass.

## Owner cần kiểm tra
- [ ] Ba thay đổi ở mục 1 đúng ý anh/chị.
- [ ] Đồng ý rằng bật xác minh tự động vẫn là quyết định riêng sau khi email chạy được (mục 2).
