# State machines (O-04)

> Ngày: 26/11/2026 · Trạng thái: **§1 Task và §2 Agent run `OWNER APPROVED` (26/11/2026, D-2026-11-26-07)**; §3–§5 `PROPOSED` — tên trạng thái release chưa đối chiếu policy.
> O-04 yêu cầu tên trạng thái release lấy theo policy, nhưng `RELEASE_POLICY.md` v1.0.1 và v1.0.2 đang `SOURCE_MISSING`. Mọi tên dưới đây là đề xuất; cột "Tên theo policy" để trống cho tới khi có file policy.
> Code chỉ được dùng các máy trạng thái này sau khi Owner duyệt; mọi chuyển trạng thái đi qua endpoint riêng, cập nhật có điều kiện `WHERE status = :from` và ghi audit.

## 1. Task (P3-02/P3-04 — Release 0.1)

> Đã triển khai: `packages/contracts/src/task.ts` (test `task.test.ts` đọc bảng dưới đây và fail nếu code lệch), API `POST /projects/:slug/tasks/:number/transitions` (cập nhật có điều kiện), trigger DB `tasks_enforce_transition` (migration 0009). DONE yêu cầu người dùng xác nhận rõ (`confirmReviewed: true`, ghi audit); CANCELLED yêu cầu lý do.

```text
BACKLOG ─▶ TODO ─▶ IN_PROGRESS ─▶ IN_REVIEW ─▶ DONE
   │         │          │   ▲          │
   └────┬────┴──────────┘   └──────────┘ (changes requested)
        ▼
    CANCELLED
```

| Từ | Sang | Ai được làm (RBAC) | Điều kiện |
|---|---|---|---|
| BACKLOG | TODO | `task:write` | — |
| TODO | IN_PROGRESS | `task:write` | — |
| IN_PROGRESS | IN_REVIEW | `task:write` | — |
| IN_REVIEW | IN_PROGRESS | `task:write` | Có yêu cầu sửa |
| IN_REVIEW | DONE | `task:write` | CLAUDE.md §2 quy tắc 11: chỉ DONE khi đạt AC, có test, đã review — 0.1 ghi nhận bằng xác nhận của người, **không tự động** |
| BACKLOG/TODO/IN_PROGRESS | CANCELLED | `task:write` | Ghi lý do |

## 2. Agent run (P4 — mock worker)

```text
QUEUED ─▶ RUNNING ─▶ SUCCEEDED
   │         ├──────▶ FAILED        (exit ≠ 0, output không hợp lệ, timeout → fail closed)
   │         ├──────▶ CANCELLED     (chỉ khi WHERE status = 'RUNNING')
   │         └──────▶ INTERRUPTED   (tiến trình khởi động lại)
   └──────────────────▶ CANCELLED
```
Thành công chỉ khi exit 0 **và** output hợp lệ có `status = SUCCESS` (router §6.2).

Phase 4 (D-2026-11-30-03): **không thêm chuyển trạng thái**. Retry tự động là một **run mới** (`QUEUED`, `attempt + 1`, `retry_of` trỏ run cũ, `available_at` = thời điểm hết backoff); run cũ giữ trạng thái kết thúc. Mất lease (P4-04) dùng chuyển `RUNNING → INTERRUPTED` sẵn có với `error_code = lease_expired`. Tối đa 3 lần retry (D-2026-11-30-06). Hết lượt hoặc circuit breaker mở (D-2026-11-30-07) → run cuối được **đánh dấu** dead letter (`dead_lettered_at`, `dead_letter_reason` = `max_retries` | `circuit_open`); đây là thuộc tính, không phải trạng thái mới.

## 3. Release train (P6-03 / P6-03B; bảng `release_trains`)

`open ─▶ manifest_attached` hoặc `open ─▶ cancelled` (cả hai trạng thái đích đều terminal; trigger `release_trains_enforce_transition` chặn chuyển ngược, chặn sửa `org_id`/`project_id`/`train_date`/`train_window`/`opened_by_github_user_id`/`created_at`, chặn `DELETE`/`TRUNCATE` qua `forbid_mutation`).

| Trạng thái (`RELEASE_TRAIN_STATES`) | Ý nghĩa & ràng buộc | Ghi chú policy |
|---|---|---|
| `open` | Khởi tạo theo `(project_id, train_date, train_window)` qua CLI `admin release train open` | **1.0.4 (có hiệu lực từ 30/12/2026, #484; 1.0.3 lưu ở `archive/`):** `execution_windows_local` toàn cục 1–2 khung tăng dần (`09:00`, `17:00`), `max_batches_per_project_per_day` bằng số khung (`2`, `batch_strategy: one_manifest_per_project_per_window`), hỗ trợ `release_train.project_overrides` theo `(org_slug, project_slug)` (mặc định `[]`; `0..globalMax`, tập con `execution_windows_local`, `expires_on` tối đa 90 ngày, `0` = tạm khoá `project_train_frozen`), bắt buộc `--window <HH:MM>` khi khung toàn cục có > 1 khung (kể cả khi override chỉ còn 1 khung), từ chối khung lạ/ngoài override, override hết hạn, khung đã có lô, hoặc lô thứ `max + 1`. *(1.0.2 đã lưu trữ ở `archive/`: 1 khung `14:00`, tối đa 1 lô/ngày/project.)* |
| `manifest_attached` | Đã gắn bất biến `manifest_id` có `kind = 'release_train'` cùng `(org_id, project_id)` | Terminal; bắt buộc trước khi qua `admin release gate` (P6-08). Với 1.0.4, attach và gate kiểm tra thêm `project_overrides` hiệu lực theo `(org_slug, project_slug)` (từ chối override hết hạn, freeze, hoặc khung ngoài override) và thời điểm deploy rơi vào cửa sổ `[mốc khung − early_deploy_tolerance_minutes, …)` (`early_deploy_tolerance_minutes` 0..15, hiện là `15` phút trong `policies/approval-policy.yaml`) của đúng train gắn manifest; không có thời gian ân hạn cho manifest `1.0.3`. |
| `cancelled` | Huỷ train trước khi gắn manifest | Terminal; `manifest_id` phải `NULL`. |

Ràng buộc: approval khớp `target_sha` + `release_manifest_digest` + `pipeline_run_id` **tại thời điểm deploy** (§9); `ttl_minutes = null` → chặn deploy.

<details>
<summary>Bảng ánh xạ đề xuất ban đầu (Phase 0 trước khi có policy)</summary>

| Trạng thái đề xuất | Master Plan §6.1 | Tên theo policy |
|---|---|---|
| PLANNED | — | `SOURCE_MISSING` |
| MANIFEST_BUILT | `BUILD_MANIFEST` | `SOURCE_MISSING` |
| UAT_PENDING | — | `SOURCE_MISSING` |
| UAT_APPROVED | — | `SOURCE_MISSING` |
| PRODUCTION_PENDING | — | `SOURCE_MISSING` |
| PRODUCTION_APPROVED | — | `SOURCE_MISSING` |
| DEPLOYED | — | `SOURCE_MISSING` |
| ROLLED_BACK | — | `SOURCE_MISSING` |
| CLOSED | `CLOSED` | `SOURCE_MISSING` |
| CANCELLED / EXPIRED (`ttl_minutes`) | — | `SOURCE_MISSING` |

</details>

## 4. Hotfix (SEV1/SEV2 — theo `RELEASE_POLICY.md` §7, P6-04)

`INCIDENT_CONFIRMED → HOTFIX_BRANCH → TARGETED_TESTS → SECURITY_QA_REVIEW → AWAITING_SEPARATE_OWNER_APPROVAL → PRODUCTION_DEPLOY → HEALTHCHECK → INCIDENT_POSTMORTEM` (cộng trạng thái kết thúc `CANCELLED`, chỉ huỷ được từ các trạng thái trước `PRODUCTION_DEPLOY`). Owner duyệt riêng từng lần trên đúng manifest `kind = emergency_hotfix` (D-OWN-08, `approval_reuse_from_release_train: false`); triển khai trong `packages/contracts/src/hotfix.ts`, migration `0034_hotfixes`.

| Tên cũ (đề xuất trước policy) | Tên theo policy §7 (`HOTFIX_STATES`) | Ghi chú |
|---|---|---|
| `OPENED` | `INCIDENT_CONFIRMED` | Ghi nhận `incident_id` (`INC-YYYYMMDD-NNN`), severity theo `policy.emergency_hotfix.applicable_severities`, justification |
| `FIX_IN_PROGRESS` | `HOTFIX_BRANCH` → `TARGETED_TESTS` → `SECURITY_QA_REVIEW` | Branch `hotfix/<incident_id>-<slug>`, run CI xanh, reviewer GitHub ID dương |
| `OWNER_APPROVAL_PENDING` | `AWAITING_SEPARATE_OWNER_APPROVAL` | Gắn manifest `kind = emergency_hotfix` có `rollback_plan` |
| `APPROVED` | (điều kiện vào `PRODUCTION_DEPLOY`) | Kiểm qua `evaluateApprovalEligibility(... environment: "production" ...)` theo đúng digest manifest hotfix + đủ `evaluateReleaseGates` |
| `DEPLOYED` | `PRODUCTION_DEPLOY` → `HEALTHCHECK` | Backup trước deploy (`backup_file` + `backup_sha256`), ghi chú healthcheck |
| `POSTMORTEM` / `CLOSED` | `INCIDENT_POSTMORTEM` | Ghi chú kết quả + `incident_report_ref` (`docs/…` hoặc URL GitHub); terminal |
| — | `CANCELLED` | Terminal; chỉ chuyển được trước `PRODUCTION_DEPLOY` |

## 5. Support ticket (Phase 8 — ngoài 0.1)

Trạng thái thực tế trong `support_tickets.status` (migration `0041_support_tickets`, trigger tự quản `closed_at` ở `0045_support_tickets_closed_at`): `open | triaged | closed`.

Bảng chuyển hợp lệ (`SUPPORT_TICKET_STATUS_TRANSITIONS` trong `packages/contracts/src/support-ticket-status.ts`, endpoint `POST /support/products/:id/tickets/:ticketId/status`):
- `open → triaged`
- `open → closed`
- `triaged → closed`
- `triaged → open`
- `closed → open` (mở lại — trigger tự xoá `closed_at`)

Mọi chuyển trạng thái khác (kể cả tự chuyển sang chính nó hoặc `closed → triaged`) trả `422 invalid_ticket_transition`.

> **Lưu ý lịch sử:** Sơ đồ đề xuất ban đầu (`NEW → TRIAGED → IN_PROGRESS → WAITING_CUSTOMER → RESOLVED → CLOSED`) **chưa từng được triển khai** trong code hoặc migration.

## Owner cần kiểm tra
- [ ] Duyệt máy trạng thái Task và Agent run (cần cho P3, P4 trong 0.1).
- [ ] Bổ sung file policy để ánh xạ tên Release/Hotfix.
