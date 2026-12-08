# AI Dev Team: Chính sách Release & Human Approval (v1.0.2)

| Thuộc tính | Giá trị |
|---|---|
| Policy ID | `ai-dev-team-release-governance` |
| Phiên bản | `1.0.2` (thay `1.0.1`) |
| Người soạn | Claude (AI), ngày 05/12/2026, theo yêu cầu Owner "soạn v1.0.2" |
| Múi giờ | `Asia/Ho_Chi_Minh` |
| Trạng thái | **ĐÃ PHÊ DUYỆT — CÓ HIỆU LỰC từ 05/12/2026** (D-2026-12-05-07). Owner duyệt bản nháp ở PR #118 và bản có hiệu lực ở PR kích hoạt. Enforcement: `IMPLEMENTATION_PENDING` cho tới khi test §10 pass. Bản 1.0.1 lưu ở `docs/operations/archive/RELEASE_POLICY_v1.0.1.md` |

> **Vì sao bản này do Claude soạn.** Văn bản v1.0.2 gốc chưa từng có trong repo (`SOURCE_MISSING`, `docs/reports/SOURCE_INVENTORY.md`). Owner chọn "soạn v1.0.2" ngày 05/12/2026.
>
> Bản này lấy 1.0.1 làm gốc và **chỉ thêm những gì Owner đã quyết định, có ghi trong `DECISION_LOG.md` hoặc `CLAUDE.md`**. Mỗi thay đổi có mã quyết định ở mục 9. Điểm nào chưa có quyết định thì giữ như 1.0.1 hoặc ghi `CHƯA CẤU HÌNH`.
>
> Bản này **có thể khác** bản v1.0.2 mà Owner từng thống nhất nhưng không lưu lại. Nếu Owner nhớ điểm nào khác, sửa trước khi duyệt.

File cấu hình đi kèm: `policies/approval-policy.yaml`.

## 1. Quyết định chính thức của Owner (giữ từ 1.0.1)

1. **Release train mỗi ngày 01 lần**, lúc **14:00** (`Asia/Ho_Chi_Minh`). Mỗi project gom các thay đổi thông thường đã đạt điều kiện vào **một** release manifest, trình Owner duyệt trước khi triển khai production.
2. **SEV1/SEV2 làm hotfix riêng**, không chờ release train. **Bắt buộc Owner duyệt riêng trước production.** Không dùng lại approval của release train.
3. AI được lập kế hoạch, code, review và chuẩn bị release. **AI không được tự duyệt, không tự deploy production.** Deploy production do người vận hành làm.

Giờ 14:00 là **mốc gom lô và chuẩn bị hồ sơ**, không phải lệnh deploy tự động.

## 2. Môi trường: không dùng staging

- Toàn dự án **không dùng staging**, vì chỉ có một người sử dụng (D-2026-12-02-03).
- Gate `staging_verified` của 1.0.1 được thay bằng các biện pháp bù đã áp dụng cho Release 0.1 và 0.2 (phiếu `docs/releases/0.1/EXCEPTION_RELEASE_0.1.md`, E-1). Cả bốn bước đều bắt buộc:

| Gate mới | Nội dung |
|---|---|
| `ci_passed_on_target_sha` | CI xanh trên **đúng** `target_sha`: unit, integration, E2E, SCA, quét secret |
| `deploy_dry_run_passed` | Chạy deploy ở chế độ dry-run trên VPS trước lần deploy thật |
| `pre_deploy_backup_taken` | Backup DB trước khi migrate/deploy, ghi tên file và checksum |
| `production_healthcheck_passed` (sau deploy) | Health check; script deploy tự rollback container khi health lỗi |

- **UAT làm trên production, ngay sau deploy** (E-2), bằng dữ liệu giả, trước khi dùng thật hay mời thêm người. UAT fail thì rollback theo manifest.

Khi có thêm người dùng hoặc khách hàng thật, việc dùng staging phải được xem xét lại bằng một phiên bản policy mới.

## 3. Ma trận release

| Loại | Nhịp | Ai duyệt production | Bằng chứng cần có |
|---|---|---|---|
| SEV3/SEV4 | 01 lô/ngày/project, 14:00 | Owner, duyệt manifest của lô | CI trên target SHA, `claude-review`, dry-run, backup, rollback plan; sau deploy: health check, UAT |
| SEV1/SEV2 | Hotfix ngay khi đủ điều kiện | Owner duyệt **riêng từng hotfix** | Incident ID, severity, targeted QA, backup, rollback, approval |
| Thay đổi rủi ro cao | Theo phạm vi, approval riêng | Owner | Đánh giá ảnh hưởng, kiểm soát bổ sung |

**Thay đổi rủi ro cao** gồm: auth/phân quyền, credential/secret, migration DB phá huỷ hoặc không tương thích, dữ liệu nhạy cảm hoặc production, hạ tầng quan trọng, ảnh hưởng bảo mật/riêng tư, và **mới**: thanh toán/tính phí (`payment_or_billing`), cách ly multi-tenant (`multi_tenant_isolation`) (O-11). Trigger không có trong danh sách thì xử lý như rủi ro cao (fail closed).

SEV1/2 không được tự deploy chỉ vì được phân loại khẩn cấp. Owner chưa duyệt thì workflow dừng ở `AWAITING_OWNER_APPROVAL`.

## 4. Kênh duyệt giai đoạn 1: comment trên PR

Thay cho GitHub protected environment của 1.0.1. Gói GitHub hiện tại không có required reviewer cho environment trên repo private (O-01).

- Owner duyệt bằng **comment trên PR chứa release manifest**, đúng một dòng:
  - `/approve-production <release_manifest_digest>`: **trước** deploy production;
  - `/approve-uat <release_manifest_digest>`: **sau** deploy, khi UAT trên production đạt.
- Comment chỉ hợp lệ khi thoả **tất cả**:
  - đúng cú pháp;
  - tác giả là người (không phải bot hay App);
  - **GitHub user ID số** nằm trong danh sách người duyệt (hiện chỉ `228839459` = `residoken-wq`);
  - comment chưa bị sửa sau khi gửi;
  - digest khớp manifest tại commit đầu PR.
- UAT và production **được cùng một người duyệt** ở giai đoạn 1 (D-OWN-17). Mỗi môi trường có approval record riêng (O-05).
- **Chỉ comment đã được xác minh mới là quyết định.**
  - Approval Center trên web chỉ hiển thị và dẫn link sang PR, không ghi quyết định (O-07).
  - Chat, Teams, email hay thông báo không bao giờ là approval.
- **Xác minh:**
  - Khi backend xác minh tự động đang tắt: người vận hành đối chiếu SHA và digest, rồi ghi `APPROVAL_RECORD.md` (9 trường) **trước khi** deploy.
  - Backend xác minh tự động (P6-05) **chỉ được bật khi đã có kênh thông báo thật** cho mọi lệnh `/approve-*` (O-08).

## 5. Hiệu lực của approval

- Approval gắn với đúng bộ `target_sha` + `release_manifest_digest` + `pipeline_run_id`. **Đổi bất kỳ thành phần nào thì approval hết hiệu lực ngay.**
- Approval production hết hạn sau **120 phút** tính từ thời điểm comment (`ttl_minutes: 120`, D-2026-12-02-07). Hết hạn thì phải duyệt lại.
- Approval record là append-only, không sửa, không xoá. "Hết hiệu lực" là kết quả kiểm tra lúc deploy, không phải sửa bản ghi.

## 6. Release train workflow

`READY_FOR_RELEASE → MANIFEST_BUILT → QUALITY_GATES_PASSED → AWAITING_OWNER_APPROVAL → APPROVED → PRODUCTION_DEPLOY → HEALTH_VERIFIED → UAT_SIGNED_OFF → RELEASED`

- Manifest liên kết:
  - danh sách PR, `target_sha`, digest image, run CI;
  - danh sách migration, rollback plan, bằng chứng gate.
- Owner từ chối hoặc yêu cầu thay đổi → lô bị chặn; item chưa duyệt chuyển sang lô sau.
- Health check lỗi → tự rollback container. UAT fail → rollback theo manifest. **Không** chạy `migrate down` trên production; lỗi dữ liệu thì khôi phục backup vào DB rỗng, rồi Owner quyết định.

## 7. Hotfix SEV1/SEV2 workflow

`INCIDENT_CONFIRMED → HOTFIX_BRANCH → TARGETED_TESTS → SECURITY/QA_REVIEW → AWAITING_SEPARATE_OWNER_APPROVAL → PRODUCTION_DEPLOY → HEALTHCHECK → INCIDENT_POSTMORTEM`

- Branch `hotfix/<incident_id>-<slug>`. Có incident ID, mức ảnh hưởng đã xác nhận, kế hoạch khôi phục/rollback, backup trước deploy.
- Owner duyệt riêng, bằng kênh ở mục 4, trên đúng artifact/commit triển khai.
- Sau release: hồi quy bổ sung và incident report. Triển khai khẩn cấp không được miễn kiểm toán.

## 8. Kiểm soát GitHub và hệ thống

- Required checks `ci` và `claude-review`; review của bot hay Claude **không** phải approval của người.
- `require_protected_production_environment: false` (không có trên gói hiện tại). Thay bằng kênh duyệt ở mục 4. P6-07 ghi `NOT AVAILABLE ON PLAN`.
- Orchestrator/script chỉ cho deploy khi có approval record hợp lệ khớp SHA + digest + run **tại thời điểm deploy**. Mặc định fail closed.
- Audit tối thiểu: `approval_id`, `approver_id`, `decision`, `timestamp`, `project_id`, `environment`, `release_manifest_digest`, `target_sha`, `pipeline_run_id`.
- Không cấp production secret cho coding worker. AI không được sửa hay bypass branch/environment rules.
- Tài khoản Owner đã bật 2FA (Owner xác nhận 05/12/2026, D-2026-12-05-06).

## 9. Thay đổi so với 1.0.1 và nguồn quyết định

| # | Thay đổi | Nguồn |
|---|---|---|
| 1 | Giờ train `14:00` | D-2026-12-05-05 |
| 2 | `ttl_minutes: 120` | D-2026-12-02-07 |
| 3 | Bỏ staging; `staging_verified` → `ci_passed_on_target_sha`, `deploy_dry_run_passed`, `pre_deploy_backup_taken`, `production_healthcheck_passed` | D-2026-12-02-03; phiếu E-1 (D-2026-12-02-06) |
| 4 | UAT trên production sau deploy; `uat_signed_off` thành gate sau deploy | D-2026-12-02-03; phiếu E-2 |
| 5 | Kênh duyệt comment `/approve-uat`, `/approve-production`; tắt yêu cầu protected environment | O-01; D-OWN-16; D-2026-12-02-07 |
| 6 | Approval UAT riêng, cột `environment` | O-05 |
| 7 | UAT và production cùng người duyệt (giai đoạn 1) | D-OWN-17 |
| 8 | Định danh người duyệt bằng GitHub user ID số | CLAUDE.md §9; ADR-005 |
| 9 | Đổi pipeline run làm approval hết hiệu lực | CLAUDE.md §9 |
| 10 | GUI chỉ hiển thị; chat/thông báo không phải approval | O-07; CLAUDE.md §2-7 |
| 11 | Bật xác minh tự động chỉ khi có notification thật | O-08 |
| 12 | Trigger rủi ro cao thêm `payment_or_billing`, `multi_tenant_isolation` | O-11 |
| 13 | Hotfix bắt buộc backup trước deploy | Phiếu E-1c, áp dụng như train |
| 14 | Owner đã bật 2FA | D-2026-12-05-06 |

**Giữ như 1.0.1 hoặc chưa cấu hình:**
- `notification_channels: []`;
- người duyệt thay khi Owner vắng: `null`, nên fail closed và release dừng;
- ngưỡng test tối thiểu theo sản phẩm.

## 10. Tiêu chí nghiệm thu triển khai policy

- [ ] SEV3/4 gom thành tối đa một release train/ngày/project (P6-03).
- [ ] Mọi lô production bị chặn nếu thiếu Owner approval hợp lệ.
- [ ] SEV1/2 có approval **riêng**, không dùng lại approval của lô (P6-04).
- [ ] Đổi SHA, manifest hoặc run sau khi duyệt → deploy bị chặn (P6-08, P6-09).
- [ ] Approval quá 120 phút → deploy bị chặn (P6-09).
- [ ] CI/QA thất bại hoặc approval bị từ chối → không deploy.
- [ ] Comment bị sửa, comment của bot, hoặc ID ngoài danh sách → không được tính (P6-05).
- [ ] Nhật ký approval và triển khai truy xuất được qua release ID.

## 11. Phạm vi hiệu lực

- Áp dụng cho AI Dev Team Control Center và các agent của nó.
- **File YAML là cấu hình tham chiếu**, chưa phải bằng chứng hệ thống đang enforce.
- Bản này nằm ở `docs/operations/RELEASE_POLICY.md` và `policies/approval-policy.yaml`; bản 1.0.1 ở `archive/`. Evaluator (P6-01) chỉ nạp phiên bản đang có hiệu lực (`1.0.2`) và fail closed với phiên bản khác.
- Trạng thái chỉ được ghi `ENFORCEMENT_VERIFIED` khi các test ở mục 10 pass.
