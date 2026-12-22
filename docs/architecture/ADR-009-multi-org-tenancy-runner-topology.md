# ADR-009: Mô hình đa tổ chức và bố trí runner theo org

- **Trạng thái:** `ACCEPTED` (soạn theo D-2026-12-21-21; Owner duyệt bằng việc merge PR #332 ngày 22/12/2026, D-2026-12-22-02)
- **Ngày:** 21/12/2026
- **Người soạn:** Claude (AI)
- **Liên quan:**
  - [Plan đa tổ chức v1.1](proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md)
  - D-2026-12-21-17 (Q1), D-2026-12-21-19 (Q3), D-2026-12-21-20 (Q4), D-2026-12-21-22 (Q6)
  - [REAL_AGENT_RUN.md](REAL_AGENT_RUN.md), [ADR-003](ADR-003-queue.md)
  - `docs/reports/MO-02_TENANT_SCOPE_INVENTORY.md`

---

## 1. Bối cảnh

- Control Center đã có `orgs`, RBAC theo org, và `org_id` trên phần lớn bảng nghiệp vụ.
- Execution Plane (Worker API và runner trên VPS runner) **chưa** có ranh giới org. Kiểm tra code tại `af1cc56` cho thấy ba điểm (F-01):
  - Worker API xác thực bằng danh sách hash token chung `WORKER_API_TOKEN_SHA256` (`worker-api.controller.ts` `authorize`).
  - `worker_instances` (migration 0020) không có `org_id`.
  - `RunQueue.claim()` chọn run `QUEUED` theo `w.type`, không lọc org (`run-queue.service.ts:159`).
- Owner giữ nguyên hạ tầng: một VPS production (Control Plane) và một VPS runner (4 vCPU, 16 GB, 250 GB; D-2026-12-21-16).

## 2. Quyết định đề xuất

### 2.1 Ranh giới tenant

1. **Org là ranh giới tenant**, đồng thời là ranh giới bảo mật và chi phí. Thứ bậc: org → project → task → run → artifact.
2. Mọi request, run và token hoạt động trong **đúng một** org đã xác thực:
   - user: org lấy từ session và membership;
   - runner: org lấy từ credential runner.
   Không bao giờ lấy org từ body, header tự khai hay tham số tool.
3. Bảng thuộc tenant phải có `org_id` trực tiếp. Quan hệ cha–con dùng composite FK `(…, org_id)`, theo mẫu đã có ở `workers_project_same_org_fk` (migration 0006).
4. **Chưa dùng RLS** (D-2026-12-21-22). Lớp phòng thủ gồm:
   - composite FK;
   - truy vấn có `org_id` (kiểm kê MO-02);
   - bộ test 2 org (MO-03), là điều kiện của gate G1.

### 2.2 Credential runner gắn org

Bảng mới (tên logic, chốt khi làm MO-04):

```text
runner_credentials(
  id, org_id → orgs, label, token_sha256 UNIQUE,
  max_concurrency CHECK 1..2,          -- cap mỗi org (D-2026-12-21-20)
  created_by_user_id, created_at, expires_at NOT NULL, revoked_at
)
worker_instances + org_id NOT NULL, + runner_credential_id → runner_credentials
```

- Token chỉ lưu dạng hash. Platform Operator tạo token bằng admin CLI (có ghi audit), và nhận token **một lần** ở stdout trên máy operator.
- `authorize()` trả về `{ orgId, credentialId }`. `register`, `claim`, `heartbeat`, `complete`, `repoToken`, `proposePatch` và `pullRequest` đều kiểm tra `org_id` của run khớp với org của credential. Không khớp thì trả **404**, không tiết lộ run tồn tại.
- `claim()` thêm điều kiện `r.org_id = $org`.
- Cap đồng thời ở hai tầng, kiểm trong cùng transaction claim:
  - mỗi org: lấy từ `runner_credentials.max_concurrency`, tối đa 2;
  - toàn VPS: cấu hình `RUNNER_GLOBAL_MAX_CONCURRENCY=3`, đếm run `RUNNING` có lease của mọi org.
- **Tương thích ngược:** token chung `WORKER_API_TOKEN_SHA256` vẫn chạy sau cờ `WORKER_API_LEGACY_TOKEN_ORG=<org_slug>` và chỉ được claim run của org đó. Bỏ hẳn sau khi runner hiện tại chuyển sang credential mới. Thiếu cờ thì token chung bị từ chối (fail closed).

### 2.3 Bố trí runner trên VPS runner (Q1, Q4)

| Hạng mục | Quyết định |
|---|---|
| Mô hình | Mỗi org **một runner instance**: một Compose project `aidevteam-runner-<org_slug>` |
| Cô lập | `runtime: runsc` (gVisor), UID 10001, `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, không mount Docker socket (giữ nguyên `compose.runner.yaml`) |
| Tách theo org | Docker network riêng; volume workspace `/srv/runner/<org_slug>/`; cache git riêng; file token `/etc/aidevteam/runner-<org_slug>.token` (0600, chỉ operator đọc) |
| Đối tượng | Chỉ org nội bộ hoặc org đã đồng ý bằng văn bản về việc dùng chung kernel host (D-2026-12-21-17). Org khách bên ngoài cần runner riêng: quyết định hạ tầng sau |
| Năng lực | Toàn VPS tối đa 3 run, mỗi org tối đa 2 (D-2026-12-21-20). Vượt CPU (3 × 2 vCPU trên 4 vCPU), nên MO-10 phải đo thời gian build/test (R-36) |
| Dọn dẹp | Xoá worktree sau mỗi run, ghi bằng chứng (đường dẫn, dung lượng trước/sau) vào log run |
| Firewall | Giữ `runner-firewall.sh`; egress chỉ tới Control Center và GitHub (đã có) |

### 2.4 Những điều **không** làm

- Không tạo VM riêng cho từng org trên hạ tầng hiện có.
- Không lập lịch chéo org trên cùng một instance.
- Không đưa Claude key hay secret của org lên VPS runner (giữ bất biến của ADR-007 và D-6).

## 3. Phương án đã cân nhắc

| Phương án | Kết quả |
|---|---|
| A. Một runner instance mỗi org trên VPS hiện có (gVisor) | **Đề xuất.** Phù hợp D-2026-12-21-17 |
| B. VM riêng mỗi org | Không khả thi khi giữ hạ tầng; để dành cho org khách bên ngoài |
| C. Một runner dùng chung, token gắn org ở tầng claim | Không chọn: workspace, cache và network dùng chung giữa các org |
| D. RLS ngay | Hoãn tới P2 (D-2026-12-21-22) |

## 4. Hệ quả

- Cần migration (`runner_credentials`, `worker_instances.org_id`). Bản ghi `worker_instances` cũ gắn vào org mặc định qua cờ legacy; không đoán org cho dữ liệu cũ.
- Thêm việc vận hành: tạo, thu hồi credential theo org, và chạy runner instance theo org (`add-org-runner.sh`, MO-10).
- Màn `agent-monitor` đếm theo org (MO-02, bảng A).

## 5. Test bắt buộc (gate G1/G2)

- Runner của org A claim run của org B → không nhận được. Callback trên run của org B → 404. Có ghi audit (T04).
- Credential bị thu hồi hoặc hết hạn → 401 ngay ở request kế tiếp. Lease đang giữ hết hạn theo cơ chế hiện có.
- Cap: org A đạt 2 run thì không claim thêm. Toàn VPS đạt 3 run thì không org nào claim thêm.
- Token chung khi không có `WORKER_API_LEGACY_TOKEN_ORG` → 401.
- Hai org có slug worker trùng nhau không ảnh hưởng nhau.

## 6. Owner cần kiểm tra

- Tên và vị trí file token, volume trên VPS runner.
- Thời hạn mặc định của credential runner. Đề xuất 90 ngày, Owner chốt.
- Lộ trình bỏ token chung.
