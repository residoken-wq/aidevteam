# PHASE 4 REPORT — Agent runtime (chốt 01/12/2026)

> Quyết định chốt phase: **D-2026-12-01-02**.
> Tiến độ sau khi chốt (`pnpm progress`): Phase 5/11 · Task 57/111 · Release 0.1 31/31.

## 1. Tóm tắt điều hành

- Phase 4 có 13 task. 12 task tính tiến độ đã merge sau khi người review. P4-12 là `OPTIONAL` và chưa làm.
- **Đã có:**
  - hàng đợi bền và lease cho worker;
  - quản lý worktree;
  - retry/DLQ;
  - test tải nhiều worker;
  - Claude Manager (service nội bộ);
  - adapter coding qua Claude API (chỉ đề xuất patch);
  - cấu hình runner cách ly;
  - hợp đồng agy CLI (chỉ mock).
- **Chưa chạy trên hệ thống thật:**
  - chưa gọi Claude API thật;
  - runner chưa dựng trên VPS;
  - agy thật vẫn GATED.

## 2. Task và PR

| Task | Trạng thái | PR | Ghi chú |
|---|---|---|---|
| P4-01, P4-03, P4-07 | MERGED (partial) | #19 | Mock dispatch, log/run rút gọn cho Release 0.1 |
| P4-02 | MERGED | #57 | Hàng đợi bền (PostgreSQL) |
| P4-04 | MERGED | #58 | Lease, heartbeat, giới hạn đồng thời |
| P4-05 | MERGED | #56 | Worktree manager |
| P4-06 | MERGED | #68, #71 | Runner cách ly: rootful + `userns-remap` + gVisor, firewall `DOCKER-USER` + `INPUT`. **Phương án B: VPS riêng** (D-2026-12-01-01). Trên VPS: `CHƯA CHẠY` |
| P4-08 | MERGED | #62 | Retry có trần, DLQ |
| P4-09 | MERGED | #66 | Claude Manager (`claude-opus-5-5`), trần $100/tháng, fail closed; chưa có endpoint/UI |
| P4-10 | MERGED | #69 | `ClaudeCodingAdapter`: chỉ đề xuất patch, `verifyCodingPatch` fail closed; chưa nối dispatch |
| P4-11 | MERGED (partial) | #72 | Hợp đồng agy bằng mock; đối chiếu 25 log thật; chạy thật GATED (D-2026-11-30-14, R-30) |
| P4-12 | OPTIONAL | — | Chỉ làm sau khi O-06 được giải quyết |
| P4-13 | MERGED | #63 | Test tải nhiều worker, `docs/reports/P4-13_LOAD_REPORT.md` |

## 3. Evidence

- **CI trên `main` sau mỗi merge:** `ci`, `build (api)`, `build (web)`, `e2e`, `discover` đều pass. Lần cuối là sau #72.
- **Test chập chờn (R-29):** các test timing (Kanban AC-3, task-activity rate limit, run-retries CHECK, worker-leases graceful stop) thỉnh thoảng fail khi chạy cục bộ hoặc trên CI. Chạy lại thì pass. Chưa sửa gốc.
- `ENFORCEMENT_VERIFIED` **chưa** áp dụng cho runner (P4-06), vì chưa có bằng chứng trên VPS.

## 4. Còn mở, mang sang phase sau

| Mục | Cần gì |
|---|---|
| VPS runner riêng | Owner thuê/cấp; thông số, IP, chi phí `CHƯA CẤU HÌNH` |
| Kết nối VPS runner ↔ Control Center | Thiết kế và Owner duyệt |
| DNS qua resolver nhúng của Docker | Quyết định biện pháp (RUNNER_ISOLATION.md §5) |
| Claude API key + hạn mức $100 | Owner đưa vào secret manager và đặt spend limit trên Console |
| RBAC cho endpoint/UI Claude Manager | Quyết định Owner |
| Nối adapter coding vào dispatch | Quyết định Owner, sau khi có runner |
| agy thật | Chờ Google trả lời bằng văn bản (AGY_TERMS_INQUIRY.md) |

## Owner cần kiểm tra

- Phạm vi "partial" của P4-01/03/07/11 ở mục 2 có chấp nhận được không.
- Các việc ngoài repo ở mục 4.
- Code do AI viết; mọi PR đã được người review trước khi merge.
