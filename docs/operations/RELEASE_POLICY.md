# AI Dev Team: Chính sách Release & Human Approval (v1.0.4)

| Thuộc tính | Giá trị |
|---|---|
| Policy ID | `ai-dev-team-release-governance` |
| Phiên bản | `1.0.4` (thay `1.0.3`) |
| Người soạn | Claude (AI), đề xuất 27/12/2026 (`MO-14`), bổ sung theo quyết định Owner 28–29/12/2026 |
| Múi giờ | `Asia/Ho_Chi_Minh` |
| Trạng thái | **CÓ HIỆU LỰC từ 30/12/2026** — Owner merge PR kích hoạt #484 sau release 0.16.0 (`D-2026-12-28-08`, `D-2026-12-29-11`, `D-2026-12-30-02`). Production nạp 1.0.4 từ bản release kế tiếp; 0.16.0 vẫn chạy 1.0.3. Code hỗ trợ 1.0.4 đã merge (`#467`, `#468`). Bản 1.0.3 lưu ở `docs/operations/archive/RELEASE_POLICY_v1.0.3.md` |

> Bản này = 1.0.3 + cơ chế `release_train.project_overrides` theo quyết định Owner `D-2026-12-28-08` và `D-2026-12-29-02` (mục 9). Mọi quy tắc khác giữ nguyên như 1.0.3.

File cấu hình đi kèm: `policies/approval-policy.yaml`.

## 1. Quyết định chính thức của Owner

1. **Release train mỗi ngày 2 khung giờ toàn cục: 09:00 và 17:00** (`Asia/Ho_Chi_Minh`; D-2026-12-08-08, D-2026-12-22-01). Mặc định mỗi project tối đa **2 lô/ngày**, mỗi khung tối đa **1 lô**. Khi chưa có ngoại lệ trong `release_train.project_overrides` (`[]`), mọi project dùng nguyên cấu hình toàn cục này.
2. **Ngoại lệ theo project (`release_train.project_overrides`, `D-2026-12-28-08`):** Owner có thể khai báo giới hạn riêng theo cặp `(org_slug, project_slug)` để giảm số lô/ngày (tập con của khung toàn cục `09:00`/`17:00`, không thêm giờ mới) hoặc đặt `0` lô/ngày kèm `windows: []` để **tạm khoá release train** của project đó (`project_train_frozen`). Mọi override phải có lý do, `approved_by` thuộc `allowed_approver_user_ids`, và ngày hết hạn `expires_on` tối đa **90 ngày** tính theo `policy.timezone`.
3. **SEV1/SEV2 làm hotfix riêng**, không chờ release train và **không bị khoá** khi release train của project đang đặt `0` lô/ngày (`D-2026-12-29-02`). **Bắt buộc Owner duyệt riêng trước production.** Không dùng lại approval của release train.
4. AI được lập kế hoạch, code, review và chuẩn bị release. **AI không được tự duyệt, không tự deploy production.** Deploy production do người vận hành làm.

Giờ train là **mốc gom lô và chuẩn bị hồ sơ**, không phải lệnh deploy tự động. Deploy được bắt đầu **sớm hơn mốc khung tối đa 15 phút** (`early_deploy_tolerance_minutes: 15`, D-2026-12-08-09); dung sai này không áp dụng cho approval (TTL giữ 120 phút).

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
| SEV3/SEV4 | Mặc định tối đa 2 lô/ngày/project (09:00, 17:00), mỗi khung 1 lô; hoặc theo `release_train.project_overrides` hợp lệ của `(org_slug, project_slug)` | Owner, duyệt manifest của lô | CI trên target SHA, `claude-review`, dry-run, backup, rollback plan; sau deploy: health check, UAT |
| SEV1/SEV2 | Hotfix ngay khi đủ điều kiện (không bị khoá khi train bị freeze) | Owner duyệt **riêng từng hotfix** | Incident ID, severity, targeted QA, backup, rollback, approval |
| Thay đổi rủi ro cao | Theo phạm vi, approval riêng | Owner | Đánh giá ảnh hưởng, kiểm soát bổ sung |

**Thay đổi rủi ro cao** gồm: auth/phân quyền, credential/secret, migration DB phá huỷ hoặc không tương thích, dữ liệu nhạy cảm hoặc production, hạ tầng quan trọng, ảnh hưởng bảo mật/riêng tư, thanh toán/tính phí (`payment_or_billing`), cách ly multi-tenant (`multi_tenant_isolation`) (O-11). Trigger không có trong danh sách thì xử lý như rủi ro cao (fail closed).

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
  - digest khớp manifest. **Digest là digest của manifest JSON chuẩn hoá** (`computeReleaseManifestDigest`, dạng `sha256:<64 hex>`), không phải SHA-256 file `RELEASE_MANIFEST.md` (D-2026-12-06-02). File `.md` chỉ là bản đọc và phải in digest JSON.
- **Manifest JSON phải được đăng ký vào bảng `release_manifests`** (`admin release manifest create`) **trước** khi Owner comment (D-2026-12-06-02).
- UAT và production **được cùng một người duyệt** ở giai đoạn 1 (D-OWN-17). Mỗi môi trường có approval record riêng (O-05).
- **Chỉ comment đã được xác minh mới là quyết định.**
  - Approval Center trên web chỉ hiển thị (gồm lịch train toàn cục, danh sách override chỉ đọc theo org và cửa sổ approval) và dẫn link sang PR, không ghi quyết định (O-07).
  - Chat, Teams, email hay thông báo không bao giờ là approval.
- **Xác minh:**
  - Khi backend xác minh tự động đang tắt: người vận hành đối chiếu SHA và digest, rồi ghi `APPROVAL_RECORD.md` (9 trường) **trước khi** deploy.
  - Backend xác minh tự động (P6-05) **chỉ được bật khi đã có kênh thông báo thật** cho mọi lệnh `/approve-*` (O-08).
- **Kênh thông báo là email** (D-2026-12-06-01). Server gửi email tới Owner mỗi khi xác minh một comment `/approve-*`, hợp lệ hay bị từ chối. Email **chỉ báo tin**, không bao giờ là kênh duyệt.
  - `RELEASE_APPROVAL_VERIFY_ENABLED` **được phép bật** khi đủ cả ba: 1.0.4 có hiệu lực; gửi email đã chạy được trên production; Owner quyết định bật. Bật là quyết định riêng, không tự động theo policy.

## 5. Hiệu lực của approval

- Approval gắn với đúng bộ `target_sha` + `release_manifest_digest` + `pipeline_run_id`. **Đổi bất kỳ thành phần nào thì approval hết hiệu lực ngay.**
- **Không có thời gian ân hạn khi chuyển phiên bản policy (Q6, `D-2026-12-28-08`):** dưới `1.0.4`, mọi manifest `1.0.3` đều bị từ chối (`policy_version_mismatch`) ở bước kiểm tra hiệu lực approval, gắn manifest train và deploy gate. Manifest phải tạo lại theo `policy_version: "1.0.4"` trước khi duyệt và triển khai.
- Approval production hết hạn sau **120 phút** tính từ thời điểm comment (`ttl_minutes: 120`, D-2026-12-02-07). Hết hạn thì phải duyệt lại. Owner nên comment trong vòng 120 phút trước lúc deploy (bài học Release 0.4).
- Approval record là append-only, không sửa, không xoá. "Hết hiệu lực" là kết quả kiểm tra lúc deploy, không phải sửa bản ghi.

## 6. Release train workflow

`READY_FOR_RELEASE → MANIFEST_BUILT → QUALITY_GATES_PASSED → AWAITING_OWNER_APPROVAL → APPROVED → PRODUCTION_DEPLOY → HEALTH_VERIFIED → UAT_SIGNED_OFF → RELEASED`

- Mỗi lô gắn với một bản ghi train theo **ngày + khung giờ** (`admin release train open … --window HH:MM`, P6-03B; `--window` vẫn **bắt buộc** kể cả khi project có override chỉ còn 1 khung giờ, Q5).
- Khi mở train, gắn manifest và kiểm tra deploy gate, hệ thống giải quyết cấu hình theo đúng cặp `(org_slug, project_slug)`:
  - Project không có entry trong `project_overrides` dùng cấu hình toàn cục (`09:00`/`17:00`, tối đa 2 lô/ngày).
  - Project có override hợp lệ chỉ được mở train và deploy trong tập `windows` và tối đa `max_batches_per_project_per_day` của override.
  - Override có `max_batches_per_project_per_day: 0` + `windows: []` khoá toàn bộ release train của project (`project_train_frozen`).
  - Override quá hạn (`today_local > expires_on` theo `policy.timezone`) **fail closed** (`project_override_expired`), không tự nới về mặc định toàn cục cho tới khi Owner gia hạn hoặc gỡ override.
  - Thiếu ngữ cảnh `(org_slug, project_slug)` hoặc entry trong file policy sai ràng buộc (kể cả `expires_on > today_local + 90 ngày`) làm policy **fail closed** (`project_context_missing` / `policy_invalid`).
- Gate lúc deploy kiểm train đúng khung hiệu lực và giờ deploy không sớm hơn mốc khung − 15 phút.
- Manifest liên kết:
  - danh sách PR, `target_sha`, digest image, run CI;
  - danh sách migration, rollback plan, bằng chứng gate.
- Owner từ chối hoặc yêu cầu thay đổi → lô bị chặn; item chưa duyệt chuyển sang lô sau.
- Health check lỗi → tự rollback container. UAT fail → rollback theo manifest. **Không** chạy `migrate down` trên production; lỗi dữ liệu thì khôi phục backup vào DB rỗng, rồi Owner quyết định.

## 7. Hotfix SEV1/SEV2 workflow

`INCIDENT_CONFIRMED → HOTFIX_BRANCH → TARGETED_TESTS → SECURITY/QA_REVIEW → AWAITING_SEPARATE_OWNER_APPROVAL → PRODUCTION_DEPLOY → HEALTHCHECK → INCIDENT_POSTMORTEM`

- Branch `hotfix/<incident_id>-<slug>`. Có incident ID, mức ảnh hưởng đã xác nhận, kế hoạch khôi phục/rollback, backup trước deploy.
- Owner duyệt riêng, bằng kênh ở mục 4, trên đúng artifact/commit triển khai.
- Hotfix SEV1/SEV2 miễn quy tắc `release_train` (`release_train_exempt: true`), kể cả khi project có override đặt `0` lô/ngày trên release train (`D-2026-12-29-02`).
- Sau release: hồi quy bổ sung và incident report. Triển khai khẩn cấp không được miễn kiểm toán.

## 8. Kiểm soát GitHub và hệ thống

- Required checks `ci` và `claude-review`; review của bot hay Claude **không** phải approval của người.
- `require_protected_production_environment: false` (không có trên gói hiện tại). Thay bằng kênh duyệt ở mục 4. P6-07 ghi `NOT AVAILABLE ON PLAN`.
- Orchestrator/script chỉ cho deploy khi có approval record hợp lệ khớp SHA + digest + run **tại thời điểm deploy**. Mặc định fail closed.
- Audit tối thiểu: `approval_id`, `approver_id`, `decision`, `timestamp`, `project_id`, `environment`, `release_manifest_digest`, `target_sha`, `pipeline_run_id`.
- Không cấp production secret cho coding worker. AI không được sửa hay bypass branch/environment rules.
- Mọi PR sửa `policies/approval-policy.yaml` (bao gồm thêm, sửa hoặc gia hạn `project_overrides`) phải do Owner trực tiếp review và merge theo `SELF_MERGE_POLICY.md`.
- Tài khoản Owner đã bật 2FA (Owner xác nhận 05/12/2026, D-2026-12-05-06).

## 9. Thay đổi so với 1.0.3 và nguồn quyết định

| # | Thay đổi | YAML | Nguồn |
|---|---|---|---|
| 1 | Thêm danh sách ngoại lệ theo project (mặc định `[]`, hành vi giống hệt 1.0.3) | `release_train.project_overrides: []` | D-2026-12-28-08 (Q1, Q2) |
| 2 | Mỗi entry gồm đủ 7 trường bắt buộc (`org_slug`, `project_slug`, `max_batches_per_project_per_day`, `windows`, `reason`, `approved_by`, `expires_on`), duy nhất theo `(org_slug, project_slug)`, `approved_by` thuộc `allowed_approver_user_ids` | `release_train.project_overrides[*]` | D-2026-12-28-08 |
| 3 | Giới hạn `0 <= max_batches_per_project_per_day <= release_train.max_batches_per_project_per_day`, `max == windows.length`; `0` kèm `windows: []` tạm khoá release train (`project_train_frozen`, hotfix SEV1/SEV2 không bị khoá); `windows` tăng dần, thuộc `execution_windows_local`, không thêm giờ mới; `--window` vẫn bắt buộc | `release_train.project_overrides[*].{max_batches_per_project_per_day,windows}` | D-2026-12-28-08 (Q4, Q5), D-2026-12-29-02 |
| 4 | Bắt buộc `expires_on` trần **90 ngày** tính từ ngày hiện tại theo `policy.timezone` lúc nạp/đánh giá policy; quá hạn → fail closed (`project_override_expired`) | `release_train.project_overrides[*].expires_on` | D-2026-12-28-08 (Q3, Q7), D-2026-12-29-02 |
| 5 | Không có thời gian ân hạn cho manifest `1.0.3` sau khi kích hoạt `1.0.4` | `policy_version: 1.0.4`, `supersedes: 1.0.3` | D-2026-12-28-08 (Q6) |

Các thay đổi của 1.0.3 so với 1.0.2: `docs/operations/archive/RELEASE_POLICY_v1.0.3.md` §9. Các thay đổi của 1.0.2 so với 1.0.1: `docs/operations/archive/RELEASE_POLICY_v1.0.2.md` §9.

**Giữ như 1.0.3 hoặc chưa cấu hình:**
- người duyệt thay khi Owner vắng: `null`, nên fail closed và release dừng;
- `verification.backend_automated: optional`;
- ngưỡng test tối thiểu theo sản phẩm.

## 10. Tiêu chí nghiệm thu triển khai policy

- [ ] Project không có override giữ nguyên tối đa 2 lô/ngày/project (09:00 và 17:00), mỗi khung 1 lô; deploy không sớm hơn mốc khung − 15 phút (P6-03, P6-03B).
- [ ] Project có override hợp lệ bị chặn ở lô vượt trần override, khung ngoài `override.windows`, hoặc thiếu `--window`; `0` lô/ngày (`project_train_frozen`) chặn mọi train nhưng không chặn hotfix SEV1/SEV2 (MO-14B).
- [ ] Override quá hạn `expires_on`, vượt trần 90 ngày, hoặc cấu hình sai schema/approver → fail closed (MO-14B).
- [ ] Manifest `1.0.3` bị từ chối dưới `1.0.4` ở eligibility, attach train và deploy gate (Q6).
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
- Bản này nằm ở `docs/operations/RELEASE_POLICY.md` và `policies/approval-policy.yaml`; bản 1.0.1, 1.0.2 và 1.0.3 lưu ở `archive/`. Evaluator (P6-01 / MO-14B) chỉ nạp phiên bản đang có hiệu lực (`1.0.4`) và fail closed với phiên bản khác.
- Có hiệu lực từ khi Owner merge PR kích hoạt #484 (30/12/2026); trạng thái chỉ được ghi `ENFORCEMENT_VERIFIED` khi các test ở mục 10 pass.
