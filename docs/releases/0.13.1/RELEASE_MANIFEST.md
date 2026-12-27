# Release 0.13.1: Release manifest

> **ĐÃ THAY THẾ — KHÔNG DEPLOY (27/12/2026).** 0.13.1 không chạy ở khung 09:00 ngày 27/12; Owner dời toàn bộ nội dung sang **0.14.0** (`docs/releases/0.14.0/`, khung 17:00 cùng ngày). Không dùng lệnh, digest hay `/approve-*` của bản này. (§6.1 của file này hiển thị sai; bản đúng ở 0.14.0 §6.1.)
>
> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.13.1` | — |
| Thời điểm production dự kiến | Khung `09:00` ngày 27/12/2026, lô đầu tiên trong ngày (policy 1.0.3: được deploy muộn hơn mốc, không sớm hơn quá 15 phút) | Phạm vi Owner duyệt D-2026-12-26-05 (dự kiến khung 17:00 26/12, lỡ khung vì phiên Claude dừng trước 16:00) |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `846b985cae2153ee4fb2888c3e5116880cd9f6de` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:a4b1212031e384f172a0c480950e7cf37dcfdf584f7c60aa16b607d7ee337ae1` | build-image run 51897745177 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:e1d9fa8299abbf6899a530bf534d2912994288476045152ebe68b774a8eacd12` | build-image run 51897745177 |
| `pipeline_run_id` | `51897745184` (ci) · `51897745177` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:36675b399fb51dcfefb8510f94df5e7998ec4143dcb7fa35f1aff9b5d95499b6` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `7611f45f93065c1d3666d4061e607499eef4e6a4` (`7611f45`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:c1cff0eaa7758181450b5f053866e644b2aed33acc6c1070034a05461650f48a`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:c4dce33b9999ac437a69be030817d9825dfb1ef201d2ec4a50f1d2c451f8f698` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `7611f45`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Mount thư mục KEK** (#401 OPS-18) | `deploy/compose.yaml`: `${PROVIDER_SECRET_KEK_HOST_DIR:-/dev/null}:/run/secrets/kek:ro` cho `api` và `worker`; `host.env.example` thêm biến; tài liệu: thư mục `/etc/aidevteam/kek` 0500, file 0400, chủ sở hữu uid 1000 | Mount có hiệu lực ngay nếu `host.env` đã có `PROVIDER_SECRET_KEK_HOST_DIR`. `db:` secret store **vẫn tắt** cho tới khi `app.env` đặt `PROVIDER_SECRET_KEK_DIR` + `PROVIDER_SECRET_KEK_CURRENT` (bước D sau deploy) |
| **Đổi `usageMode` trên UI** (#402 GEM-5) | Permission `provider_account:usage_mode` chỉ `org_admin`; `PUT /provider-accounts/:id/usage-mode` bắt buộc step-up passkey; audit `provider.usage_mode_set`; nút "Đổi chế độ" | Bật ngay; cần passkey (WebAuthn đã cấu hình) mới dùng được |
| **Script release** (#405 OPS-19) | `release.sh`, `release-prepare.sh` nhận diện `GEMINI_CODING_ENABLED` | A2 tự cài |
| Tài liệu, governance, backlog (#398–#400, #403, #404, #406) | Quyết định D-2026-12-26-01..08; hồ sơ + báo cáo 0.13.0; CLAUDE.md §11; checklist GEM-4 và G2 | Không ảnh hưởng runtime |

## 3. PR merge từ `7611f45` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #398 | 2026-12-26 | docs(governance,backlog): record Owner decisions D-2026-12-26-01..04; add GEM-5 [DEC-1226] |
| #399 | 2026-12-26 | docs(release): 0.13.0 dossier for the 09:00 train on 2026-12-26 [REL-0130] |
| #400 | 2026-12-26 | docs(release): 0.13.0 post-release report and approval record [REL-0130] |
| #401 | 2026-12-26 | fix(deploy): mount KEK directory into api and worker for db: provider secrets [OPS-18] |
| #402 | 2026-12-26 | feat(api,web): org_admin switches provider account usageMode with passkey step-up [GEM-5] |
| #403 | 2026-12-26 | docs(claude-md,governance): add provider and passkey admin commands; record D-2026-12-26-05..08 [DOC-1226] |
| #404 | 2026-12-26 | docs(operations): GEM-4 E2E checklist and Gate G2 readiness after 0.13.1 [DOC-G2] |
| #405 | 2026-12-26 | fix(deploy,docs): check GEMINI_CODING_ENABLED in release scripts; force-recreate in KEK runbook [OPS-19] |
| #406 | 2026-12-26 | docs(backlog): GEM-5 merged; add OPS-18, OPS-19 |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 51897745184 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 51897745177 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| (không có) | — | — |

Schema giữ ở `0061_provider_usage_mode_google`. A6 phải báo current = expected = `0061`.

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `09:00` ngày 27/12/2026, lô đầu tiên trong ngày. Không có ngoại lệ.
- Backup DB chạy tự động ở `[4/8]` (không có migration nhưng script vẫn backup).

### 6.1 Kiểm tra trước bước 1 (operator, chỉ đọc)

```bash
grep -c '^PROVIDER_SECRET_KEK_HOST_DIR=/etc/aidevteam/kek
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về 7611f45f93065c1d3666d4061e607499eef4e6a4 (api: ghcr.io/residoken-wq/aidevteam-api@sha256:c1cff0eaa7758181450b5f053866e644b2aed33acc6c1070034a05461650f48a; web: ghcr.io/residoken-wq/aidevteam-web@sha256:c4dce33b9999ac437a69be030817d9825dfb1ef201d2ec4a50f1d2c451f8f698): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:36675b399fb51dcfefb8510f94df5e7998ec4143dcb7fa35f1aff9b5d95499b6
```
 /opt/aidevteam/host.env   # phải là 1
sudo stat -c '%u:%g %a %F' /etc/aidevteam/kek /etc/aidevteam/kek/aidev-kek-v1           # 1000:1000 500 directory / 1000:1000 400 regular file
```

Nếu dòng đầu ra `0`: vẫn deploy được (compose mount `/dev/null`, store tắt), nhưng bước D sẽ không bật được KEK.

### 6.2 Biến cấu hình

- **Không** phải thêm biến nào vào `app.env` để deploy.
- `GEMINI_CODING_ENABLED`, `SDK_AGENT_ENABLED` giữ **không đặt**. Từ bản này A5 tự phát hiện cả hai; không cần `grep` tay.

### 6.3 Đầu vào bước 1 (`release-prepare.sh`)

| Tham số | Giá trị |
|---|---|
| `--manifest-path` | `docs/releases/0.13.1/manifest.json` |
| `--manifest-sha256` | `a1cc21ab11d458b8190601198edf8f0740197a753c8c37b7682546668e41c069` (blob trong git, LF) |
| `--release-sh-sha256` | `882d900850e1a290efaeea288079d880c72dc0b2ae82a60592634c98abb51f84` (đổi ở #405) |
| `--manifest-digest` | `sha256:36675b399fb51dcfefb8510f94df5e7998ec4143dcb7fa35f1aff9b5d95499b6` |
| `--expected-flags` | `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (như 0.13.0) |
| `--prev-env` | `/etc/aidevteam/release-0.13.0.env` |
| `--not-before` | `"2026-12-27 08:45"` |
| `--install-changed-scripts` | **Bắt buộc**: `compose.yaml` đổi (#401), A2 dừng nếu thiếu cờ này; bản cũ giữ ở `compose.yaml.before-0.13.1` |

Script đổi từ `7611f45`: `compose.yaml` (#401), `release.sh`, `release-prepare.sh` (#405). `deploy.sh`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh` không đổi.

### 6.4 Sau deploy (operator)

1. Kiểm mount trong container (chỉ liệt kê tên file, không đọc nội dung):
   ```bash
   docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml exec api ls /run/secrets/kek
   ```
   Phải thấy `aidev-kek-v1`.
2. Bước D: thêm `PROVIDER_SECRET_KEK_DIR=/run/secrets/kek` và `PROVIDER_SECRET_KEK_CURRENT=1` vào `/etc/aidevteam/app.env`, rồi `up -d --no-deps --force-recreate api worker`.
3. Bước E: org_admin đặt key Anthropic trên `/provider-accounts` (cần passkey).
4. Comment `/approve-uat sha256:<digest>` → Approval Center thấy biên nhận.

### 6.5 Rollback

Không có migration; rollback app về 0.13.0 không ảnh hưởng schema. Nếu đã làm bước D mà rollback về 0.13.0: compose cũ không mount KEK nên `db:` store tắt lại (fail closed), key đã lưu vẫn còn trong DB.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về 7611f45f93065c1d3666d4061e607499eef4e6a4 (api: ghcr.io/residoken-wq/aidevteam-api@sha256:c1cff0eaa7758181450b5f053866e644b2aed33acc6c1070034a05461650f48a; web: ghcr.io/residoken-wq/aidevteam-web@sha256:c4dce33b9999ac437a69be030817d9825dfb1ef201d2ec4a50f1d2c451f8f698): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:36675b399fb51dcfefb8510f94df5e7998ec4143dcb7fa35f1aff9b5d95499b6
```
