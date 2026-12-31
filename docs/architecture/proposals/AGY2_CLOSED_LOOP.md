# Vòng tự động khép kín cho agy2 (GitHub + Antigravity)

> **Trạng thái: `ACCEPTED` có thay đổi (D-2026-12-31-02)** · 31/12/2026 · Mã: AGY2-LOOP
>
> **Owner chọn khác đề xuất:** dùng tài khoản cộng tác viên có sẵn (không qua fork), chạy bằng tài khoản Windows quản trị, không giới hạn số task mỗi ngày, mỗi task tối đa 120 phút. Các mục §3 đến §7 dưới đây giữ nguyên bản đề xuất; chỗ nào khác thì theo dòng này. Bù lại, `main` có thêm ruleset `main-owner-only` (D-2026-12-31-03).
>
> Phạm vi: máy phát triển chạy agy2. **Không** áp dụng cho server hay cho worker trong sản phẩm (D-2026-11-30-14 giữ nguyên).
> Chưa có phần nào được cài đặt hay chạy thử.

## 1. Kết luận

- Antigravity **không có trigger từ GitHub** trong các trang tài liệu đã đọc; chỉ có lịch cron và chạy tay. Vì vậy agy2 phải tự hỏi GitHub theo chu kỳ.
- Đề xuất: một script nhỏ (**poller**) chạy bằng Windows Task Scheduler mỗi 5 phút. Poller lấy task từ GitHub Issues, gọi `agy -p`, tự push và mở PR, rồi đọc CI để giao lại cho agy sửa.
- Agent chỉ viết code và commit. Mọi thao tác GitHub do poller làm, nên quy tắc "agent không push, không mở PR" vẫn giữ.
- Vòng lặp tự chạy tới lúc PR xanh và có báo cáo. **Merge vẫn là việc của người** (CLAUDE.md §2 quy tắc 5, 6).

## 2. So sánh cách làm

| Cách | Tự nhận task | Khi đóng IDE hoặc tắt máy | Đánh giá |
|---|---|---|---|
| **A. Task Scheduler + poller + `agy -p`** | Có, hỏi GitHub mỗi 5 phút | Đóng IDE vẫn chạy; tắt máy thì dừng, bật lại chạy tiếp | **Đề xuất.** Dùng lại `dispatch-m2.sh`, guard và giao thức hiện có |
| B. Automation cục bộ trong Antigravity App ([tài liệu](https://antigravity.google/docs/commands/automation)) | Theo cron, agent tự đọc GitHub | Phải mở App | Agent phải tự cầm quyền GitHub. Việc cần hỏi quyền bị từ chối khi không có người. Hợp với việc chỉ đọc, ví dụ tóm tắt hằng ngày |
| C. Cloud automation, Remote Agents ([tài liệu](https://antigravity.google/docs/remote-agents)) | Theo cron | Chạy cả khi tắt máy | Cần gói Pro trở lên và cấp OAuth GitHub cho Google. Mặc định tự duyệt mọi lệnh. Chưa kiểm được guard của repo có chạy ở đó không |
| D. GitHub Actions self-hosted runner trên máy 2 | Theo sự kiện GitHub | Tắt máy thì chờ | **Loại.** Repo public; GitHub khuyên "[self-hosted runners should almost never be used for public repositories](https://docs.github.com/en/actions/reference/security/secure-use)" |

## 3. Vòng lặp

1. **Giao việc.** Claude hoặc Owner tạo issue bằng tài khoản Owner, gắn nhãn `agy2`. Nội dung là brief theo mẫu `.agent/tasks` (branch, phạm vi, AC, file được sửa).
2. **Nhận việc.** Poller lấy issue cũ nhất đang mở, có nhãn `agy2`, **do đúng user ID của Owner tạo**, và chưa có PR. Poller comment "đã nhận". Mỗi lúc chỉ một task.
3. **Code.** Poller tạo worktree từ `main` mới nhất, ghi brief ra file, gọi `agy -p` có giới hạn thời gian. Agent commit và ghi file status.
4. **Kiểm tra trước khi push.** Poller đối chiếu commit với status, kiểm guard không bị sửa, danh sách file nằm trong phạm vi brief, quét gitleaks. Sai một điểm thì dừng và báo.
5. **Mở PR.** Poller push branch `ai/<TASK>` lên fork rồi mở PR về repo chính.
6. **Tự sửa.** CI đỏ thì poller đưa phần log lỗi (đã cắt ngắn, đánh dấu là dữ liệu không tin cậy) cho agy sửa, **tối đa 2 lần**.
7. **Báo cáo.** Poller comment trên issue: kết quả từng AC, CI, thời gian chạy, số lần sửa, link PR. Bị kẹt thì ghi câu hỏi cho Owner.
8. **Review và merge.** Claude QA; Owner duyệt, hoặc merge theo SELF_MERGE_POLICY. PR merge thì issue đóng, poller nhận task tiếp theo.

Trạng thái được suy ra từ issue, PR và comment nên poller khởi động lại không mất việc. Poller lưu file khoá để hai lần chạy không chồng nhau.

## 4. Quyền GitHub

Ruleset `main` hiện bắt buộc PR và hai check `ci`, `e2e`, nhưng **số lượt duyệt bắt buộc là 0** (đọc qua API ngày 31/12/2026). Collaborator trên repo cá nhân được push và [merge PR](https://docs.github.com/en/account-and-profile/reference/permission-levels-for-a-personal-account-repository). Do đó token có quyền ghi vào repo chính về nguyên tắc có thể tự merge khi CI xanh.

**Đề xuất: làm qua fork.** Tài khoản GitHub của agy2 không là collaborator, chỉ có quyền ghi trên fork của nó. Tài khoản này mở PR và comment được trên repo public, nhưng không push, gắn nhãn hay merge được ở repo chính.

- Tài liệu GitHub nêu fine-grained token [chưa dùng được](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) để đóng góp vào repo public mà người dùng không phải thành viên. Nhiều khả năng phải dùng classic token với scope `public_repo`, có hạn dùng. Token này ghi được mọi repo public của tài khoản, nên tài khoản cần **dành riêng** cho việc này.
- Không dùng token của Owner (CLAUDE.md §2 quy tắc 4). Người giữ tài khoản tự tạo và nhập token trên máy 2; không gửi qua chat hay lưu trong repo.
- PR từ fork có thể cần Owner bấm cho chạy CI ở những lần đầu. Hành vi của `ci`, `e2e` và `build-image` với PR từ fork: `UNVERIFIED`, phải thử ở bước 1.

## 5. Rủi ro và cách chặn

| Rủi ro | Cách chặn |
|---|---|
| Repo public, người lạ tạo issue hoặc comment để điều khiển agent | Chỉ nhận issue do user ID của Owner tạo. Không đưa comment của người khác vào prompt. Lưu hash brief lúc nhận, đổi giữa chừng thì dừng |
| Agent đọc được token của poller | Hiện agy2 chạy bằng tài khoản Windows có quyền quản trị (R-26), nên **không cách ly được token**. Trước khi chạy không người trực: agy chạy bằng user Windows thường, poller và token ở user khác |
| Guard không chặn được khi lỗi | Guard từ chối khi lỗi parse. Nhưng [tài liệu hooks](https://antigravity.google/docs/hooks) nói hook thoát lỗi hoặc quá giờ thì lệnh **vẫn được chạy**, trong khi cấu hình đang là `always-proceed`. Cần test tình huống này; guard không thay được cách ly bằng user Windows |
| Lặp vô hạn, tốn quota | Một task mỗi lúc, tối đa 2 lần sửa, trần số task mỗi ngày, có file `STOP` để dừng ngay. Hết quota thì chờ, không chuyển sang tài khoản khác |
| Điều khoản Google | Mỗi máy dùng tài khoản của chính người giữ. Google nói không được dùng tự động hoá để gộp quota nhiều người (R-30). Mô hình này **không** tự giải quyết điểm đó; vẫn chờ PACE rà |
| Đăng nhập agy hết hạn | `agy -p` dùng [đăng nhập đã lưu](https://antigravity.google/docs/cli/headless). Gặp lỗi xác thực thì dừng và báo, không thử lại liên tục |

**Không giao cho agy2 qua vòng này:** các đường dẫn loại trừ trong SELF_MERGE_POLICY (auth, RBAC, approval, migration, deploy, workflow, policy).

## 6. Lộ trình

| Bước | Nội dung | Điều kiện đạt |
|---|---|---|
| 0 | Owner chọn các mục ở §7; người giữ máy 2 tạo tài khoản, fork và token | Tài khoản không có quyền ghi vào repo chính |
| 1 | Viết poller và test bằng mock; chạy `--dry-run` | Từ chối issue của người lạ, brief bị đổi, file ngoài phạm vi. PR thử từ fork chạy đủ CI |
| 2 | Chạy có người trực với 3 task tài liệu hoặc test | Đủ vòng issue → PR → CI → báo cáo, không phải can thiệp tay |
| 3 | Tách user Windows, thử dừng khẩn cấp và khởi động lại máy | Agent không đọc được token |
| 4 | Chạy không người trực, mở dần sang code rủi ro thấp | Owner duyệt riêng |

agy1 tiếp tục nhận việc qua `dispatch.sh` do Claude điều phối. Hai luồng dùng nhãn và branch riêng nên không tranh task.

## 7. Owner cần quyết định

1. Đồng ý cách A không?
2. Dùng tài khoản GitHub riêng qua fork (đề xuất), hay tài khoản collaborator sẵn có?
3. Có tách user Windows trên máy 2 trước khi chạy không người trực không (đề xuất: có)?
4. Trần mỗi ngày (đề xuất: 4 task, mỗi task tối đa 150 phút).

## 8. Chưa xác minh

- Automation cục bộ và sidecar trên Windows; sandbox của agy trên Windows.
- Khả năng của plugin GitHub trong Antigravity: chưa đọc tài liệu plugin.
- PR từ fork với CI hiện tại, và điều khoản GitHub về tài khoản máy.
