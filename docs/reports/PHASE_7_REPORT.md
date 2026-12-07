# PHASE 7 REPORT: Dashboard vận hành, chi phí, cảnh báo và độ tin cậy (chốt 07/12/2026)

> Người soạn: Claude (AI). Số liệu lấy từ `pnpm progress`, `docs/backlog/issues-import.json` và lịch sử merge trên `main`.
> Báo cáo này **không** thay cho quyết định của Owner. Không có SLA/SLO nào được đặt trong Phase 7.

## 1. Tóm tắt điều hành

| Mục | Giá trị |
|---|---|
| Phase 7 | **8/8 task Master Plan đã MERGED**, cộng UX-01 (yêu cầu Owner, ngoài Master Plan) |
| Toàn backlog | Phase xong **8/11**, task xong **88/112** (79%) |
| Release 0.1 | 31/31. Production vẫn chạy **Release 0.3** (05/12), schema 0032 |
| Migration mới trong Phase 7 | 0036 (index `agent_runs`), 0037 (luật thông báo). Chưa chạy trên production |
| Phase 8 | Đã bắt đầu (D-2026-12-07-03); P8-01 merge trong ngày (#154) |

Phase 7 bổ sung lớp quan sát cho Control Center:
- theo dõi agent trực tiếp;
- chỉ số run và cảnh báo hiển thị;
- ước tính chi phí;
- dashboard danh mục project;
- lịch release, tra cứu audit, xuất biên nhận;
- luật thông báo và bản tin hằng ngày;
- runbook và diễn tập DR;
- đo tải.

Mọi phần đều chỉ đọc hoặc tắt mặc định. Không thay đổi luồng approval hay deploy.

## 2. Task và PR

| Task | Nội dung | PR | Ghi chú |
|---|---|---|---|
| P7-01 | Trạng thái agent trực tiếp | #141 | `GET /agents/monitor`; trạng thái suy ra từ heartbeat và lease |
| P7-02 | Chỉ số run, SLI, cảnh báo | #142 | `GET /metrics/runs`; giới hạn 10000 dòng và cờ `truncated`; migration 0036; ngưỡng cảnh báo mặc định `null` |
| P7-03 | Ước tính usage/token/chi phí | #143 | `GET /usage`; chỉ ước tính từ bảng giá trong code, không nhập hoá đơn |
| P7-04 | Dashboard danh mục project | #146 | `GET /portfolio?window=7d\|30d` |
| P7-05 | Lịch release, tra cứu audit, xuất biên nhận | #147 | Xuất biên nhận cần `audit:read` (D-2026-12-07-02); CSV chống injection; ghi audit khi xuất |
| P7-06 | Luật thông báo và bản tin | #148 | Migration 0037; chỉ chạy trong `notifier`, cần bật cả `NOTIFICATION_EMAIL_ENABLED` và `NOTIFICATION_RULES_ENABLED` |
| P7-07 | Runbook vận hành, diễn tập DR | #150 | `OPS_RUNBOOK.md`; `tests/dr/test_dr_drill.sh` 18/18 với PostgreSQL 16 |
| P7-08 | Đo tải, ngân sách hiệu năng | #153 | `PERFORMANCE_REPORT.md`; ngân sách là đề xuất `REQUIRES_OWNER_APPROVAL` |
| UX-01 | Giao diện responsive desktop/mobile | #149 | Yêu cầu Owner 07/12; inline style 317 → 0; dark mode; drawer mobile |

**Quyết định Owner trong Phase 7:**
- D-2026-12-07-01: viewer vẫn xem trang chi phí, không thêm quyền `usage:read`;
- D-2026-12-07-02: xuất biên nhận approval cần `audit:read`;
- D-2026-12-07-03: bắt đầu Phase 8, giao P8-01.

## 3. Evidence

| Hạng mục | Kết quả | Nguồn |
|---|---|---|
| CI `main` | Mọi PR Phase 7 merge khi đủ check `pass`, kể cả `e2e` | lịch sử PR |
| Mutation khi QA (Claude chạy lại) | P7-05: bỏ lọc `org_id`, bỏ ghi audit → test FAIL. P7-07: 2 mutation drill → FAIL. P7-08: bỏ kiểm localhost, bỏ kiểm `_test` → FAIL | mô tả PR #147, #150, #153 |
| Diễn tập DR | 18/18 bước pass trong container PostgreSQL 16, tổng 16.073 s | `docs/reports/DR_DRILL_REPORT.md` |
| Đo tải | Số đo thật trên máy dev Windows; Claude đo lại độc lập 3 endpoint, cùng bậc độ lớn | `docs/reports/PERFORMANCE_REPORT.md` §3, §8 |
| E2E responsive | `tests/e2e/responsive.e2e.cjs` chạy trên CI | PR #149 |

**Chưa có bằng chứng (`UNVERIFIED`):**
- hiệu năng trên VPS production (mọi số đo đều trên máy dev);
- diễn tập DR trên VPS; RPO/RTO `CHƯA CẤU HÌNH`;
- gửi email thật cho luật thông báo (SMTP chưa cấu hình).

## 4. Phát hiện từ đo tải (P7-08)

| Phát hiện | Mức độ | Đề xuất |
|---|---|---|
| `/portfolio?window=30d`: p95 ≈ 2,2 s ở 1 người dùng; sập ở 50 đồng thời | Cao khi dữ liệu lớn | Đẩy tổng hợp xuống SQL thay vì kéo hàng chục nghìn dòng về Node |
| Hết kết nối pool DB ở 50 đồng thời trả **HTTP 500** | Trung bình | Trả 503 + `Retry-After`; cân nhắc giới hạn đồng thời cho endpoint nặng |
| `/dashboard` quét toàn bảng `agent_runs` vì lọc theo `queued_at` | Trung bình | Index `(org_id, queued_at DESC, id DESC)` (cần migration) |
| `/metrics/runs?window=7d` bị cắt ở 10000 dòng khi org có nhiều run | Thấp, đã có cờ `truncated` | Tổng hợp bằng SQL để chỉ số không bị lệch |

Các đề xuất trên **chưa** có task trong Master Plan. Nếu Owner đồng ý, Claude sẽ mở task riêng.

## 5. Còn mở, mang sang phase sau

| Mục | Trạng thái | Ai làm |
|---|---|---|
| Duyệt ngân sách hiệu năng (`PERFORMANCE_REPORT.md` §6) | `REQUIRES_OWNER_APPROVAL` | Owner |
| Đặt RPO/RTO; diễn tập DR trên VPS | `CHƯA CẤU HÌNH` | Owner |
| Thêm `tests/dr/test_dr_drill.sh` vào CI | Chờ Owner đồng ý (sửa `.github/**`) | Owner |
| Bật luật thông báo (`NOTIFICATION_RULES_ENABLED`) | Tắt mặc định; cần SMTP | Owner |
| Tách SQL chỉ số run dùng chung giữa P7-02 và P7-06 | Ghi chú review, chưa có task | Claude đề xuất |
| Mang từ Phase 6: ký §5 `POLICY_TEST_EVIDENCE.md`, quyết định G2/G7/G8, policy 1.0.3 → SMTP | Chưa xong | Owner |
| Mang từ Phase 5: G-04 (ruleset `main`), R-33 (backup ngoài VPS) | Chưa xong | Owner |

**Release kế tiếp (0.4), operator cần làm:**
- dùng `release.sh --manual-approval`;
- chạy migration 0033–0037;
- copy `deploy/compose.yaml` và `deploy/collect-evidence.sh` lên `/opt/aidevteam/`;
- giữ `NOTIFICATION_RULES_ENABLED` tắt cho tới khi SMTP chạy được.

## 6. Phần còn lại của backlog

| Phase | Nội dung | Task còn | Ghi chú |
|---|---|---|---|
| 8 | Hỗ trợ người dùng cuối, CSKH | 10 | P8-01 xong; P8-02 chờ Owner duyệt ADR-006 |
| 9 | Tài liệu, đào tạo tự động | 7 | Cần xác minh điều khoản Codex, FFmpeg, TTS |
| 10 | Hardening, UAT, release | 7 | P10-06 `NOT AVAILABLE ON PLAN` (không tính) |

## 7. PR rủi ro thấp trong Phase 7 (SELF_MERGE_POLICY)

PR chỉ sửa backlog (`docs/backlog/**`), có mục "Tự merge: đủ điều kiện": #144, #151. PR chứa báo cáo này cũng thuộc nhóm đó (`docs/backlog/**`, `docs/reports/**`).

## Owner cần kiểm tra

- [ ] Duyệt hoặc chỉnh ngân sách hiệu năng ở `PERFORMANCE_REPORT.md` §6.
- [ ] Quyết định có mở task tối ưu hiệu năng (index `queued_at`, trả 503, tổng hợp bằng SQL) không.
- [ ] Đặt RPO/RTO; đồng ý thêm diễn tập DR vào CI.
- [ ] Duyệt ADR-006 (P8-01, Q1) để mở P8-02; trả lời Q2–Q4 khi thuận tiện.
- [ ] Việc mang từ Phase 5–6 ở §5.
