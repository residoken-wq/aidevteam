# G-04: phương án thay cho "nâng GitHub Pro + branch protection"

> Trạng thái: **ĐỀ XUẤT**, chờ Owner chọn. Soạn ngày 04/12/2026.
> Bối cảnh: G-04 (CLAUDE.md O-02, `RELEASE_MANIFEST.md` §G-04) yêu cầu bật branch protection cho `main` trước 04/12. Hiện tại GitHub API trả `Branch not protected` cho `main`, và repo chưa có ruleset nào (kiểm tra ngày 04/12/2026).

## 1. Dữ kiện

| Dữ kiện | Nguồn | Trạng thái |
|---|---|---|
| Repo `residoken-wq/aidevteam` đang **PUBLIC** | `gh repo view` ngày 04/12/2026 | Đã kiểm tra |
| Chạy GitHub Actions trên runner chuẩn của GitHub ở repo public là **miễn phí**, không trừ quota | [About billing for GitHub Actions](https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions): "The use of standard GitHub-hosted runners is free: … In public repositories" | Theo tài liệu |
| Environment, kể cả required reviewers, dùng được ở gói Free với repo public | [Managing environments](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-deployments/managing-environments-for-deployment): "Users with GitHub Free plans can only configure environments for public repositories." Có tuỳ chọn "Prevent self-review" | Theo tài liệu, **chưa thử** |
| Protected branch hoặc ruleset cho repo public của **tài khoản cá nhân** gói Free | Trang [About rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) và [About protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) không ghi rõ trường hợp này | `UNVERIFIED`: cần Owner thử trong UI |

O-01 kết luận "protected environment cần Enterprise" vì lúc đó giả định repo private. Nay repo đã public nên kết luận đó cần xem lại. Cơ chế approval hiện tại (comment `/approve-*` do backend xác minh) vẫn giữ nguyên.

## 2. Các phương án

### Phương án 1 (đề xuất): thử bật bảo vệ `main` miễn phí trên repo public
Owner tự làm trong Settings. Claude **không** đổi cấu hình GitHub (D-2026-11-27-03 không cho phép).

1. **Settings → Rules → Rulesets → New branch ruleset**, hoặc **Settings → Branches → Add branch protection rule**, áp dụng cho `main`:
   - Require a pull request before merging. **Required approvals = 0.** Owner là người duy nhất và cũng là tác giả PR trên GitHub, nên không tự approve được PR của mình. Việc review của người vẫn là Owner đọc PR rồi bấm merge, như hiện nay.
   - Require status checks to pass: `ci`, `e2e`, `build (api)`, `build (web)`.
   - Block force pushes; Restrict deletions.
   - Không thêm bypass. Bật "Do not allow bypassing the above settings" hoặc tương đương, để áp dụng cả admin.
2. Nếu GitHub cho lưu và rule có hiệu lực, chạy thử `git push origin HEAD:main` từ một branch thử. Lệnh phải bị từ chối. Ghi kết quả vào `DECISION_LOG.md` → G-04 `ENFORCED (public repo, free)`. **Không cần mua Pro.**
3. Nếu GitHub báo cần nâng gói, chuyển sang phương án 2.

**Ảnh hưởng tới quy trình hiện tại:**
- Claude vẫn merge bằng `gh pr merge` khi Owner đồng ý từng PR.
- Rule chặn merge khi CI đỏ, và chặn push thẳng lên `main` bằng token của Owner (rủi ro R-11 / R-32).

### Phương án 2: kiểm soát phát hiện, không cần gói trả phí
Dùng khi phương án 1 không làm được.

- **Kiểm tra tự động** chạy trong CI khi có push lên `main`: mỗi commit mới trên `main` phải là merge commit của một PR đã merge và có CI xanh. Nếu không đạt thì job đỏ và ghi rõ SHA.
  Đây là phát hiện sau khi sự việc đã xảy ra, không ngăn được push. Mức độ rủi ro được ghi lại.
- Giữ quy tắc cứng 5 (không push `main`) như hiện nay, cùng audit merge qua `gh`.
- Hook `pre-push` cục bộ trên máy điều phối chặn push lên `main`. Hook có thể bị bỏ qua, chỉ là lớp phụ.

### Phương án 3: nâng GitHub Pro như cam kết cũ
- Chi phí: theo bảng giá GitHub tại thời điểm mua.
- Không cần thiết nếu phương án 1 làm được, vì repo đã public.

## 3. Owner cần quyết định
- [ ] Thử phương án 1 và báo kết quả: lưu được hay không, push thử lên `main` có bị từ chối không.
- [ ] Nếu không được: chọn phương án 2 hoặc 3.
- [ ] Có muốn dùng **GitHub environment `production` có required reviewer** (miễn phí với repo public) cho deploy sau này không. Hiện deploy vẫn làm thủ công trên VPS nên chưa cần.
