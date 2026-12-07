# Phạm vi thay đổi sau Release 0.3 (`SCOPE_SINCE_0.3`)

> **Trạng thái:** `DRAFT — CHỜ OWNER CHỐT PHẠM VI` · Người soạn: AI Agent (không phải người duyệt).
> **Phiên bản release kế tiếp:** `CHƯA CẤU HÌNH` (Owner chưa chốt số version).
> **`target_sha`:** `CHƯA CẤU HÌNH` (mốc đối chiếu hiện tại là `HEAD` trên nhánh `ai/P10-04A-uat-draft`, trùng `origin/main` tại `3caaba122a9c5605ce263f88c149a89853aaad20`).
> **Mốc trước:** Release 0.3 đóng băng tại `0c31870baade43123a206dbe6c6dce6d0e72d9d3` (`docs/releases/0.3/RELEASE_MANIFEST.md`).

---

## 1. Thống kê merge từ `0c31870` tới `HEAD`

Đối chiếu trực tiếp bằng `git log --merges` cục bộ trong phạm vi `0c31870..HEAD`:
- Tổng số merge commit (`git log --merges --oneline 0c31870..HEAD`): **70** commit, gồm:
  - **46 PR merge vào `main`** (`git log --merges --first-parent --reverse --oneline 0c31870..HEAD`, từ `#121` đến `#168`, không có `#163`, `#164`);
  - **24 merge đồng bộ nhánh** (`Merge remote-tracking branch 'origin/main' into HEAD`, `Merge origin/main into ...`, `chore(merge): ...`) nằm trên lịch sử nhánh trước khi PR merge vào `main`.

### Bảng 46 PR đã merge sau `0c31870`

| # | PR | Commit merge | Task ID | Tóm tắt | Vùng ảnh hưởng |
|---|---|---|---|---|---|
| 1 | #122 | `3f50a2b` | `OPS-03` | `release-dossier.mjs` đọc đúng phiên bản policy đang có hiệu lực | `ops`, `test` |
| 2 | #121 | `5f8323c` | `REL-0.3` | Manifest Release 0.3 đóng băng tại `0c31870` và runbook production | `docs` |
| 3 | #123 | `dd9cb1f` | `P6-09` | Bộ đánh giá hiệu lực & hết hạn approval (`admin release eligibility`) | `API`, `DB/CLI`, `docs`, `test` |
| 4 | #124 | `fd480d2` | `REL-0.3` | Báo cáo sau release 0.3 và bản ghi approval draft | `docs` |
| 5 | #125 | `33ec44e` | `REL-0.3` | Ghi nhận lý do Owner cho phép release 0.3 cùng ngày trong `DECISION_LOG.md` | `docs` |
| 6 | #126 | `3ea50d2` | `P6-03` | Ghi nhận release train hằng ngày theo từng project (`admin release train`) | `DB migration`, `CLI`, `docs`, `test` |
| 7 | #127 | `b8b2a42` | `P6-08` | Ghi quyết định kênh email và digest manifest JSON vào `DECISION_LOG.md` | `docs` |
| 8 | #128 | `5434181` | `P6-03` | Cập nhật trạng thái backlog `P6-03`, `P6-09` đã merge | `docs` |
| 9 | #129 | `7f7db39` | `P6-08` | Bản nháp Release Policy v1.0.3 (`proposals/`) chờ Owner rà soát | `docs`, `ops` |
| 10 | #130 | `c68903b` | `P6-04` | Luồng hotfix SEV1/SEV2 và bảng sự kiện append-only (`admin release hotfix`) | `DB migration`, `CLI`, `docs`, `test` |
| 11 | #131 | `2504d22` | `P6-08` | Gate lúc deploy gắn SHA, digest, image, run (`admin release gate`, `deploy/release.sh`) | `DB/CLI`, `ops`, `docs`, `test` |
| 12 | #132 | `6fd9565` | `P6-10` | Thông báo email qua outbox cho approval và hotfix (tắt mặc định) | `API`, `DB migration`, `ops`, `docs`, `test` |
| 13 | #133 | `875b7c1` | `P6-08` | Cập nhật trạng thái backlog `P6-04`, `P6-08`, `P6-10` đã merge | `docs` |
| 14 | #134 | `70a8c7b` | `OPS-06` | Service `notifier` riêng trong `deploy/compose.yaml` để xử lý outbox email | `API`, `ops`, `docs`, `test` |
| 15 | #135 | `4965112` | `P6-11` | `deploy/collect-evidence.sh`, mở rộng `release.sh`, `release:postmortem`, `POST_DEPLOY_RUNBOOK.md` | `ops`, `docs`, `test` |
| 16 | #137 | `7852cb3` | `P6-11` | Cập nhật trạng thái backlog `P6-11` đã merge | `docs` |
| 17 | #136 | `f2384c7` | `P6-12` | Bộ test chấp nhận và báo cáo bằng chứng cho 8 gate policy (`POLICY_TEST_EVIDENCE.md`) | `docs`, `test` |
| 18 | #138 | `f00346a` | `P6-06` | Hàng đợi chỉ đọc trên `/approvals` (Release train, Hotfix đang mở, Hạn hiệu lực approval) | `UI`, `API`, `docs`, `test` |
| 19 | #139 | `a0757d0` | `P6-12` | Cập nhật backlog đóng `P6-06`, ghi `P6-12` chờ ký | `docs` |
| 20 | #140 | `f2f4c41` | `P6-12` | Báo cáo tổng kết Phase 6 (`docs/reports/PHASE_6_REPORT.md`) | `docs` |
| 21 | #141 | `f7922a1` | `P7-01` | Màn hình giám sát agent và worker trực tiếp (`/agents/monitor`, `GET /agents/monitor`) | `UI`, `API`, `ops`, `docs`, `test` |
| 22 | #142 | `886c4ac` | `P7-02` | Số liệu thực thi run và cảnh báo chỉ hiển thị (`/metrics`, `GET /metrics/runs`) | `UI`, `API`, `DB migration`, `ops`, `docs`, `test` |
| 23 | #143 | `906f904` | `P7-03` | Phân tích usage và chi phí ước tính tách bạch hoá đơn (`/usage`, `GET /usage`) | `UI`, `API`, `docs`, `test` |
| 24 | #144 | `7e2f918` | `P7-03` | Cập nhật backlog `P7-01`..`P7-03` đã merge | `docs` |
| 25 | #145 | `2bb00b7` | `P7-05` | Ghi quyết định RBAC `D-2026-12-07-01/02` (viewer xem `/usage`, xuất biên nhận cần `audit:read`) | `docs` |
| 26 | #146 | `924ab5d` | `P7-04` | Dashboard danh mục dự án có lọc & drilldown (`/portfolio`, `GET /portfolio`) | `UI`, `API`, `docs`, `test` |
| 27 | #147 | `cd773a9` | `P7-05` | Lịch release (`/releases/calendar`), trình duyệt audit (`/audit`) và xuất biên nhận JSON/CSV | `UI`, `API`, `docs`, `test` |
| 28 | #148 | `ef7f4d0` | `P7-06` | Luật cảnh báo run và email bản tin hằng ngày trong `notifier` (tắt mặc định) | `API`, `DB migration`, `ops`, `docs`, `test` |
| 29 | #149 | `2872e74` | `UX-01` | Giao diện responsive desktop/mobile, drawer điều hướng, `.table-wrap`, dark mode, a11y | `UI`, `docs`, `test` |
| 30 | #150 | `5a41dc7` | `P7-07` | Runbook vận hành sự cố (`OPS_RUNBOOK.md`), diễn tập DR (`tests/dr/test_dr_drill.sh`) & alert escalation | `ops`, `docs`, `test` |
| 31 | #151 | `3e0e1ff` | `UX-01` | Cập nhật backlog `P7-04`..`P7-07` đã merge và bổ sung `UX-01` | `docs` |
| 32 | #152 | `1651924` | `P8-01` | Ghi quyết định `D-2026-12-07-03` bắt đầu Phase 8 | `docs` |
| 33 | #153 | `8d46758` | `P7-08` | Bộ công cụ đo tải cục bộ (`scripts/loadtest/*`) và `PERFORMANCE_REPORT.md` | `ops`, `docs`, `test` |
| 34 | #154 | `a1efeab` | `P8-01` | Đặc tả Product Registry, Support SDK (`SUPPORT_SDK_SPEC.md`) và đề xuất `ADR-006` | `API` (contracts), `docs`, `test` |
| 35 | #155 | `7617f36` | `P7-08` | Đóng Phase 7 trong backlog và lập `PHASE_7_REPORT.md` | `docs` |
| 36 | #156 | `53a451a` | `P8-02` | Ghi quyết định duyệt `ADR-006` và mở task `PERF-01` | `docs` |
| 37 | #157 | `4b22159` | `PERF-01` | Tối ưu hiệu năng: index `queued_at`, trả `503` khi bão hoà pool, tổng hợp SQL cho `/metrics/runs` | `API`, `DB migration`, `docs`, `test` |
| 38 | #158 | `41cfd40` | `P8-02A` | Backend Support Product Registry (`/support/products*`) và Support Gateway (`/support/embed/*`, tắt mặc định) | `API`, `DB migration`, `ops`, `docs`, `test` |
| 39 | #159 | `4176e74` | `P8-02` | Cập nhật backlog `P8-02A` và `PERF-01` đã merge | `docs` |
| 40 | #160 | `359807a` | `P8-02C` | Giao diện chỉ đọc Support Product Registry (`/support`, `/support/[slug]`) | `UI`, `docs`, `test` |
| 41 | #162 | `5f29e33` | `P8-02B` | Trang nhúng `/embed`, CSP `frame-ancestors` động trong `proxy.ts`, API `frame-policy` và `@aidevteam/support-sdk` | `UI`, `API`, `docs`, `test` |
| 42 | #161 | `e153c83` | `P8-03A` | Knowledge Base theo product/version (`/support/products/:id/kb/*`, duyệt bất biến, tra cứu `simple`) | `API`, `DB migration`, `docs`, `test` |
| 43 | #165 | `e302164` | `P8-02` | Cập nhật backlog `P8-02` đã merge, `P8-03`/`P8-04`/`P10-03` đang thực hiện | `docs` |
| 44 | #166 | `051c3e2` | `TEST-01` | Ổn định test tích hợp cục bộ, bổ sung `LOCAL_TESTING.md` và sửa `kanban-drawer.e2e.cjs` | `docs`, `test` |
| 45 | #167 | `e2091e2` | `P10-02A` | Bộ kiểm thử hồi quy cách ly cross-org & cross-project trên 123 API operations (`ISOLATION_REPORT.md`) | `docs`, `test` |
| 46 | #168 | `3caaba1` | `P10-03` | Bộ kiểm thử chịu lỗi tiến trình thật `tests/resilience/run-resilience.mjs` (`RESILIENCE_REPORT.md`) | `docs`, `test` |

---

## 2. DB Migration mới (`0033` → `0040`)

Release 0.3 dừng ở migration `0032_release_approval_receipts`. Release kế tiếp cần chạy thêm **8 migration** (`0033`–`0040`):

| Số | Tên migration | PR / Task | Nội dung chính | Ghi chú triển khai |
|---|---|---|---|---|
| `0033` | `release_trains` | #126 / `P6-03` | Bảng `release_trains` (tối đa 1 train/ngày/project, index, FK) | Bổ sung bảng mới (additive) |
| `0034` | `hotfixes` | #130 / `P6-04` | Bảng `hotfixes` và `hotfix_events` (append-only, trigger chặn sửa/xoá lịch sử) | Bổ sung bảng mới (additive) |
| `0035` | `notification_outbox` | #132 / `P6-10` | Bảng `notification_outbox` cho email outbox | Bổ sung bảng mới (additive) |
| `0036` | `agent_runs_metrics_idx` | #142 / `P7-02` | 3 index trên `agent_runs` (`org_active`, `org_finished_at`, `org_started_at`) | Thêm index trên bảng có sẵn |
| `0037` | `notification_rules` | #148 / `P7-06` | Mở rộng `event_kind` trên `notification_outbox` (`run_alert_firing`, `run_alert_resolved`, `daily_digest`) + cột `dedupe_key` | Sửa constraint & thêm cột trên `notification_outbox` (bảng mới từ 0035, rỗng nếu chưa bật) |
| `0038` | `agent_runs_queued_at_idx` | #157 / `PERF-01` | Index tổng hợp `agent_runs_org_queued_at_idx (org_id, queued_at DESC, id DESC)` | Thêm index trên `agent_runs` |
| `0039` | `support_registry` | #158 / `P8-02A` | Các bảng `support_products`, `support_product_environments`, `support_product_releases`, `support_token_nonces`, `support_conversations`, `support_messages` | Bổ sung bảng mới (additive) |
| `0040` | `support_kb_documents` | #161 / `P8-03A` | Bảng `support_kb_documents` kèm `tsvector('simple')` và trigger bất biến sau khi `approved`/`archived` | Bổ sung bảng mới (additive) |

> **Lưu ý rollback:** Theo quy tắc vận hành, **không** chạy `migrate down` trên production khi có lỗi dữ liệu; nếu rollback ở tầng ứng dụng về image 0.3 khi `notifier` đang chạy ở 0.4+, cần chạy `docker compose stop notifier` (xem `docs/reports/PHASE_6_REPORT.md` §4).

---

## 3. Cờ cấu hình mới mặc định tắt / chưa đặt ngưỡng (`.env.example`)

| Biến môi trường | Mặc định | PR / Task | Hành vi khi giữ mặc định | Yêu cầu nếu muốn bật |
|---|---|---|---|---|
| `NOTIFICATION_EMAIL_ENABLED` | `false` | #132 / `P6-10` | Service `notifier` ở chế độ idle, không gửi email ra ngoài | Cần cấu hình đủ `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD_FILE` (mode 600), `NOTIFICATION_EMAIL_FROM`, `NOTIFICATION_EMAIL_TO` |
| `NOTIFICATION_RULES_ENABLED` | `false` | #148 / `P7-06` | Không đánh giá luật cảnh báo run và không gửi bản tin hằng ngày | Chỉ chạy trong `notifier`; cần bật đồng thời `NOTIFICATION_EMAIL_ENABLED=true` |
| `NOTIFICATION_DIGEST_TIME_LOCAL` | *(rỗng)* | #148 / `P7-06` | Tắt bản tin tổng hợp hằng ngày theo giờ `Asia/Ho_Chi_Minh` | Đặt dạng `HH:MM` và bật 2 cờ email/rules ở trên |
| `SUPPORT_GATEWAY_ENABLED` | `false` | #158 / `P8-02A` | Toàn bộ `/support/embed/**` (API) và `/embed` (web) trả `404 Not Found`; UI `/support` chỉ đọc vẫn hoạt động kèm banner báo gateway đang tắt | Bật `true` khi Owner duyệt mở widget công khai cho origin đã cấu hình trong `allowed_origins` và đã nạp secret (`env:AIDEV_SECRET_SUPPORT_*` hoặc `file:/run/secrets/support-*`) |
| `AGENT_MONITOR_STALE_MS` | *(rỗng)* | #141 / `P7-01` | Dùng mặc định theo `WORKER_LEASE_MS` | Đặt số ms (`100..3600000`) nếu muốn chỉnh ngưỡng stale riêng |
| `RUN_ALERT_FAILURE_RATE`, `RUN_ALERT_QUEUE_WAIT_P95_MS`, `RUN_ALERT_QUEUED_MAX_AGE_MS`, `RUN_ALERT_RUNNING_UNCONFIRMED` | *(rỗng / `null`)* | #142 / `P7-02` | Bảng cảnh báo trên `/metrics` hiển thị trạng thái `Chưa cấu hình ngưỡng`; chỉ hiển thị, không gửi thông báo | Đặt ngưỡng số nếu muốn đánh giá `ok` / `firing` trên `/metrics` |

*(Các cờ đã có từ Release 0.3 vẫn tắt mặc định: `RELEASE_APPROVAL_VERIFY_ENABLED=false`, `GITHUB_ISSUES_ENABLED`, `CLAUDE_PR_REVIEW_ENABLED`, `GITHUB_CHECKS_PUBLISH_ENABLED`, `MOCK_WORKER_ENABLED`, `APPROVAL_REPO` rỗng.)*

---

## 4. Mục cần Owner chốt trước khi tạo `RELEASE_MANIFEST.md`

| # | Hạng mục | Trạng thái hiện tại | Tham chiếu |
|---|---|---|---|
| 1 | Số phiên bản (`release_version`) | `CHƯA CẤU HÌNH` | Theo train sau `0.3.0` |
| 2 | Commit chốt phạm vi (`target_sha`) | `CHƯA CẤU HÌNH` | Cần chọn SHA sau khi xong các PR hardening/UAT còn lại |
| 3 | Ký hoặc rà soát §5 `POLICY_TEST_EVIDENCE.md` và quyết định G2/G7/G8 | Chờ Owner (`P6-12`) | `docs/reports/POLICY_TEST_EVIDENCE.md`, `PHASE_6_REPORT.md` §4 |
| 4 | Phê duyệt hoặc kích hoạt Policy `v1.0.3` và cấu hình SMTP cho `notifier` | Bản nháp đã merge (#129), SMTP chưa cấu hình | `docs/operations/proposals/RELEASE_POLICY_v1.0.3.md` |
| 5 | Trạng thái các cờ khi deploy (`RELEASE_APPROVAL_VERIFY_ENABLED`, `NOTIFICATION_*`, `SUPPORT_GATEWAY_ENABLED`) | Mặc định tắt; dùng `--manual-approval` nếu chưa bật verify | `docs/reports/PHASE_6_REPORT.md` §4, `SUPPORT_GATEWAY.md` |
| 6 | Phê duyệt ngân sách hiệu năng, RPO/RTO và việc giữ nguyên quy tắc `1 task / nhiều worker` | `CHƯA CẤU HÌNH` / chờ duyệt | `PERFORMANCE_REPORT.md`, `PHASE_7_REPORT.md`, `RESILIENCE_REPORT.md` §5 |
| 7 | Rà soát danh sách 18 `EXEMPT_OPERATIONS` trong `ISOLATION_REPORT.md` | Chờ xác nhận | `docs/reports/ISOLATION_REPORT.md` §2 |

---

## Owner cần kiểm tra

- [ ] Đối chiếu bảng 46 PR (#121–#168) xem có PR nào cần giữ lại hay chờ thêm tính năng trước khi đóng băng `target_sha`.
- [ ] Chốt số phiên bản (`release_version`, hiện `CHƯA CẤU HÌNH`) và ngày train dự kiến cho bản sau `0.3.0`.
- [ ] Quyết định trạng thái các cờ tắt mặc định khi lên staging/production (`SUPPORT_GATEWAY_ENABLED`, `NOTIFICATION_EMAIL_ENABLED`, `NOTIFICATION_RULES_ENABLED`, `RELEASE_APPROVAL_VERIFY_ENABLED`).
- [ ] Xác nhận các mục tồn đọng từ Phase 6–10 ở §4 trước khi yêu cầu soạn `RELEASE_MANIFEST.md` chính thức.
