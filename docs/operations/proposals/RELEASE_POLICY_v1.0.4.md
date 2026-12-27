# Đề xuất chính sách Release & Human Approval (v1.0.4 — MO-14)

| Thuộc tính | Giá trị |
|---|---|
| Policy ID | `ai-dev-team-release-governance` |
| Phiên bản đề xuất | `1.0.4` (thay `1.0.3` khi được kích hoạt) |
| Trạng thái | **ĐỀ XUẤT (PROPOSED) — CHƯA PHÊ DUYỆT, CHƯA CÓ HIỆU LỰC** |
| File YAML đề xuất | `policies/proposals/approval-policy-v1.0.4.yaml` |
| Bản đang hiệu lực | `policies/approval-policy.yaml` và `docs/operations/RELEASE_POLICY.md` (`1.0.3`) |
| Tham chiếu | `docs/architecture/proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md` (§1.1 E10, §3 MO-14 / ADT-016), D-2026-12-08-08, D-2026-12-08-09, D-2026-12-22-01, D-2026-12-21-24 |

> Tài liệu này chỉ là **đề xuất** phục vụ Owner xem xét và chốt phương án (phiên 27/12/2026). Bản `1.0.3` vẫn đang có hiệu lực; evaluator, CLI và schema trong repo **chưa** thay đổi cho tới khi Owner duyệt đề xuất và merge các PR triển khai + kích hoạt riêng.

---

## 1. Mục tiêu

Ở `1.0.3`, lịch release train áp dụng đồng nhất cho mọi project: tối đa **2 lô/ngày/project** tại hai khung giờ toàn cục `09:00` và `17:00` (`Asia/Ho_Chi_Minh`, D-2026-12-08-08 và D-2026-12-22-01).

Khi mở rộng đa tổ chức (multi-org), có project chỉ cần phát hành **1 lô/ngày** (ví dụ chỉ khung `09:00` hoặc chỉ `17:00`) để giảm tần suất thay đổi hoặc phù hợp nhịp vận hành riêng của org/project đó, trong khi các project khác vẫn dùng mặc định 2 khung/ngày.

Mục tiêu của `1.0.4`:
1. Cho phép khai báo ngoại lệ theo từng project qua `release_train.project_overrides`.
2. Giữ **mặc định danh sách rỗng** (`project_overrides: []`), bảo đảm hành vi mặc định giống hệt `1.0.3` khi chưa có override.
3. Bảo đảm mọi override đều bị giới hạn trong khung giờ toàn cục, có lý do, có người duyệt (Owner) và có ngày hết hạn, fail closed khi cấu hình sai hoặc quá hạn.

---

## 2. Diff ngữ nghĩa so với 1.0.3

| Thành phần | Trong `1.0.3` (đang hiệu lực) | Trong đề xuất `1.0.4` |
|---|---|---|
| `policy_version` | `1.0.3` (`supersedes: 1.0.2`) | `1.0.4` (`supersedes: 1.0.3`) |
| `effective_date` | `'2026-12-09'` | `null` (`CHƯA CẤU HÌNH`, chỉ điền khi merge PR kích hoạt) |
| `owner_decision.confirmed` / `confirmed_on` | `true` / `'2026-12-09'` | `false` / `null` (`CHƯA CẤU HÌNH`) |
| `release_train.execution_windows_local` | `['09:00', '17:00']` | Giữ nguyên `['09:00', '17:00']` |
| `release_train.max_batches_per_project_per_day` | `2` | Giữ nguyên `2` (mặc định toàn cục) |
| `release_train.early_deploy_tolerance_minutes` | `15` | Giữ nguyên `15` |
| `release_train.project_overrides` | Không có | **Mới**, mặc định `[]` |
| Các mục khác (`defaults`, `environments`, `emergency_hotfix`, `high_risk_changes`, `approval_channel`, `approval_record`, `github_controls`, `audit`, `owner_absence`) | Theo `1.0.3` | **Không đổi** |

### Cấu trúc một entry trong `release_train.project_overrides`

Mỗi phần tử trong danh sách `release_train.project_overrides` định danh một project và giới hạn áp dụng cho project đó (tất cả 7 trường đều **bắt buộc**):

```yaml
release_train:
  project_overrides:
  - org_slug: example-org
    project_slug: example-project
    max_trains_per_day: 1
    windows:
    - '09:00'
    reason: 'Giảm tần suất deploy production xuống 1 lô/ngày trong giai đoạn pilot'
    approved_by: 228839459
    expires_on: '2027-01-31'
```

Ý nghĩa từng trường:
- `org_slug` + `project_slug`: khoá định danh project theo cặp `(org_slug, project_slug)` (khớp định dạng slug `^[a-z0-9][a-z0-9-]{1,62}$` trong `packages/contracts/src/common.ts` và `packages/db/src/admin.ts`). Dùng cả `org_slug` lẫn `project_slug` để tránh nhầm giữa hai org có cùng `project_slug`.
- `max_trains_per_day`: số lô release train tối đa mỗi ngày của project đó (`packages/contracts/src/release-policy.ts` hiện dùng tên trường toàn cục là `max_batches_per_project_per_day`; xem câu hỏi Q2 về thống nhất tên trường).
- `windows`: danh sách khung giờ (`HH:MM`) áp dụng riêng cho project.
- `reason`: lý do nghiệp vụ/kỹ thuật của override (chuỗi không rỗng).
- `approved_by`: GitHub numeric user ID của Owner đã phê duyệt override đó.
- `expires_on`: ngày hết hạn (`YYYY-MM-DD`, tính theo `policy.timezone`).

Khi `project_overrides` là `[]`, hoặc project không có entry nào trong `project_overrides`, hệ thống dùng nguyên `release_train.max_batches_per_project_per_day` (`2`) và `release_train.execution_windows_local` (`['09:00', '17:00']`) — **tương đương hoàn toàn `1.0.3`**.

---

## 3. Ràng buộc an toàn và quản trị

1. **Chỉ được giảm hoặc giữ tối đa bằng trần toàn cục:**
   - `1 <= max_trains_per_day <= release_train.max_batches_per_project_per_day` (hiện trần toàn cục là `2`).
   - `max_trains_per_day` phải bằng `windows.length` (giữ nguyên nguyên tắc `one_manifest_per_project_per_window` của `1.0.3`, không tách 2 lô vào cùng 1 khung).
   - Override **không được** dùng để tăng số lô/ngày vượt quá `max_batches_per_project_per_day`.
2. **Tập con của khung giờ toàn cục, không thêm giờ mới:**
   - Mọi phần tử trong `windows` phải thuộc `release_train.execution_windows_local` (hiện chỉ có `'09:00'` và `'17:00'`).
   - Các phần tử trong `windows` phải theo thứ tự tăng dần nghiêm ngặt và không trùng lặp.
   - Không được khai báo giờ mới (ví dụ `'14:00'` hay `'21:00'`) trong override; muốn đổi/thêm khung giờ toàn cục phải sửa cấu hình toàn cục theo quyết định Owner.
3. **Chỉ Owner được thêm, sửa hoặc gia hạn override:**
   - Mọi PR sửa `policies/approval-policy.yaml` đều phải do Owner review và merge theo `SELF_MERGE_POLICY.md`.
   - Giá trị `approved_by` phải là GitHub numeric user ID nằm trong `allowed_approver_user_ids` (và khớp `owner_decision.github_owner_user_id`, hiện là `228839459`). Không chấp nhận ID của bot/AI hoặc thành viên khác.
4. **Bắt buộc có hạn dùng (`expires_on`):**
   - Không có override vô thời hạn. Khi gần hết hạn, nếu vẫn cần duy trì thì Owner phải duyệt PR gia hạn `expires_on` mới hoặc gỡ entry để quay về mặc định toàn cục.
5. **Duy nhất theo `(org_slug, project_slug)`:**
   - Không cho phép 2 entry trùng cặp `(org_slug, project_slug)` trong `project_overrides`.

---

## 4. Cách evaluator fail closed

### Hiện trạng (`1.0.3` — chưa hỗ trợ `1.0.4`)
Hiện tại `packages/contracts/src/release-policy.ts` gắn `EFFECTIVE_POLICY_VERSION = "1.0.3"`, `KNOWN_POLICY_VERSIONS = ["1.0.1", "1.0.2", "1.0.3"]`, và `packages/db/src/policy-loader.ts` + `apps/api/src/policy/policy-loader.ts` chỉ nạp bản `1.0.3`. Nếu trỏ loader vào file `1.0.4` khi chưa triển khai code, hệ thống **fail closed** ngay với `policy_version_unsupported`.

### Khi triển khai `1.0.4` (PR triển khai riêng)
Parser (`parseReleasePolicy`) và các evaluator (`planReleaseTrainWindows`, `evaluateDeployGate`) phải giữ nguyên nguyên tắc fail closed trong mọi trường hợp bất thường:

| Tình huống | Hành vi fail closed đề xuất |
|---|---|
| **`policy_version` lạ / không khớp phiên bản hiệu lực** | Trả `policy_version_unsupported`. `openReleaseTrain` từ chối mở train; `evaluateDeployGate` trả `policy_version_mismatch` và chặn deploy. |
| **Schema `project_overrides` sai** (thiếu `org_slug`, `project_slug`, `max_trains_per_day`, `windows`, `reason`, `approved_by`, `expires_on`; `windows` chứa giờ ngoài `execution_windows_local`; không tăng dần; `max_trains_per_day !== windows.length`; trùng `(org_slug, project_slug)`; `approved_by` không phải Owner hợp lệ) | Toàn bộ file policy trả `policy_invalid` — **không** bỏ qua entry lỗi để chạy tiếp. Mọi lệnh mở train và deploy gate đều bị chặn. |
| **Override hết hạn (`today_local > expires_on`)** | **Fail closed** (không âm thầm fallback về 2 lô/ngày của mặc định toàn cục, tránh tự động nới giới hạn khi Owner chưa gia hạn hoặc chưa gỡ override). Đề xuất mã lý do riêng, ví dụ `project_override_expired`, chặn `openReleaseTrain` và `evaluateDeployGate`, ghi audit. *(Xem câu hỏi Q3 để Owner xác nhận lựa chọn này so với fallback.)* |
| **Project không khớp trong runtime / thiếu ngữ cảnh project** | - Nếu project không có entry trong `project_overrides`: dùng cấu hình toàn cục (`max_batches_per_project_per_day`, `execution_windows_local`).<br>- Nếu caller gọi hàm giải quyết policy theo project nhưng thiếu `org_slug` hoặc `project_slug` (hoặc `manifest.project_slug` không khớp project trong DB): fail closed (`project_context_missing` / `project_mismatch`), tuyệt đối không chỉ so khớp `project_slug` mà bỏ qua `org_slug`.<br>- Nếu trong file policy có entry trỏ tới `(org_slug, project_slug)` không tồn tại trong DB: có thể thêm check cảnh báo/chặn trong admin CLI hoặc CI kiểm tra policy; tại runtime không tự áp dụng nhầm cho project khác. |
| **Train đã mở trước khi override siết lại** | Nếu một train đã mở hoặc gắn manifest ở khung `17:00` nhưng override hiệu lực của project chỉ còn `['09:00']`, `evaluateDeployGate` kiểm tra `train.trainWindow` đối chiếu tập `windows` hiệu lực của chính project đó và chặn với `train_window_invalid`. |

---

## 5. Tác động lên `admin release train open` / `attach` và Approval Center

### 5.1 `admin release train open` (`packages/db/src/admin.ts` → `openReleaseTrain`)
- Hiện tại: đọc `policyRes.policy`, gọi `planReleaseTrainWindows({ policy, now })` (không truyền thông tin project), rồi kiểm tra `existingRes.rows.length >= policyRes.policy.release_train.max_batches_per_project_per_day`.
- Khi áp dụng `1.0.4`:
  - `openReleaseTrain` đã có sẵn `args.orgSlug`, `args.projectSlug` và `now` (lấy từ DB `SELECT now()`).
  - Cần resolve **effective train config** cho `(args.orgSlug, args.projectSlug)` tại ngày `trainDate` (theo `policy.timezone`):
    - Kiểm tra nếu override hết hạn → từ chối fail closed, ghi audit `release.train_open_refused`.
    - Dùng `effectiveWindows` (thay cho toàn bộ `execution_windows_local`) để kiểm `--window`: nếu `--window` nằm trong khung toàn cục nhưng **không** nằm trong `override.windows` → từ chối (`train_window_not_in_policy` hoặc mã lý do `train_window_excluded_by_project_override`), ghi audit.
    - Dùng `effectiveMaxTrainsPerDay` (thay cho `max_batches_per_project_per_day`) để kiểm tra `existingRes.rows.length >= effectiveMaxTrainsPerDay` → vượt ngưỡng trả `train_daily_limit_exceeded`, ghi audit.
    - Lưu ý trường hợp `override.windows.length === 1`: hiện tại `openReleaseTrain` chỉ cho bỏ qua `--window` khi `plan.windows.length === 1`; nếu override thu hẹp xuống 1 khung thì hoặc tự chọn khung duy nhất đó, hoặc vẫn bắt buộc truyền `--window` rõ ràng (xem câu hỏi Q5).

### 5.2 `admin release train attach` (`packages/db/src/admin.ts` → `attachReleaseTrainManifest`)
- Hiện tại: kiểm tra `release_trains` ở trạng thái `'open'`, kiểm tra `manifest.kind === 'release_train'`, rồi gắn `manifest_id` (không đọc lại policy file).
- Khi áp dụng `1.0.4`: nên đọc policy và kiểm tra bổ sung rằng tại thời điểm `attach`, project không có override hết hạn và `train.train_window` vẫn thuộc `effectiveWindows` của project (defense-in-depth, tránh gắn manifest vào train mở trước khi override có hiệu lực/hết hạn).

### 5.3 `evaluateDeployGate` (`packages/contracts/src/deploy-gate.ts`) & `admin release gate`
- Hiện tại: `DeployGateRequest` có `projectId` nhưng **chưa có `orgSlug`** (chỉ `manifest.project_slug` có `project_slug`), và `evaluateDeployGate` gọi `planReleaseTrainWindows({ policy, now })` dùng chung toàn cục.
- Khi áp dụng `1.0.4`: cần truyền `(orgSlug, projectSlug)` (lấy từ DB khi chạy `admin release gate`, không tin cậy dữ liệu đầu vào tự do) vào `evaluateDeployGate` / `planReleaseTrainWindows` để kiểm tra đúng `project_overrides` (hạn `expires_on`, tập `windows` hợp lệ).

### 5.4 Approval Center (`apps/api/src/approvals/approval-queues.service.ts` & `apps/web/app/approvals/approval-queues.tsx`)
- Approval Center vẫn **chỉ hiển thị** (`display_only: true`, O-07), không ghi quyết định duyệt.
- Hiện tại `buildApprovalQueueTrainWindow(policyResult, effectiveNow)` tính một `train_window` chung cấp org (hiển thị dòng *"Cửa sổ hôm nay: 09:00 ... · 17:00 ..."* trong `approval-queues.tsx`).
- Khi có `project_overrides`:
  - Danh sách `trains` hiện tại đã liệt kê theo từng `project_slug` và `train_window`, không bị gãy schema.
  - Tuy nhiên phần header `train_window` chung toàn cục có thể gây hiểu nhầm cho người vận hành nếu một project trong org đang bị override chỉ chạy `09:00`. Cần bổ sung hiển thị (read-only) danh sách/nhãn override đang hiệu lực theo project (khung áp dụng, giới hạn lô/ngày, ngày hết hạn `expires_on` và cảnh báo nếu override đã hết hạn).
  - Các chỗ đọc `release_trains` / lịch train khác (`apps/api/src/release-calendar/release-calendar.service.ts`, `apps/api/src/portfolio/portfolio.service.ts`, `apps/api/src/notifications/rules/notification-rules.service.ts`) chỉ đọc dữ liệu thực tế trong bảng `release_trains` hoặc metadata lịch; khi triển khai `1.0.4` cần rà lại `notification-rules.service.ts` và `release-calendar.service.ts` nếu có tính ngưỡng/hiển thị theo cấu hình policy.

---

## 6. Kế hoạch kích hoạt

Việc đưa `1.0.4` vào áp dụng phải tách thành các bước rõ ràng, **không kích hoạt gộp trong PR đề xuất**:

1. **Bước 1 — PR đề xuất (MO-14, hiện tại):**
   - Lưu `policies/proposals/approval-policy-v1.0.4.yaml` và `docs/operations/proposals/RELEASE_POLICY_v1.0.4.md`.
   - Không đổi `1.0.3`, không đổi code evaluator/app.
2. **Bước 2 — Owner chốt các câu hỏi ở mục 7:**
   - Ghi nhận quyết định vào `docs/governance/DECISION_LOG.md`.
3. **Bước 3 — PR triển khai code hỗ trợ `1.0.4` (sau khi Owner chốt):**
   - Cập nhật `packages/contracts`: thêm schema `ReleasePolicyV1_0_4Schema`, cập nhật `KNOWN_POLICY_VERSIONS`, `planReleaseTrainWindows`, `evaluateDeployGate`, `release-manifest.ts` (hoặc hỗ trợ song song `1.0.3` / `1.0.4` trong giai đoạn chuyển tiếp tuỳ quyết định Q6).
   - Cập nhật `packages/db`: `openReleaseTrain`, `attachReleaseTrainManifest`, `admin release gate`, bổ sung integration test (mỗi ràng buộc fail closed đều có test âm).
   - Cập nhật `apps/api` + `apps/web`: hiển thị thông tin override trên Approval Center.
   - Bổ sung test validate file proposal/active YAML trong `packages/db` hoặc `apps/api` (hiện repo chưa có test validate `policies/proposals/*.yaml`, mới chỉ có `apps/api/test/unit/policy.test.ts` kiểm `policies/approval-policy.yaml` và `policies/archive/`).
4. **Bước 4 — PR kích hoạt riêng:**
   - Chuyển `policies/approval-policy.yaml` (`1.0.3`) vào `policies/archive/approval-policy-v1.0.3.yaml` và `docs/operations/RELEASE_POLICY.md` (`1.0.3`) vào `docs/operations/archive/RELEASE_POLICY_v1.0.3.md`.
   - Đưa bản `1.0.4` đã điền `effective_date`, `owner_decision.confirmed: true`, `owner_decision.confirmed_on`, và `project_overrides` (nếu có) lên `policies/approval-policy.yaml` và `docs/operations/RELEASE_POLICY.md`.
   - Owner trực tiếp review và merge PR kích hoạt (tương tự PR #187 khi kích hoạt `1.0.3`).
5. **Bước 5 — Kiểm chứng sau kích hoạt:**
   - Chạy toàn bộ test acceptance của `1.0.4` (project không override giữ hành vi `1.0.3`; project có override bị chặn ở lô thứ 2 / khung ngoài `windows`; override hết hạn fail closed).

---

## 7. Danh sách câu hỏi Owner cần chốt

| # | Câu hỏi | Các phương án | Đề xuất | Trạng thái |
|---|---|---|---|---|
| **Q1** | Khi nào triển khai và kích hoạt `1.0.4`? (D-2026-12-21-24 ghi nhận chưa cần ở thời điểm 21/12/2026; 27/12/2026 yêu cầu soạn sẵn đề xuất) | **A.** Giữ ở trạng thái đề xuất cho tới khi có project pilot thật sự cần giới hạn 1 lô/ngày<br>**B.** Triển khai code hỗ trợ ngay để sẵn sàng kích hoạt | **A** (tránh đổi evaluator khi chưa có nhu cầu thực tế) | `CHƯA CẤU HÌNH` |
| **Q2** | Thống nhất tên trường số lô tối đa trong `project_overrides`? | **A.** Dùng `max_trains_per_day` (như mô tả bài toán MO-14)<br>**B.** Dùng `max_batches_per_project_per_day` (trùng tên trường toàn cục trong `release_train`) | **B** nếu ưu tiên đồng nhất schema `1.0.3`, hoặc **A** nếu giữ đúng tên ngắn gọn trong đề xuất MO-14 — cần Owner chọn dứt điểm trước khi viết Zod schema | `CHƯA CẤU HÌNH` |
| **Q3** | Hành vi khi một entry trong `project_overrides` bị quá hạn `expires_on`? | **A.** **Fail closed hoàn toàn**: từ chối mở train và chặn deploy cho project đó cho tới khi Owner gia hạn hoặc gỡ override<br>**B.** Tự động quay về mặc định toàn cục (`2` lô/ngày) và chỉ ghi cảnh báo | **A** (fail closed, không tự nới giới hạn khi Owner chưa xác nhận) | `CHƯA CẤU HÌNH` |
| **Q4** | Có cho phép đặt `max_trains_per_day: 0` (với `windows: []`) để tạm khoá release train của một project không? | **A.** Không — tối thiểu `1` (muốn dừng hẳn thì không mở train hoặc tắt theo cơ chế khác)<br>**B.** Cho phép `0` để tạm đóng băng release train theo project | **A** (giữ invariant `windows` không rỗng giống `1.0.3`; tạm dừng vẫn kiểm soát bằng `openReleaseTrain` thủ công) | `CHƯA CẤU HÌNH` |
| **Q5** | Khi project bị override chỉ còn 1 khung giờ (ví dụ `['09:00']`), lệnh `admin release train open` có bắt buộc truyền `--window` không? | **A.** Vẫn bắt buộc `--window HH:MM` (tránh nhầm lẫn vận hành)<br>**B.** Cho phép tự chọn khung duy nhất giống logic `1.0.2` trong `openReleaseTrain` | **A** (rõ ràng, tránh mở nhầm khung khi cấu hình thay đổi) | `CHƯA CẤU HÌNH` |
| **Q6** | Xử lý chuyển tiếp các `release_manifest` đang gắn `policy_version: "1.0.3"` tại thời điểm chuyển sang `1.0.4`? | **A.** Manifest mở mới sau giờ kích hoạt phải dùng `1.0.4`; manifest `1.0.3` đã tạo trước đó phải tạo lại hoặc phát hành xong trước khi merge PR kích hoạt<br>**B.** Cho phép evaluator chấp nhận manifest `1.0.3` trong thời gian ân hạn | **A** (đơn giản, nhất quán với `manifestMatchesEffectivePolicy` hiện tại) | `CHƯA CẤU HÌNH` |
| **Q7** | Có đặt trần thời hạn tối đa cho mỗi lần cấp `expires_on` (ví dụ tối đa 30 hoặc 90 ngày) và danh sách project cụ thể cần override ngay khi kích hoạt? | **A.** Đặt trần (vd 90 ngày) và điền danh sách project khi kích hoạt<br>**B.** Không giới hạn cứng số ngày trong schema, chỉ bắt buộc có `expires_on` | **A** (đặc biệt danh sách project cần override hiện là `CHƯA CẤU HÌNH`) | `CHƯA CẤU HÌNH` |
