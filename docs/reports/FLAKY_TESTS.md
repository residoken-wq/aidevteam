# Báo cáo rà soát test chập chờn (KI-017 / TEST-07)

> **Ngữ cảnh:** Thực hiện rà soát theo task `TEST-07` trên máy 2 (`WIN-4FRKS01RHKL`, Windows `win32`, Node `v24.22.3`, pnpm `10.34.9`, PostgreSQL `127.0.0.1:55432`) tại commit `713e8edacf1bb455038b0de9a63a2569ae0acdad` (branch `ai/TEST-07-flaky-audit`). Chỉ ghi số liệu đã chạy thật; các hạng mục không chạy trên máy này được đánh dấu `UNVERIFIED`.

---

## 1. Bảng tổng hợp kết quả kiểm tra

| Nhóm / Test | Số lần fail / tổng chạy | Máy | Thời gian đo | Thông báo lỗi rút gọn | Giả thuyết nguyên nhân | Đề xuất sửa |
|---|---:|---|---|---|---|---|
| `pnpm --filter @aidevteam/contracts test` (63 files, 931 passed, 1 skipped) | `0 / 5` | `WIN-4FRKS01RHKL` (máy 2) | 8.80s – 17.08s | — | Ổn định trên máy 2. | Không cần sửa. |
| `pnpm --filter @aidevteam/web test` (61 files, 319 passed) | `0 / 5` | `WIN-4FRKS01RHKL` (máy 2) | 13.15s – 18.31s | — | Ổn định trên máy 2. | Không cần sửa. |
| `pnpm --filter @aidevteam/worker-runtime test` (11 files, 88 passed) | `0 / 5` | `WIN-4FRKS01RHKL` (máy 2) | 10.16s – 33.89s | — | Không fail, nhưng thời gian dao động mạnh (10.2s vs 33.9s; riêng test `refuses non-ai branches...` dao động 1.3s–9.1s) do chi phí spawn `git` trên Windows và I/O đĩa. | Theo dõi timeout khi chạy song song nhiều tiến trình `git` trên Windows. |
| `pnpm --filter @aidevteam/api test` — 38/39 files (399 tests) | `0 / 5` | `WIN-4FRKS01RHKL` (máy 2) | 18.52s – 40.33s (toàn bộ) | — | 38 file còn lại ổn định. | Không cần sửa. |
| `apps/api/test/unit/openapi-routes.test.ts` › `Route ↔ OpenAPI spec parity (AC-2)` | `5 / 5` *(deterministic fail)* | `WIN-4FRKS01RHKL` (máy 2) | ~0.08s (test) | `Route ↔ OpenAPI spec mismatch: Routes in OpenAPI spec but MISSING in Nest controllers: POST /support/products/{id}/tickets/{ticketId}/status-feedback/publish` | **Không phải flaky, cũng không phải lỗi trên `main`** (Claude QA): `main` (`713e8ed`) không có route này trong `docs/api/openapi.json` hay `apps/api/src` (`git grep` = 0). Route thuộc P8-10C (#295, chưa merge); máy 2 còn `packages/contracts/dist` build từ branch P8-10C nên test đọc spec cũ. | Trên máy chạy nhiều branch: chạy `pnpm build:packages` lại trước khi test (hoặc xoá `dist`). Không cần sửa code. |
| `apps/api/test/unit/coding-runner.test.ts` › `D6-2` | `0 / 5` | `WIN-4FRKS01RHKL` (máy 2) | 3.67s – 3.85s (test ~1.82s–1.88s) | Trước đây fail trên máy 2; hiện tại PASS 5/5 trên `713e8ed`. | Xem §2 bên dưới: nguyên nhân gốc từ đường dẫn 8.3 `ADMINI~1` của `os.tmpdir()` đã được vá ở `c76f1bb` / `006b0ad` (`[TEST-02]`); `git` global config (`core.autocrlf=true`, `init.defaultBranch=master`) đã được cô lập trong test và `safeGit`. | Giữ `fs.realpathSync.native` cho mọi temp path dùng với `SAFE_HELPER_PATH_RE`; cân nhắc cô lập `HOME` / `GIT_CONFIG_NOSYSTEM=1` cho cả helper `git()` trong test. |
| `packages/db/test/integration/run-retries-migration.test.ts` (5 tests) | `0 / 2` | `WIN-4FRKS01RHKL` (máy 2) | `#1: 97,139 ms` (`95.83s`)<br>`#2: 70,260 ms` (`69.06s`) | Vượt xa ngưỡng 30s (gần ngưỡng 120s). | Chạy `resetSchema` + `migrateUp` toàn bộ 47+ migrations (mỗi file 1 transaction `fsync`) trong `beforeEach` cho cả 5 `it(...)`, cộng thêm 1 vòng `down` → `up` ở `it #1` (~7 lượt migrate). | Giảm số lần `resetSchema` + `migrateUp` lặp lại (gộp setup hoặc dùng snapshot/template DB nếu được phép) để tránh chạm trần 120s. |
| `packages/db/test/integration/provider-usage-coding-migration.test.ts` (1 test) | `0 / 2` | `WIN-4FRKS01RHKL` (máy 2) | `#1: 27,791 ms` (`26.59s`)<br>`#2: 34,522 ms` (`33.35s`) | Lượt #2 vượt 30s (đã được `vitest.config.mts` nâng lên 120s). | Chạy toàn bộ 47+ migrations `up` + rollback 1 phần trên PostgreSQL Windows với `fsync` mỗi migration. | Giữ `hookTimeout`/`testTimeout = 120_000` ở `packages/db/vitest.config.mts`; chạy integration DB tuần tự (`--no-file-parallelism`). |
| `packages/db/test/integration/run-patch-proposals-migration.test.ts` (2 tests) | `0 / 2` | `WIN-4FRKS01RHKL` (máy 2) | `#1: 32,580 ms` (`31.41s`)<br>`#2: 38,027 ms` (`36.78s`) | Cả 2 lượt đều vượt 30s (đã được `vitest.config.mts` nâng lên 120s). | `beforeEach(() => resetSchema(pool))` chạy lại toàn bộ 47+ migrations cho 2 test liên tiếp. | Gộp các assertion không xung đột hoặc dùng 1 lần `migrateUp` trong `beforeAll` nếu không làm bẩn schema. |
| E2E Playwright (`tests/e2e/run-local.sh`) & các bài chạy trên máy 1 / Linux CI | `UNVERIFIED` | — | — | — | Không chạy trên Windows trong phạm vi `TEST-07`. | Đối chiếu kết quả máy 1 / Linux CI nếu cần theo dõi tiếp `KI-017`. |

---

## 2. Phân tích chi tiết `coding-runner.test.ts` D6-2 trên máy 2

### Số liệu đo được trên máy 2 (`WIN-4FRKS01RHKL`)
- `os.tmpdir()` trả về: `C:\Users\ADMINI~1\AppData\Local\Temp`
- `fs.realpathSync(os.tmpdir())` trả về: `C:\Users\ADMINI~1\AppData\Local\Temp` *(không bung tên ngắn 8.3 `ADMINI~1`)*
- `git config core.autocrlf`: `true`
- `git config init.defaultBranch`: `master`
- Chạy riêng `vitest run test/unit/coding-runner.test.ts -t "D6-2"` **5/5 PASS**:
  - `#1`: `3,852 ms` (test `1,858 ms`)
  - `#2`: `3,690 ms` (test `1,828 ms`)
  - `#3`: `3,673 ms` (test `1,816 ms`)
  - `#4`: `3,827 ms` (test `1,879 ms`)
  - `#5`: `3,796 ms` (test `1,860 ms`)

### Giả thuyết & bằng chứng

1. **Đường dẫn Windows & 8.3 short path (`ADMINI~1`) — Đã xác nhận là nguyên nhân gốc trước đó:**
   - Trong `packages/worker-runtime/src/repo-mirror.ts`, `SAFE_HELPER_PATH_RE = /^[A-Za-z0-9_.:\\/-]+$/` không cho phép ký tự `~`.
   - Trên máy 2, `os.tmpdir()` và `fs.realpathSync(os.tmpdir())` đều giữ nguyên `ADMINI~1`, khiến `credFile` bị `RepoMirrorError("unsafe_path")` từ chối trước khi commit `c76f1bb` (`fix(worker-runtime): expand 8.3 short tmpdir for repo credential file [TEST-02]`) và `006b0ad` chuyển sang dùng `fs.realpathSync.native(credDir)`.
   - Hiện tại trên `713e8ed`, D6-2 đã có bản vá này nên pass 5/5.

2. **`git` config toàn cục của máy 2 (`core.autocrlf=true`, `init.defaultBranch=master`):**
   - Máy 2 đang đặt `core.autocrlf=true` và `init.defaultBranch=master`.
   - Trong `coding-runner.test.ts` `beforeEach`, test đã tự đặt `git(repo, "init", "-q", "-b", "main")` và `git(repo, "config", "core.autocrlf", "false")`.
   - Trong `packages/worker-runtime/src/git.ts`, `buildSafeGitEnv()` luôn gán `HOME` là thư mục tạm rỗng và `GIT_CONFIG_NOSYSTEM=1`, nên `CodingRunner` và `syncRepoMirror` không đọc `.gitconfig` toàn cục của máy 2.
   - Rủi ro còn lại rất nhỏ: hàm helper `git()` trong `coding-runner.test.ts` không đặt `GIT_CONFIG_NOSYSTEM=1` hay `HOME` riêng, nên nếu sau này có test mới không gọi `-b main` hoặc `core.autocrlf false`, kết quả có thể phụ thuộc config máy.

3. **Tốc độ đĩa và timeout:**
   - `describe("CodingRunner (D-6, D6-1)")` đặt `timeout: 60_000`. Khi chạy lẻ, D6-2 mất ~1.8s–1.9s; khi chạy trong toàn bộ suite `@aidevteam/api`, các test của `coding-runner.test.ts` mất 0.4s–6.7s.
   - Tuy nhiên trên Windows, chi phí spawn `git` dao động mạnh khi đĩa bận (ví dụ bộ `@aidevteam/worker-runtime` dao động từ `10.2s` đến `33.9s`), nên nếu chạy song song nhiều file test spawn `git` cùng lúc, thời gian có thể tăng gấp 3–4 lần.

---

## 3. Phân tích 3 file migration test chậm nhất (Integration DB)

Chạy tuần tự từng file (`--no-file-parallelism`) với `TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_m2_test`, mỗi file 2 lượt:

| File | Lượt 1 | Lượt 2 | Kết quả | Ghi chú |
|---|---:|---:|---|---|
| `packages/db/test/integration/run-retries-migration.test.ts` | `97,139 ms` (`95.83s`) | `70,260 ms` (`69.06s`) | `5/5 PASS` (2/2 lượt) | 5 test, mỗi test chạy `resetSchema` + `migrateUp` toàn bộ 47+ migrations; `it #1` thêm 1 vòng `down` → `up`. |
| `packages/db/test/integration/provider-usage-coding-migration.test.ts` | `27,791 ms` (`26.59s`) | `34,522 ms` (`33.35s`) | `1/1 PASS` (2/2 lượt) | Lượt #2 vượt 30s. |
| `packages/db/test/integration/run-patch-proposals-migration.test.ts` | `32,580 ms` (`31.41s`) | `38,027 ms` (`36.78s`) | `2/2 PASS` (2/2 lượt) | Cả 2 lượt vượt 30s do 2 test đều `resetSchema` + `migrateUp`. |

**Nhận xét:** `packages/db/vitest.config.mts` hiện đã nâng `hookTimeout` và `testTimeout` lên `120_000` (với ghi chú chạy 39+ migrations trên Windows/WSL2 vượt 30s). Với tốc độ hiện tại của `run-retries-migration.test.ts` (lên tới `97.1s`), file này đã đạt ~81% trần `120s`; nếu số lượng migration tiếp tục tăng hoặc I/O PostgreSQL tăng khi có tiến trình khác, test này có nguy cơ chạm timeout `120s`.

### TEST-10 — Chặn timeout `30_000ms` ở các test migration (`ai/TEST-10-migration-test-timeouts`)

- Lúc 02:50 ngày 21/12/2026 trên máy 1, `packages/db/test/integration/support-kb-migration.test.ts` (`applies 0040 up -> down -> up cleanly and creates GIN + status indexes`) bị lỗi `TestTimeoutError: Test timed out in 30000ms` do `describe(..., { timeout: 30_000 })` ghi đè `testTimeout: 120_000` của `vitest.config.mts` trong khi một lượt up → down → up phải chạy qua hơn 49 migrations.
- Rà soát 31 file `*migration*.test.ts` / có gọi `migrateDown` trong `packages/db/test/integration/`: 25 file đã có `{ timeout: 120_000 }`; 6 file dưới đây chỉ đặt `{ timeout: 30_000 }` và dùng `beforeEach(resetSchema)`.
- Đo tuần tự 1 lần (`--no-file-parallelism`) với `TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_test` trên toàn bộ `packages/db/test/integration/` (40 files, 262 passed, 2 skipped): tổng thời gian giảm từ `1036.52s` xuống `953.75s`.

| File | Số `it` | Trước | Sau | Cách xử lý |
|---|---:|---:|---:|---|
| `packages/db/test/integration/support-kb-migration.test.ts` | 3 | `26,050 ms` | `12,319 ms` | Đổi `{ timeout: 30_000 }` → `{ timeout: 120_000 }`; chuyển `resetSchema` từ `beforeEach` sang `beforeAll` (3 `it` dùng slug riêng, `it` #2/#3 tự gọi `migrateUp`). |
| `packages/db/test/integration/support-tickets-migration.test.ts` | 2 | `14,593 ms` | `8,591 ms` | Đổi `{ timeout: 30_000 }` → `{ timeout: 120_000 }`; chuyển `resetSchema` từ `beforeEach` sang `beforeAll`. |
| `packages/db/test/integration/support-ticket-task-links-migration.test.ts` | 2 | `25,272 ms` | `6,800 ms` | Đổi `{ timeout: 30_000 }` → `{ timeout: 120_000 }`; chuyển `resetSchema` từ `beforeEach` sang `beforeAll`. |
| `packages/db/test/integration/support-ticket-severity-decisions-migration.test.ts` | 3 | `22,171 ms` | `30,292 ms` | Đổi `{ timeout: 30_000 }` → `{ timeout: 120_000 }`; giữ `beforeEach(resetSchema)` vì `seed()` dùng chung `github_user_id` và slug ở `it` #2/#3. |
| `packages/db/test/integration/support-tickets-closed-at-migration.test.ts` | 2 | `24,139 ms` | `16,226 ms` | Đổi `{ timeout: 30_000 }` → `{ timeout: 120_000 }`; giữ `beforeEach(resetSchema)` vì `seedTicketDeps()` dùng chung slug `cat-org` ở cả 2 `it`. |
| `packages/db/test/integration/workers-remote-coding-type-migration.test.ts` | 2 | `19,731 ms` | `15,529 ms` | Đổi `{ timeout: 30_000 }` → `{ timeout: 120_000 }`; giữ `beforeEach(resetSchema)` để cô lập trạng thái `workers` cho guard `migrateDown` ở `it` #2. |

---

## 4. Owner cần kiểm tra

- [ ] Xác nhận giữ mở hay thu hẹp `KI-017` sau khi bản vá 8.3 short path (`c76f1bb` / `006b0ad`) đã giúp `coding-runner.test.ts` D6-2 pass 5/5 trên máy 2.
- [ ] Duyệt mở task riêng để xử lý lỗi lệch `openapi-routes.test.ts` (`POST /support/products/{id}/tickets/{ticketId}/status-feedback/publish` có trong OpenAPI spec nhưng thiếu ở Nest controller) — phát hiện deterministic 5/5 trong quá trình chạy lặp `@aidevteam/api`.
- [ ] Quyết định có mở task tối ưu `run-retries-migration.test.ts` (hiện 70s–97s, sát trần 120s) trước khi số lượng file migration tăng thêm hay không.

---

## 5. TEST-11 — integration API

> **Ngữ cảnh:** Thực hiện điều tra theo task `TEST-11` trên máy 2 (`WIN-4FRKS01RHKL`, Windows `win32`, PostgreSQL `127.0.0.1:55432`) đối với 2 file integration API lỗi trong lượt chạy toàn repo lúc 03:01 ngày 21/12. Chạy tuần tự từng file (`--no-file-parallelism`) với `TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_m2_test` sau `pnpm build:packages`.

### Bảng tổng hợp trước và sau sửa

| File / Test | Trước sửa (3 lần) | Triệu chứng & thông báo lỗi | Nguyên nhân gốc | Cách xử lý | Sau sửa (3 lần) |
|---|---|---|---|---|---|
| `apps/api/test/integration/github-sync.test.ts` › `AC-5` | `0 / 3` PASS (`3 / 3` FAIL)<br>`#1: 78.23s` (`AC-5: 2,553 ms`)<br>`#2: 82.68s` (`AC-5: 2,644 ms`)<br>`#3: 43.22s` (`AC-5: 751 ms`) | `AssertionError` tại dòng 553:<br>`expected 1797799236194 to be greater than 1797799242208` (lệch `-6,014 ms` / `-5,997 ms` / `-5,518 ms`). | `GithubSyncService` đặt `processed_at = now()` và `next_attempt_at = now() + 2s` theo đồng hồ PostgreSQL (`now()`). Trên máy 2, đồng hồ PostgreSQL (`127.0.0.1:55432`) chậm hơn `Date.now()` của Node trên Windows khoảng `7,436 ms` (đo trực tiếp `SELECT now()` vs `Date.now()`). Vì backoff lần 1 là `2s`, `db_now + 2s` vẫn nhỏ hơn `Date.now()` ~`5.5–6.0s`. Không phải bug trong `apps/api/src`. | Trong `github-sync.test.ts` (dòng 541–556), truy vấn thêm `processed_at` và so sánh `next_attempt_at.getTime() > processed_at.getTime()` (cùng đồng hồ PostgreSQL `now()`), giữ nguyên ý nghĩa assertion mà không nới ngưỡng. | `3 / 3` PASS<br>`#1: 60.70s` (`AC-5: 4,784 ms`)<br>`#2: 118.56s` (`AC-5: 6,657 ms`)<br>`#3: 91.45s` (`AC-5: 12,182 ms`) |
| `apps/api/test/integration/run-metrics-sql-equivalence.test.ts` › `matches computeRunMetrics...` | `0 / 3` PASS (`3 / 3` FAIL)<br>`#1: 134.87s` (test 1: `60,057 ms`)<br>`#2: 119.18s` (test 1: `60,032 ms`)<br>`#3: 92.61s` (test 1: `60,033 ms`) | `TestTimeoutError: Test timed out in 60000ms.` tại dòng 309 (`describe` đặt `timeout: 60_000`). | `seedRandomRuns(seedValue, now, 260)` chạy tuần tự 3 câu `pool.query(...)` tự commit cho mỗi run (~680 transaction `fsync` mỗi seed × 3 seed = ~2,040 `fsync` riêng lẻ), vượt quá 60s trên PostgreSQL Windows. | Gộp toàn bộ `createInstances` + vòng lặp insert/update trong `seedRandomRuns` vào một transaction duy nhất (`BEGIN` ... `COMMIT` trên 1 `PoolClient`), giảm từ ~680 `fsync`/seed xuống `1 fsync`/seed mà giữ nguyên 100% dữ liệu, RNG và assertion. | `3 / 3` PASS<br>`#1: 115.45s` (test 1: `46,949 ms`)<br>`#2: 59.70s` (test 1: `34,540 ms`)<br>`#3: 62.33s` (test 1: `38,757 ms`) |
| `apps/api/test/integration/run-metrics-sql-equivalence.test.ts` › `isolates org A metrics...` | `1 / 3` PASS (`2 / 3` FAIL)<br>`#1: 52,649 ms` (FAIL mismatch)<br>`#2: 40,422 ms` (PASS)<br>`#3: 257 ms` (FAIL FK) | `#1`: `afterMetrics` nhiều hơn `beforeMetrics`.<br>`#3`: `violates foreign key constraint "agent_runs_lease_owner_fkey"` trong `beforeEach`. | Hệ quả trực tiếp của timeout ở test 1: khi Vitest ngắt test 1 ở `60s`, vòng lặp async `seedRandomRuns` của test 1 vẫn chạy ngầm trên pool và chèn thêm row vào `agent_runs` / `worker_instances` xen vào `beforeEach` và test 2. | Khi test 1 hoàn tất trong transaction trước khi kết thúc (không còn timeout), hiện tượng rò rỉ async sang test 2 chấm dứt hoàn toàn. | `3 / 3` PASS<br>`#1: 8,142 ms`<br>`#2: 8,444 ms`<br>`#3: 6,420 ms` |

- **Chạy toàn bộ `apps/api` integration sau sửa:** `pnpm --filter @aidevteam/api test:integration` — **62 / 62 files passed, 950 / 950 tests passed** (`2045.11s`, `exit_code: 0`).

---

## 6. TEST-12 — Cô lập thư mục migration đích cho test migration riêng lẻ (`ai/TEST-12-migration-prefix-dir`)

- **Ngữ cảnh:** `packages/db/test/integration/*-migration.test.ts` trước đây chạy toàn bộ chuỗi migration (`migrateUp(pool)`) rồi `migrateDown` nhiều bước về migration đích và `migrateUp` lại toàn bộ phần sau, làm mỗi test chậm theo tổng số migration (`run-retries-migration.test.ts` từng chạm 70s–97s, sát trần 120s).
- **Cách làm:**
  - Thêm `migrationsDirUpTo(version)` và `cleanupMigrationsDir(dir)` trong `packages/db/test/integration/helpers.ts` (copy các file `NNNN_*.up.sql` / `.down.sql` có version `<= version` sang thư mục tạm trong `os.tmpdir()` và dọn trong `afterAll`).
  - Áp dụng cho tất cả 24 file `packages/db/test/integration/*-migration.test.ts` (giữ nguyên `migrate.test.ts` chạy toàn chuỗi): mỗi test chỉ `migrateUp(pool, migDir)` tới migration đích và `migrateDown(pool, 1, migDir)` 1 bước.
- **Số đo thật (`TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/aidevteam_m2_test pnpm --filter @aidevteam/db test:integration`, 42 files, 268 passed, 2 skipped):**
  - **Tổng thời gian:** giảm từ **`2159.64s`** xuống **`1053.63s`** (giảm ~51.2%).
  - **`run-retries-migration.test.ts`:** giảm từ **`26.28s`** (và 70s–97s ở các lượt trước) xuống **`8.45s`**.
  - **5 file chậm nhất trước khi sửa:**
    1. `task-contract-approval-issue-migration.test.ts`: `145.71s` (`145,707 ms`)
    2. `migrate.test.ts`: `113.91s` (`113,914 ms`)
    3. `constraints.test.ts`: `109.07s` (`109,067 ms`)
    4. `worker-leases.test.ts`: `90.31s` (`90,313 ms`)
    5. `task-pull-requests-migration.test.ts`: `88.87s` (`88,871 ms`)
  - **5 file chậm nhất sau khi sửa:**
    1. `release-trains.test.ts`: `77.19s` (`77,188 ms`)
    2. `worktree-leases.test.ts`: `66.87s` (`66,873 ms`)
    3. `worker-leases.test.ts`: `64.20s` (`64,202 ms`)
    4. `migrate.test.ts`: `57.66s` (`57,659 ms`)
    5. `support-retention.test.ts`: `45.47s` (`45,473 ms`)
  - File `*-migration.test.ts` chậm nhất sau khi sửa là `support-ticket-severity-decisions-migration.test.ts` (`37.32s`, giảm từ `75.15s`); `task-contract-approval-issue-migration.test.ts` giảm từ `145.71s` xuống `13.43s`.

---

## 7. CI flake ở test script OPS-03 (`PR #455`)

- **File test:** `scripts/post-release-report.test.mjs`, `scripts/release-dossier.test.mjs`.
- **Triệu chứng:** Lỗi `ENOENT mkdtemp …/.tmp-test-ops03/...` trên lần chạy CI của PR #448.
- **Nguyên nhân gốc:** Cả hai file dùng chung và tự xoá cùng một thư mục gốc `.tmp-test-ops03` trong `afterEach` (`fs.rmdirSync`), trong khi `node --test` chạy các file song song nên một file xoá thư mục gốc đúng lúc file kia gọi `fs.mkdtempSync`.
- **Cách sửa:** PR #455 tách riêng thư mục gốc cho từng file (`.tmp-test-ops03-report` cho `scripts/post-release-report.test.mjs` và `.tmp-test-ops03-dossier` cho `scripts/release-dossier.test.mjs`).
- **Trạng thái:** Đã sửa (`PR #455`).

