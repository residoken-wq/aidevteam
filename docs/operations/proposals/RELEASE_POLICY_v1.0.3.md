# AI Dev Team: Chính sách Release & Human Approval (bản nháp v1.0.3)

| Thuộc tính | Giá trị |
|---|---|
| Policy ID | `ai-dev-team-release-governance` |
| Phiên bản | `1.0.3` (thay `1.0.2`) |
| Người soạn | Claude (AI), ngày 06/12/2026 |
| Trạng thái | **BẢN NHÁP, CHƯA CÓ HIỆU LỰC.** Bản đang có hiệu lực là `docs/operations/RELEASE_POLICY.md` (1.0.2) |
| File cấu hình đi kèm | `policies/proposals/approval-policy-v1.0.3.yaml` |

> Bản này giữ **nguyên** toàn bộ 1.0.2 và chỉ thêm hai quyết định Owner ngày 06/12/2026, cộng quyết định train 2 khung giờ và dung sai deploy sớm ngày 08/12/2026 (thay đổi #4, #5). Tài liệu dưới đây chỉ liệt kê phần thay đổi. Khi kích hoạt, văn bản đầy đủ = 1.0.2 + các thay đổi này.

## 1. Thay đổi so với 1.0.2

| # | Mục 1.0.2 | Thay đổi | Nguồn |
|---|---|---|---|
| 1 | §4 Kênh duyệt; YAML `approval_channel` | `<release_manifest_digest>` trong lệnh `/approve-*` là **digest của manifest JSON chuẩn hoá** (`computeReleaseManifestDigest`, P6-02), dạng `sha256:<64 hex>`. Không còn dùng SHA-256 của file `RELEASE_MANIFEST.md`. YAML: `release_manifest_digest: json_canonical_sha256` | D-2026-12-06-02 |
| 2 | §4; YAML `approval_channel` | Manifest JSON phải được **đăng ký vào bảng `release_manifests`** (lệnh `admin release manifest create`) **trước** khi Owner comment. File `.md` chỉ là bản đọc và phải in digest JSON. YAML: `manifest_registered_before_approval: true` | D-2026-12-06-02 |
| 3 | §8, §9 "chưa cấu hình"; YAML `audit.notification_channels` | Kênh thông báo là **email**. Server gửi email tới Owner mỗi khi xác minh một comment `/approve-*`, dù hợp lệ hay bị từ chối. Email **chỉ báo tin**, không bao giờ là kênh duyệt (`chat_or_notification_is_approval: false` giữ nguyên). YAML: `notification_channels: [email]` | D-2026-12-06-01, O-08 |
| 4 | §2 điểm 1, §3 bảng SEV3/SEV4, §6; YAML `release_train` | **Train 2 khung giờ: 09:00 và 14:00.** Mỗi project tối đa **2 lô/ngày**, mỗi khung tối đa **1 lô**. Mỗi lô vẫn một manifest, một approval riêng (TTL 120 phút tính từ comment), backup riêng. Giờ train vẫn là mốc gom lô, không phải lệnh deploy tự động. YAML: `execution_windows_local: ['09:00', '14:00']` thay `execution_time_local`, `batch_strategy: one_manifest_per_project_per_window`, `max_batches_per_project_per_day: 2` | D-2026-12-08-08 |
| 5 | §2 điểm 1; YAML `release_train` | **Dung sai deploy sớm 15 phút:** deploy được bắt đầu sớm hơn mốc khung train tối đa 15 phút; không có dung sai cho approval (TTL 120 phút giữ nguyên). YAML: `early_deploy_tolerance_minutes: 15` | D-2026-12-08-09 |

**Giữ nguyên như 1.0.2:**
- mọi literal an toàn;
- TTL 120 phút, không staging, UAT sau deploy (giờ train đổi ở #4);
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
- Thay đổi #4 cần code riêng **trước** khi kích hoạt: schema nhận `execution_windows_local` (danh sách `HH:MM`, 1–2 phần tử, không trùng); migration thêm khung giờ vào `release_trains` và đổi ràng buộc `UNIQUE (project_id, train_date)` thành `UNIQUE (project_id, train_date, train_window)`; CLI `admin release train open` nhận khung giờ, từ chối khung không có trong policy và lô thứ 3 trong ngày; gate lúc deploy (P6-08) kiểm khung giờ. Thiếu phần này thì PR kích hoạt phải bị chặn (fail closed: evaluator 1.0.2 không nhận `execution_windows_local`).

## 3. Cách kích hoạt (như 1.0.2)

1. Owner đọc và duyệt bản nháp này (merge PR đề xuất).
2. PR kích hoạt:
   - đưa YAML vào `policies/approval-policy.yaml`, văn bản đầy đủ vào `docs/operations/RELEASE_POLICY.md`;
   - lưu 1.0.2 vào `archive/`;
   - evaluator chỉ nạp `1.0.3`;
   - ghi quyết định vào DECISION_LOG.
3. Trạng thái chỉ được ghi `ENFORCEMENT_VERIFIED` khi test P6-12 pass.

## Owner cần kiểm tra
- [ ] Năm thay đổi ở mục 1 đúng ý anh/chị, nhất là #4 (2 khung 09:00/14:00, tối đa 2 lô/ngày, mỗi khung 1 lô) và #5 (deploy sớm tối đa 15 phút).
- [ ] Đồng ý rằng bật xác minh tự động vẫn là quyết định riêng sau khi email chạy được (mục 2).
