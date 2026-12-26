# Release 0.13.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.13.0` | — |
| Thời điểm production dự kiến | Khung `09:00` ngày 26/12/2026, lô đầu tiên trong ngày (policy 1.0.3: được deploy muộn hơn mốc, không sớm hơn quá 15 phút) | Owner yêu cầu 26/12/2026 (D-2026-12-26-04, PR #398) |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `7611f45f93065c1d3666d4061e607499eef4e6a4` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:c1cff0eaa7758181450b5f053866e644b2aed33acc6c1070034a05461650f48a` | build-image run 51877117248 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:c4dce33b9999ac437a69be030817d9825dfb1ef201d2ec4a50f1d2c451f8f698` | build-image run 51877117248 |
| `pipeline_run_id` | `51877117242` (ci) · `51877117248` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:4aff85bc716450c94ada8971e009a65c976403d4f5a7d3bc6fcafca7d3e20110` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `f48d7e076a93fe1bcd3c25892acd2a26e5d7690f` (`f48d7e0`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:5772dfd98a3c7e42233826ebb7b44837e9b5bd0e6e6f352862542807825c9313`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:8d5b565c90ee676294aaeb57343ba16d45a08200dc2e8010695001f3b1f14dbf` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `f48d7e0`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Provider API key mã hoá + UI chỉ ghi** (#387 SEC-1, #395 SEC-3, #392 SEC-4) | Migration 0059 `provider_secrets` (AES-256-GCM, DEK bọc bằng KEK file trên host); `secret_ref` dạng `db:<uuid>`; `org_admin` đặt/thay/xoá key trên `/provider-accounts` (permission `provider_secret:write`, bắt buộc step-up passkey); lệnh CLI `provider secret rewrap` | **Fail closed** khi chưa đặt `PROVIDER_SECRET_KEK_DIR`/`PROVIDER_SECRET_KEK_CURRENT`: API đặt key trả `503 secret_store_unavailable`; ref `env:`/`file:` hiện có vẫn chạy |
| **Passkey + step-up 5 phút** (#390 SEC-2) | Migration 0060 `webauthn_credentials`, `webauthn_challenges`, cột step-up trên `sessions`; trang Hồ sơ → Bảo mật tài khoản | **Fail closed** khi chưa đặt `WEBAUTHN_RP_ID`/`WEBAUTHN_RP_NAME`/`WEBAUTHN_ORIGIN`: endpoint passkey trả `503 passkey_unavailable`, nên chưa ai đặt key qua UI được |
| **Chọn model theo cấu hình/agent** (#388 AGT-1) | `CODING_MODEL_ALLOWLIST`, `CODING_DEFAULT_MODEL`, `CLAUDE_MANAGER_MODEL`; adapter chọn theo provider account | Bật ngay. Không đặt = `claude-opus-5-5`. Agent có `model` ngoài allowlist → run fail `model_not_allowed` (mục 6.1) |
| **Gemini (API key) sau cờ** (#391 GEM-1, #394 GEM-2, #396 GEM-3) | Migration 0061 `provider_accounts.usage_mode` (`api`/`assisted`), CHECK `provider_usage.provider` thêm `google`; adapter `@google/genai` 3.12.0; UI hiển thị chế độ | **TẮT**: `GEMINI_CODING_ENABLED` không đặt = `false`; không có giá Gemini → mọi run Gemini fail closed. Account không phải anthropic được backfill `assisted` |
| **sdk_agent: gVisor, network none + relay** (#379 SDK-2b/2c, #385 SDK-2d) | Runner chạy agent trong gVisor, `--network none` + relay unix socket theo run; tool policy, env allowlist | **TẮT**: `SDK_AGENT_ENABLED` không đặt; chỉ ảnh hưởng VPS runner, không cài lên VPS production |
| **Script release** (#383 OPS-16) | `release-run.sh` đọc đủ log api từ lúc container khởi động (D1); `release-prepare.sh`/`release.sh` kiểm thêm cờ `SDK_AGENT_ENABLED` | A2 tự cài bản mới (mục 6.3) |
| Runner, tài liệu, ADR, backlog (#380–#382, #384, #386, #389, #393, #397; MO-10e #381) | ADR-015/016 ACCEPTED; hồ sơ 0.12.0; giới hạn tài nguyên systemd cho runner rootless (`deploy/runner/`, không cài lên VPS production) | Không ảnh hưởng runtime production |

## 3. PR merge từ `f48d7e0` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #379 | 2026-12-25 | feat: sdk_agent runner in gVisor, tool policy and env allowlist [SDK-2b, SDK-2c] |
| #380 | 2026-12-25 | docs(release): 0.12.0 dossier for the 09:00 train on 2026-12-25 [REL-0120] |
| #381 | 2026-12-25 | feat(deploy): per-org systemd resource limits for rootless runners [MO-10e] |
| #382 | 2026-12-25 | docs(release): 0.12.0 post-release report and approval record [REL-0120] |
| #383 | 2026-12-25 | fix(deploy): read full api startup logs for D1, check SDK_AGENT_ENABLED [OPS-16] |
| #384 | 2026-12-25 | docs(adr): ADR-015 encrypted provider keys via UI with passkey step-up [ADR-015] |
| #385 | 2026-12-25 | feat(worker): run sdk_agent with --network none via per-run UDS relay [SDK-2d] |
| #386 | 2026-12-25 | docs(adr): ADR-016 Gemini automation; accept ADR-015 open points [ADR-016] |
| #387 | 2026-12-25 | feat(sec): envelope-encrypted provider keys and db: secret_ref resolver [SEC-1] |
| #388 | 2026-12-25 | feat(api): select coding/manager model from config and agent, route adapter by provider [AGT-1] |
| #389 | 2026-12-25 | docs(backlog): SDK-2 and SEC-1 merged; add AGT-1 and GEM-0..4 [BL] |
| #390 | 2026-12-25 | feat(auth): WebAuthn passkeys and 5-minute session step-up [SEC-2] |
| #391 | 2026-12-25 | feat(api): add Gemini coding adapter behind a provider registry [GEM-1] |
| #392 | 2026-12-25 | feat(db): add provider secret rewrap for KEK rotation [SEC-4] |
| #393 | 2026-12-25 | docs(backlog): sync statuses after SEC-2, SEC-4, AGT-1, GEM-1 merges |
| #394 | 2026-12-25 | feat(api,db): wire Gemini provider behind GEMINI_CODING_ENABLED with usage_mode [GEM-2] |
| #395 | 2026-12-26 | feat(api,web): write-only provider secret UI with passkey step-up [SEC-3] |
| #396 | 2026-12-26 | feat(api,web): show usageMode and allow api-mode google key entry [GEM-3] |
| #397 | 2026-12-25 | docs(backlog): sync GEM-2 merged, SEC-3 and GEM-3 PR open |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 51877117242 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 51877117248 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0059_provider_secrets` | Bảng `provider_secrets` (ciphertext/nonce/auth_tag/wrapped_dek, `kek_version`, `key_hint` 4 ký tự; FK `(provider_account_id, org_id)`); không có cột plaintext | Thêm |
| `0060_webauthn_passkeys` | Bảng `webauthn_credentials`, `webauthn_challenges`; cột step-up trên `sessions` (NULL) | Thêm |
| `0061_provider_usage_mode_google` | `provider_accounts.usage_mode` NOT NULL DEFAULT `'api'` + CHECK; backfill `assisted` cho account không phải anthropic; CHECK `provider_usage.provider` nới thành `anthropic`/`google` | Thêm / nới CHECK / cập nhật dữ liệu |

Cả 3 migration có `down`; CI chạy `up → down → up` và test riêng. Down của 0061 tự từ chối khi đã có usage `google`. Trên production **không** chạy `migrate down` (mục 7).

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `09:00` ngày 26/12/2026, lô đầu tiên trong ngày (deploy muộn hơn mốc được phép). Không có ngoại lệ.
- Backup DB chạy tự động ở `[4/8]` trước khi migrate.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

### 6.1 Kiểm tra dữ liệu production **trước bước 1** (operator, chỉ SELECT)

```sql
-- (a) phải là 0: provider_usage.provider ngoài anthropic (0061 tạo lại CHECK)
SELECT count(*) FROM provider_usage WHERE provider <> 'anthropic';
-- (b) AGT-1: model đang gắn cho agent. Mọi giá trị khác NULL phải có trong CODING_MODEL_ALLOWLIST
--     (không đặt = chỉ claude-opus-5-5); nếu không, run của agent đó sẽ fail model_not_allowed.
SELECT model, count(*) FROM agents WHERE model IS NOT NULL GROUP BY model;
```

(a) khác `0` → **dừng release**, báo Claude/Owner. (b) có model ngoài allowlist → hoặc thêm vào `CODING_MODEL_ALLOWLIST` (model phải có giá trong `apps/api/src/manager/pricing.ts`), hoặc dừng và báo; không tự sửa dữ liệu.

### 6.2 Biến cấu hình `app.env`

- **Không bắt buộc** thêm biến nào để deploy: mọi biến mới không đặt đều fail closed.
- Để **dùng** tính năng đặt key trên UI (sau deploy, Owner quyết thời điểm):
  1. `WEBAUTHN_RP_ID`, `WEBAUTHN_RP_NAME`, `WEBAUTHN_ORIGIN` theo domain production (giá trị không phải secret; xem `docs/operations/PASSKEY_SETUP.md`).
  2. File KEK `aidev-kek-v1` (quyền `0400`, chủ sở hữu user chạy api) trong thư mục `PROVIDER_SECRET_KEK_DIR`, `PROVIDER_SECRET_KEK_CURRENT=1` (xem `docs/operations/KEK_ROTATION.md`). Claude không tạo, không đọc file này.
- **Không** đặt `SDK_AGENT_ENABLED`, `GEMINI_CODING_ENABLED`, `GEMINI_MODEL_ALLOWLIST`, `GEMINI_PRICING_JSON`. Bật cần Owner duyệt riêng (ADR-013 §2.1, ADR-016 §3.4).
- `release-prepare.sh` A5 giờ đã kiểm `SDK_AGENT_ENABLED` (#383) nhưng **chưa** kiểm `GEMINI_CODING_ENABLED`. Operator kiểm tay: `grep -c '^GEMINI_CODING_ENABLED=true' /etc/aidevteam/app.env` phải là `0` (chỉ đếm, không in giá trị).

### 6.3 Đầu vào bước 1 (`release-prepare.sh`)

| Tham số | Giá trị |
|---|---|
| `--manifest-path` | `docs/releases/0.13/manifest.json` |
| `--manifest-sha256` | `06c13dd697cc8cadbf2ce16f87b65a4efeeb72434a77049a4dc4f3a84a385415` (blob trong git, LF) |
| `--release-sh-sha256` | `287ec4d0246d395a42fc65da6030d0ce583aa3366aee0c6f78662e46b145fa38` (đổi ở #383) |
| `--manifest-digest` | `sha256:4aff85bc716450c94ada8971e009a65c976403d4f5a7d3bc6fcafca7d3e20110` |
| `--expected-flags` | `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (như 0.12.0) |
| `--prev-env` | `/etc/aidevteam/release-0.12.0.env` |
| `--not-before` | `"2026-12-26 08:45"` |

Script đổi từ `f48d7e0`: `release.sh`, `release-prepare.sh`, `release-run.sh` (#383) — A2 tự cài bản mới và giữ bản cũ. `deploy.sh`, `compose.yaml`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh` **không** đổi; không cần `--install-changed-scripts`.

### 6.4 Sau deploy (operator)

1. `/provider-accounts` hiển thị cột chế độ (API/Hỗ trợ) và trạng thái key; khi chưa cấu hình KEK/WebAuthn, đặt key báo lỗi rõ ràng (503), không ảnh hưởng run hiện có.
2. Hồ sơ → Bảo mật tài khoản: khi chưa đặt `WEBAUTHN_*`, mục passkey báo chưa khả dụng.
3. Một run coding thử (nếu có) vẫn dùng model như trước (`claude-opus-5-5` khi không cấu hình).
4. Comment `/approve-uat sha256:<digest>` → Approval Center thấy biên nhận.

### 6.5 Rollback app nhưng giữ migration

Dự kiến bản 0.12.0 chạy được trên schema 0061: 0059/0060 chỉ thêm bảng/cột NULL; 0061 thêm cột có mặc định và nới CHECK (`UNVERIFIED`: chưa chạy thử 0.12.0 trên schema 0061). Không chạy `migrate down`.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về f48d7e076a93fe1bcd3c25892acd2a26e5d7690f (api: ghcr.io/residoken-wq/aidevteam-api@sha256:5772dfd98a3c7e42233826ebb7b44837e9b5bd0e6e6f352862542807825c9313; web: ghcr.io/residoken-wq/aidevteam-web@sha256:8d5b565c90ee676294aaeb57343ba16d45a08200dc2e8010695001f3b1f14dbf): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:4aff85bc716450c94ada8971e009a65c976403d4f5a7d3bc6fcafca7d3e20110
```
