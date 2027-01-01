# Bằng chứng kiểm thử 8 Policy Gate (P6-12 — Master Plan §6.3)

> **Lưu ý về trạng thái & môi trường:**
> - Theo `policies/approval-policy.yaml` v1.0.2 (D-2026-12-02-03), dự án **không có môi trường staging**. Các bài kiểm tra tích hợp được chạy trên PostgreSQL cục bộ (`local-integration`, `127.0.0.1:55432/aidevteam_test`).
> - Không gọi GitHub API / mạng ngoài trong quá trình chạy kiểm thử tự động này; các kiểm tra liên quan tới ruleset thật trên `main` có trạng thái `UNVERIFIED` cho tới khi Owner chạy `pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main`.
> - Agent **không** tự ghi `ENFORCEMENT_VERIFIED` hay ký xác nhận thay Owner. Cột **Owner xác nhận** và ô ký bên dưới được để **trống**.

> - **Cập nhật 01/01/2027 (GATE-FIX-1):** khoảng trống G7 và G8 ở CLI gate đã được vá theo quyết định của Owner cùng ngày. Hàng G7, G8 và §4 mục 3, 4 đã sửa theo hành vi mới; kết quả chạy ở §3.1. Các phần khác giữ nguyên số liệu ngày 06/12/2026.

---

## 1. Bảng bằng chứng 8 Gate (Master Plan §6.3)

| Gate | Mô tả gate | Test (file & tên test) | Lệnh chạy | Kết quả thật (UTC `2026-12-06T09:17Z`) | Trạng thái đề xuất (CLAUDE.md §10) | Owner xác nhận |
|---|---|---|---|---|---|---|
| **G1** | CI fail ⇒ PR không merge / release không deploy | **Mới:** `packages/contracts/test/policy-gates.test.ts`: `[G1] deploy gate rejects when pipelineRunId is not in manifest (pipeline_run_not_in_manifest)`; `packages/db/test/integration/policy-gates.test.ts`: `[G1] CLI release gate exits 1 with pipeline_run_not_in_manifest when pipelineRunId is not in manifest` (`local-integration`).<br>**Đã có:** `scripts/release-dossier.test.mjs`: `2a. exits 1 and writes no files when ci fails`, `2b. exits 1 and writes no files when build-image is missing`, `3. ignores ci check run from a non-github-actions app.slug`; `packages/contracts/src/deploy-gate.test.ts`: `4. rejects with pipeline_run_not_in_manifest...`; `tests/deploy/test_release.sh`: `Test 16` (gate exit 1 chặn `release.sh`). | `pnpm test`<br>`pnpm test:scripts`<br>`TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm test:integration`<br>`bash tests/deploy/test_release.sh` | `contracts` unit: **pass** (498 pass, 1 skip tổng suite; `[G1]` pass)<br>`test:scripts`: **57/57 pass** (gồm `release-dossier.test.mjs`)<br>`db` integration: **221 pass, 2 skip** (gồm `[G1]` pass)<br>`test_release.sh`: **25/25 pass**<br>Phần "PR không merge" trên `main`: `DEFINED – NOT ENFORCED` / `UNVERIFIED` (chưa gọi GitHub API; xem PHASE_5_REPORT.md §3). | `IMPLEMENTATION_PENDING (ruleset G-04)` cho phần merge PR trên `main`; `POLICY_APPROVED` (đã có bằng chứng `local-integration` cho gate & dossier) | |
| **G2** | `claude-review` thiếu hoặc fail ⇒ merge bị chặn theo ruleset; source check phải được pin | **Mới:** `packages/contracts/test/policy-gates.test.ts`: `[G2] ruleset-evidence fails when claude-review is missing from required_status_checks — GAP: REQUIRED_STATUS_CHECKS omits claude-review` (**`it.skip`** do lỗ hổng script).<br>**Đã có:** `scripts/ruleset-evidence.test.mjs`: `returns E3 FAIL when e2e is missing from required status checks`, `warns when required checks have no pinned source, without changing the verdict`, `keeps E6 PASS with warning note when claude-review is in required checks without Integration bypass`. | `pnpm test:scripts`<br>`pnpm test`<br>*(Trên `main` thật do Owner chạy: `pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main`)* | `test:scripts`: **57/57 pass** (`ruleset-evidence.test.mjs` 11/11 pass với dữ liệu giả)<br>`contracts` unit: `[G2]` **`skipped`** (không đánh PASS vì `scripts/ruleset-evidence.mjs` chưa kiểm thiếu `claude-review`)<br>Trạng thái thật trên `main`: **`UNVERIFIED`** (không gọi GitHub API). | `IMPLEMENTATION_PENDING (ruleset G-04)` | |
| **G3** | Approval của AI/bot hoặc user không được cấp quyền ⇒ từ chối | **Mới:** `packages/contracts/test/policy-gates.test.ts`: `[G3] rejects /approve-production from Bot/AI and non-policy user ID, and eligibility rejects approver_not_in_policy`; `packages/db/test/integration/policy-gates.test.ts`: `[G3] CLI release gate exits 1 with approval:approver_not_in_policy when receipt approver is not in allowed_approver_user_ids` (`local-integration`); `apps/api/test/integration/policy-gates.test.ts`: `[G3] rejects /approve-production from Bot/AI and unauthorized human user without creating receipts` (`local-integration`).<br>**Đã có:** `packages/contracts/src/release-approval.test.ts`; `packages/contracts/src/release-eligibility.test.ts` (`12.`); `packages/db/test/integration/release-eligibility.test.ts` (`7.`); `apps/api/test/integration/release-approvals.test.ts` (`3.`). | `pnpm test`<br>`TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm test:integration` | `contracts` unit: `[G3]` **pass**<br>`db` integration: `[G3]` **pass**<br>`api` integration: **568/568 pass** (gồm `[G3]` pass)<br>*(Lưu ý: trên production hiện tại `RELEASE_APPROVAL_VERIFY_ENABLED=false` đang tắt, chờ policy 1.0.3).* | `IMPLEMENTATION_PENDING` *(logic đã có và có test `local-integration`, nhưng xác minh tự động đang tắt trên production `RELEASE_APPROVAL_VERIFY_ENABLED=false`, chờ policy 1.0.3)* | |
| **G4** | Manifest / SHA / pipeline run lệch sau khi duyệt ⇒ approval mất hiệu lực, deploy bị chặn | **Mới:** `packages/contracts/test/policy-gates.test.ts`: `[G4] deploy gate rejects target_sha, manifest digest, pipeline_run, and image drift after approval`; `packages/db/test/integration/policy-gates.test.ts`: `[G4] CLI release gate exits 1 on target_sha mismatch, image mismatch, and pipeline_run mismatch independently` (`local-integration`).<br>**Đã có:** `packages/contracts/src/release-eligibility.test.ts` (`2.`, `3.`, `4.`); `packages/contracts/src/deploy-gate.test.ts` (`2.`, `3a.`, `4.`, `5.`); `packages/db/test/integration/deploy-gate.test.ts` (`2.`); `packages/db/test/integration/release-eligibility.test.ts` (`2.`). | `pnpm test`<br>`TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm test:integration` | `contracts` unit: `[G4]` **pass**<br>`db` integration: `[G4]` **pass** (CLI exit 1 cho từng sai lệch độc lập) | `POLICY_APPROVED` *(đã kiểm chứng trên `local-integration`, chờ Owner xác nhận)* | |
| **G5** | Không có Owner approval ⇒ production bị chặn, cả `release_train` lẫn `emergency_hotfix` | **Mới:** `packages/contracts/test/policy-gates.test.ts`: `[G5] deploy gate blocks production with approval:no_approval for both release_train and emergency_hotfix, and blocks train receipt reuse on hotfix`; `packages/db/test/integration/policy-gates.test.ts`: `[G5] CLI release gate blocks production with approval:no_approval for both release_train and emergency_hotfix, and blocks train receipt reuse on hotfix` (`local-integration`).<br>**Đã có:** `packages/contracts/src/deploy-gate.test.ts` (`8.`); `packages/contracts/src/hotfix.test.ts` (`5.`); `packages/db/test/integration/hotfixes.test.ts` (`2.`); `packages/db/test/integration/deploy-gate.test.ts` (`6.`). | `pnpm test`<br>`TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm test:integration` | `contracts` unit: `[G5]` **pass**<br>`db` integration: `[G5]` **pass** (CLI exit 1 `approval:no_approval` cho cả train & hotfix, và chặn tái sử dụng biên nhận train cho hotfix) | `POLICY_APPROVED` *(đã kiểm chứng trên `local-integration`, chờ Owner xác nhận)* | |
| **G6** | SEV1/SEV2 không lọt vào train thường; SEV3/SEV4 không đi tuỳ tiện theo luồng hotfix; tối đa 1 train/ngày | **Mới:** `packages/contracts/test/policy-gates.test.ts`: `[G6] blocks SEV3/SEV4 in hotfix open and prevents mixing release_train and emergency_hotfix vehicles`; `packages/db/test/integration/policy-gates.test.ts`: `[G6] CLI hotfix open rejects SEV3 and SEV4, train attach rejects emergency_hotfix manifest, and second train same day does not create a second row` (`local-integration`).<br>**Đã có:** `packages/contracts/src/hotfix.test.ts` (`1.`, `4.`); `packages/db/test/integration/hotfixes.test.ts` (`1.`, `3.`); `packages/db/test/integration/release-trains.test.ts` (`3.`, `4.`, `5.`). | `pnpm test`<br>`TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm test:integration` | `contracts` unit: `[G6]` **pass**<br>`db` integration: `[G6]` **pass** (`SEV3`/`SEV4` exit 1 `severity_not_applicable`; gắn `emergency_hotfix` vào train bị từ chối; mở train lần 2 trả `exists`, DB chỉ có 1 dòng). | `POLICY_APPROVED` *(đã kiểm chứng trên `local-integration`; lưu ý khoảng trống schema severity ở §4 mục 6)* | |
| **G7** | Replay webhook/event/approval request ⇒ không deploy trùng | **Mới:** `apps/api/test/integration/policy-gates.test.ts`: `[G7] deduplicates replayed webhook delivery ID and re-delivered approval comment ID to 1 receipt` (`local-integration`); `packages/db/test/integration/policy-gates.test.ts`: `[G7] CLI release gate passes again with the same receipt while no deployment was recorded (retry after a failed release)`, `[G7] second deploy gate invocation for an already-deployed manifest/receipt is blocked; a newer approval passes`, `[G7] a database error while looking up deployments fails closed`; `packages/db/test/integration/deploy-gate-before-migrations.test.ts` (gate trên DB mới migrate tới 0064) (`local-integration`, GATE-FIX-1).<br>**Đã có:** `apps/api/test/integration/github-webhook.test.ts` (delivery dedupe + body replay); `apps/api/test/integration/release-approvals.test.ts` (`1 & 2`: `ON CONFLICT (source_comment_id) DO NOTHING`); `tests/deploy/test_release.sh` (`flock` trên VPS). | `TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm test:integration`<br>`bash tests/deploy/test_release.sh` | `api` integration: `[G7]` **pass** (webhook/comment dedupe)<br>`db` integration (01/01/2027): đã có bản ghi deploy → exit 1 `approval:receipt_already_deployed`; chưa có bản ghi → chạy lại vẫn `gate=pass`; **pass**.<br>*(Lưu ý: trên production `RELEASE_APPROVAL_VERIFY_ENABLED=false` đang tắt, chờ policy 1.0.3).* | `IMPLEMENTATION_PENDING` *(đã có dedupe webhook/comment, `flock` chống chạy song song và chặn dùng lại biên nhận ở CLI gate; chưa chạy trên production)* | |
| **G8** | Thu hồi quyền Owner giữa chừng ⇒ không deploy bằng approval cũ | **Mới:** `packages/contracts/test/policy-gates.test.ts`: `[G8] deploy gate rejects existing receipt once Owner is removed from allowed_approver_user_ids`; `packages/db/test/integration/policy-gates.test.ts`: `[G8] removing Owner from policy allowed_approver_user_ids blocks gate`, `[G8] allowlist remove revokes sessions and blocks deploy gate for receipts from the removed Owner` (`local-integration`, GATE-FIX-1).<br>**Đã có:** `packages/db/test/integration/release-eligibility.test.ts` (`7.`); `packages/db/test/integration/allowlist.test.ts` (thu hồi session khi `allowlist remove`). | `pnpm test`<br>`TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test pnpm test:integration` | `contracts` unit: `[G8]` **pass**<br>`db` integration: gỡ khỏi `allowed_approver_user_ids` → CLI exit 1 `approval:approver_not_in_policy`; `allowlist remove` thu hồi session và CLI gate exit 1 `approval:approver_not_in_allowlist` dù ID vẫn còn trong YAML policy (01/01/2027); **pass**. | `IMPLEMENTATION_PENDING` *(gỡ khỏi YAML policy hoặc khỏi `user_allowlist` đều có hiệu lực ngay ở gate; chưa chạy trên production)* | |

---

**Ghi chú trạng thái:** `POLICY_APPROVED` = policy đã được Owner duyệt; gate có test âm pass trên `local-integration` và không còn khoảng trống đã biết (G4, G5, G6) là ứng viên `ENFORCEMENT_VERIFIED` **sau khi Owner ký** ở §5. G7, G8 không còn khoảng trống đã biết ở CLI gate từ GATE-FIX-1 nhưng chưa chạy trên production. Gate còn khoảng trống hoặc chưa bật trên production (G1/G2 phần merge, G3, G7, G8) giữ `IMPLEMENTATION_PENDING`.

**QA chạy lại (Claude, `2026-12-06T09:33Z`, sau khi merge `main` gồm P6-11):** `packages/contracts` `policy-gates.test.ts` 6 pass / 1 skip; `packages/db` integration 221 pass / 2 skip (2 skip là khoảng trống G7, G8); `apps/api` `policy-gates.test.ts` 2/2 pass; `pnpm test:scripts` 57/57; `test_release.sh` 25/25; lint, typecheck, gitleaks sạch.

---

## 2. Kết quả kiểm tra ngược (AC-3 Mutation Checks)

Tất cả kiểm tra ngược được chạy trên `packages/contracts/test/policy-gates.test.ts` ngày `2026-12-06T09:17Z`, sau đó khôi phục hoàn toàn bằng `git checkout -- <file>` (`git diff` phần mã nguồn sạch):

| Mutation thử nghiệm | File tạm sửa | Lệnh chạy | Kết quả thật | Trạng thái sau khôi phục |
|---|---|---|---|---|
| Bỏ kiểm tra `allowedApprovers.includes(receipt.approver_github_user_id)` (`approver_not_in_policy`) | `packages/contracts/src/release-eligibility.ts` | `pnpm --filter @aidevteam/contracts exec vitest run test/policy-gates.test.ts` | **FAIL** (exit code 1): 2 test fail (`[G3]` và `[G8]`) | Đã khôi phục sạch |
| Bỏ so sánh `manifest.target_sha !== request.targetSha` (`target_sha_mismatch`) | `packages/contracts/src/deploy-gate.ts` | `pnpm --filter @aidevteam/contracts exec vitest run test/policy-gates.test.ts` | **FAIL** (exit code 1): 1 test fail (`[G4]`, thiếu `target_sha_mismatch`) | Đã khôi phục sạch |
| Cho phép `SEV3` vượt qua kiểm tra `applicable_severities` trong `validateOpenStep` | `packages/contracts/src/hotfix.ts` | `pnpm --filter @aidevteam/contracts exec vitest run test/policy-gates.test.ts` | **FAIL** (exit code 1): 1 test fail (`[G6]`, `SEV3` trả `ok: true`) | Đã khôi phục sạch |

---

## 3. Tổng hợp kết quả các lệnh kiểm tra toàn repo (AC-4)

| Lệnh | Kết quả thật | Ghi chú |
|---|---|---|
| `pnpm lint` | Exit 0 (PASS) | Toàn repo sạch lint |
| `pnpm typecheck` | Exit 0 (PASS) | `packages/*` build + 5 workspace typecheck |
| `pnpm test` | Exit 0 (PASS) | `contracts`: 498 pass, 1 skip; `db`: 22 pass; `web`: 94 pass; `api`: 278 pass; `worker-runtime`: 73 pass |
| `TEST_DATABASE_URL=… pnpm test:integration` | `packages/db` PASS (221 pass, 2 skip); `apps/api` PASS (568 pass); `packages/worker-runtime` PASS (12 pass khi chạy riêng) | Khi chạy gộp tuần tự cả 3 workspace, `worker-runtime` `lease-contention.test.ts` gặp `HookTimeoutError` 10s tại `beforeAll` một lần, sau đó chạy lại `pnpm --filter @aidevteam/worker-runtime test:integration` pass 12/12 |
| `pnpm test:scripts` | Exit 0 (PASS, 57/57) | Gồm `ruleset-evidence.test.mjs`, `release-dossier.test.mjs`, `main-guard.test.mjs` |
| `bash tests/deploy/test_release.sh` | Exit 0 (PASS, 25/25) | Chạy với `docker`/`flock` giả lập |
| `node scripts/progress.mjs` | Exit 0 (PASS) | Release 0.1: 31/31 (100%); Toàn backlog: 76/111 (68%) |
| `pnpm audit --audit-level high` | Exit 0 (PASS) | 1 low vulnerability, 0 high/critical |

### 3.1 GATE-FIX-1 (01/01/2027, PostgreSQL cục bộ, chỉ chạy các file liên quan)

| Kiểm tra | Trước khi sửa code | Sau khi sửa code |
|---|---|---|
| `packages/contracts` unit | 4 test mới FAIL | 1034 pass, 1 skip (`[G2]`) |
| `packages/db` integration: `policy-gates`, `deploy-gate`, `deploy-gate-before-migrations`, `deployment-records`, `release-eligibility`, `hotfixes` | 4 test mới FAIL (gate trả `gate=pass`) | Lần chạy cả 6 file: 41 pass, 1 fail do mốc thời gian đặt sai trong test `[G7]` (không phải do gate). Sau khi sửa test, chạy lại `policy-gates`: 10/10 pass |
| `apps/api` integration: `clock-skew-audit`, `policy-gates`, `approvals` | Không chạy | 39/39 pass |

Chưa chạy trên image thật hay DB production.

---

## 4. Khoảng trống phát hiện được (không tự vá theo phạm vi P6-12)

1. **G2 — `scripts/ruleset-evidence.mjs` chưa kiểm bắt buộc `claude-review` trong `REQUIRED_STATUS_CHECKS`:**
   - *Mô tả:* `policies/approval-policy.yaml` (`github_controls.required_status_checks: [claude-review]`) và `docs/operations/RELEASE_POLICY.md` §8 yêu cầu `claude-review` là required check, nhưng `REQUIRED_STATUS_CHECKS` trong `scripts/ruleset-evidence.mjs` chỉ gồm `["ci", "e2e", "build (api)", "build (web)"]`. Nếu ruleset thiếu `claude-review`, `evaluateRulesetEvidence` vẫn trả `ENFORCED` (E3 PASS). Test `[G2]` trong `packages/contracts/test/policy-gates.test.ts` đang để `it.skip`.
   - *Rủi ro:* Có thể kết luận nhầm ruleset đã `ENFORCED` dù PR trên `main` không bị chặn khi thiếu `claude-review`.
   - *Đề xuất task mới:* Bổ sung kiểm tra `claude-review` vào `scripts/ruleset-evidence.mjs` (hoặc mục E3/E6) và kích hoạt test `[G2]`, kèm cập nhật `scripts/ruleset-evidence.test.mjs` (sau khi Owner chốt G-04).

2. **G1/G2 — Ruleset bảo vệ `main` chưa có bằng chứng `ENFORCED` trong repo (`G-04`):**
   - *Mô tả:* Theo `PHASE_5_REPORT.md` §3–4, `ruleset-evidence` chạy ngày 05/12 cho `NOT_ENFORCED` (E1–E4 FAIL); trong phiên headless này không gọi GitHub API nên trạng thái là `UNVERIFIED` / `IMPLEMENTATION_PENDING (ruleset G-04)`.
   - *Rủi ro:* `main-guard` chỉ phát hiện sau push/merge, không chặn được PR merge khi CI/`claude-review` fail ở mức GitHub ruleset.
   - *Đề xuất task mới:* Thao tác ngoài repo của Owner theo `docs/operations/G04_ALTERNATIVES.md`, sau đó chạy lại `pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main` và đính kèm kết quả.

3. **G7 — Dùng lại biên nhận đã deploy: ĐÃ VÁ (GATE-FIX-1, 01/01/2027):**
   - *Trước đây:* gate không đánh dấu biên nhận đã dùng, nên chạy lại `deploy/release.sh` tuần tự trong TTL vẫn qua.
   - *Hiện tại:* biên nhận có dòng `deployment_records` loại `deployed` bị từ chối với `approval:receipt_already_deployed`, kể cả khi sau đó đã `withdraw`. Các biên nhận cùng manifest được duyệt trước hoặc cùng lúc với nó cũng bị từ chối; biên nhận mới hơn và chưa dùng thì được nhận.
   - *Còn lại:* quy tắc dựa vào bản ghi deploy, viết sau smoke check. Deploy ở chế độ `--manual-approval`, hoặc deploy xong nhưng ghi bản ghi lỗi, không đánh dấu biên nhận. DB trước migration 0067 chưa có bảng này nên gate không chặn theo quy tắc này.

4. **G8 — Gỡ người duyệt khỏi allowlist: ĐÃ VÁ (GATE-FIX-1, 01/01/2027):**
   - *Trước đây:* gate chỉ kiểm tra danh sách người duyệt trong YAML policy.
   - *Hiện tại:* `release gate` và `release eligibility` từ chối với `approver_not_in_allowlist` (gate thêm tiền tố `approval:`) khi người duyệt không còn trong `user_allowlist`.
   - *Còn lại:* thêm lại người đó vào allowlist thì biên nhận cũ còn trong TTL có hiệu lực trở lại.

5. **G3/G7 — Xác minh comment tự động đang tắt trên production (`RELEASE_APPROVAL_VERIFY_ENABLED=false`):**
   - *Mô tả:* Theo `apps/api/src/worker-config.ts` và thiết kế hiện hành, luồng tự động fetch & xác minh comment `/approve-*` đang tắt mặc định, chờ policy 1.0.3 và cấu hình notification channel thật (O-08). Hiện tại giai đoạn 1 vẫn dựa vào đối chiếu thủ công của operator + `APPROVAL_RECORD.md` / CLI gate.
   - *Đề xuất task mới:* Kích hoạt sau khi Owner hoàn tất policy 1.0.3 và cấu hình `NOTIFICATION_EMAIL_ENABLED=true` (O-08).

6. **G6 — `ReleaseManifestV1` không có trường `severity` cho lô `release_train`:**
   - *Mô tả:* `hotfixes` chặn `SEV3`/`SEV4` (`severity_not_applicable`) và `release_trains` chặn gắn manifest `kind=emergency_hotfix`, nhưng schema `ReleaseManifestV1` (`packages/contracts/src/release-manifest.ts`) không có trường `severity` nên việc đảm bảo không đưa ticket `SEV1`/`SEV2` vào lô `release_train` hiện dựa vào quy trình lập manifest/dossier và kiểm tra khi gắn PR, chưa có rule schema ở tầng `evaluateDeployGate`.
   - *Đề xuất task mới:* Đánh giá thêm metadata severity hoặc đối chiếu issue severity khi `release:dossier` tổng hợp PR cho `release_train`.

---

## 5. Owner cần kiểm tra

- [ ] Rà soát kết quả 8 gate G1–G8 ở bảng §1 và 3 kết quả mutation ở §2.
- [ ] Chạy lệnh kiểm chứng ruleset thật trên `main` (có mạng/GitHub CLI): `pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main` và bật ruleset G-04 nếu chưa `ENFORCED`.
- [ ] Xem xét và ưu tiên các task xử lý khoảng trống ở §4 (đặc biệt G2 `claude-review` trong `ruleset-evidence.mjs`, và kế hoạch policy 1.0.3 cho `RELEASE_APPROVAL_VERIFY_ENABLED`).
- [ ] Ký xác nhận (signoff) cho các gate đủ điều kiện trước khi cập nhật `policies/approval-policy.yaml` (`automation_enforced`).

### Ô ký xác nhận của Owner

| Hạng mục | Giá trị |
|---|---|
| Người ký (Owner) | |
| Ngày ký (YYYY-MM-DD) | |
| Tham chiếu PR / Comment xác nhận | |
| Quyết định (`APPROVED` / `CHANGES_REQUESTED`) | |
