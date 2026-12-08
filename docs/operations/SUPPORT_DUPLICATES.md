# Chính sách & Đặc tả Đề xuất: Phát hiện Ticket Trùng và Gom Nhóm (P8-07A)

| Thuộc tính | Giá trị |
|---|---|
| Policy / Spec ID | `ai-dev-team-support-duplicate-detection` |
| Trạng thái | `PROPOSED — REQUIRES_OWNER_APPROVAL` |
| Phạm vi áp dụng | Hàm thuần trong [`packages/contracts/src/support-duplicates.ts`](../../packages/contracts/src/support-duplicates.ts) (`findDuplicateCandidates`, `groupDuplicateClusters`) |
| Ngưỡng mặc định đề xuất | `DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE = 0.6` (**`REQUIRES_OWNER_APPROVAL`**) |
| Ràng buộc PACE policy mục 6 | **Chỉ mang tính gợi ý.** Không tự động gộp, không tự động đóng ticket, không tự sửa trạng thái. Mọi kết quả đầu ra và từng gợi ý/cụm đều khoá cứng `requiresHuman: true` — con người (CSKH/Owner) là người quyết định cuối cùng. |

> Tài liệu này mô tả giai đoạn thuần hàm từ vựng (`P8-07A`, **không** dùng AI/LLM, **không** gọi mạng, **không** truy cập DB/API/UI). Việc tích hợp vào API và trang quản trị ticket thuộc phạm vi task **P8-07B** sau khi Owner phê duyệt.

---

## 1. Kiến trúc và Đầu vào / Đầu ra

Toàn bộ đầu vào và đầu ra được kiểm tra chặt bằng Zod `.strict()`, giới hạn độ dài tương đồng `support-ticket.ts` (`title` ≤ 200 ký tự, `description` ≤ 8000 ký tự, `product` ≤ 128 ký tự, `release_version` ≤ 128 ký tự) và từ chối ký tự null `\u0000` qua `rejectNullBytes` trong `common.ts`.

### 1.1 `findDuplicateCandidates(input)`
- **Đầu vào:** 1 ticket mục tiêu + danh sách tối đa **500** ticket ứng viên (`id`, `product`, `title`, `description`, `kind`, `triage_category` tuỳ chọn, `release_version` tuỳ chọn, `status`, `created_at`), cùng `min_score` (mặc định `0.6`) và `limit` (1..10, mặc định `10`).
- **Đầu ra:**
  - `candidates`: tối đa **10** ứng viên có `score >= min_score`, sắp xếp theo `score` giảm dần, đồng điểm thì `created_at` tăng dần (cũ nhất trước) rồi `id` tăng dần. Mỗi ứng viên gồm `id`, `score` (`0..1`), `reasons`, `matchedErrorCodes`, `status`, `created_at`, `requiresHuman: true`.
  - `reasons`: chứa `"security_never_grouped"` nếu ticket mục tiêu thuộc nhóm bảo mật (`[]` trong trường hợp bình thường).
  - `stats`: thống kê minh bạch gồm `total_received`, `evaluated`, `matched`, `skipped_other_product`, `skipped_security`, `skipped_self`, `below_threshold`.
  - `requiresHuman: true`.

### 1.2 `groupDuplicateClusters(tickets, options?)`
- **Đầu vào:** danh sách tối đa **500** ticket (vượt quá 500 hoặc trùng `id` trả lỗi Zod rõ ràng) và `min_score` (mặc định `0.6`).
- **Thuật toán gom cụm:**
  1. Tách riêng ticket bảo mật vào `excludedSecurityIds` (không bao giờ gom cụm).
  2. Sắp xếp các ticket còn lại theo thứ tự deterministic: `created_at` tăng dần, sau đó `id` tăng dần.
  3. Duyệt các cặp `(i, j)` **cùng `product`** (`a.product === b.product`), nối bằng **Union-Find** nếu `score >= min_score`. Khi hợp nhất hai nhánh, luôn giữ chỉ số nhỏ hơn làm gốc — nhờ đã sắp xếp trước, gốc của mỗi cụm luôn là ticket cũ nhất.
- **Đầu ra:**
  - `clusters`: các cụm có ≥ 2 ticket, mỗi cụm gồm `canonicalId` (ticket cũ nhất theo `(created_at, id)`), `product`, `ticketIds` (đã sắp theo `(created_at, id)`), `minScore`, `maxScore`, `reasons`, `requiresHuman: true`.
  - `singletonIds`: các ticket không ghép cặp được với ticket nào đạt ngưỡng.
  - `excludedSecurityIds`: các ticket bị loại do thuộc loại `security`.
  - `stats`: `total_tickets`, `clustered_tickets`, `cluster_count`, `singleton_count`, `skipped_security`, `cross_product_pairs_skipped`.

---

## 2. Thuật toán Chuẩn hoá, Trích Mã lỗi và Tính điểm

### 2.1 Chuẩn hoá & Token hoá
1. **Trích mã lỗi chính xác** trước khi bỏ ký tự đặc biệt (`extractErrorCodes`):
   - `E\d+` (ví dụ `E1042`, chuẩn hoá chữ hoa)
   - `HTTP 5xx` / `HTTP 500..599` (chuẩn hoá dạng `HTTP 502`, `HTTP 5XX`)
   - `ERR_[A-Z0-9_]+` (ví dụ `ERR_DB_TIMEOUT`, chuẩn hoá chữ hoa)
2. **Chuẩn hoá văn bản** (`normalizeDuplicateText`): chuyển chữ thường (`lowercase`), phân tách Unicode NFD và loại bỏ dấu tiếng Việt (kể cả `đ/Đ → d`), thay ký tự đặc biệt bằng khoảng trắng, gộp khoảng trắng liên tiếp.
3. **Loại bỏ stopword VI/EN ngắn** (`tokenizeDuplicateText`): bỏ các từ nối/hư từ phổ biến (`của`, `và`, `khi`, `trong`, `the`, `and`, `for`...), nhưng **giữ lại** các từ phủ định hoặc mang nghĩa lỗi quan trọng (`khong`, `chua`, `loi`, `not`, `cannot`, `error`, `fail`).

### 2.2 Độ tương đồng kết hợp Unigram + Shingle 2-gram từ
Với mỗi vùng văn bản (`title`, `description`, `title + description`), hàm tính:

$$\text{sim}(A, B) = 0.6 \times J_{\text{unigram}}(A, B) + 0.4 \times J_{\text{2-gram}}(A, B)$$

(nếu một trong hai bên có ít hơn 2 token sau khi lọc stopword thì dùng $J_{\text{unigram}}$).

**Lý do chọn kết hợp 2-gram với unigram thay vì chỉ dùng 2-gram thuần:**
- **Shingle 2-gram từ** bảo toàn thứ tự cụm từ tự nhiên (ví dụ `"hoa don"` khác `"don hang"`), giảm ghép nhầm các ticket chỉ trùng vài từ đơn rời rạc.
- **Unigram** khắc phục hai tình huống thực tế phổ biến: (1) người dùng **đảo trật tự từ** (*"Lỗi xuất PDF"* vs *"Xuất PDF lỗi"*), nơi Jaccard 2-gram thuần có thể tụt xuống `0.33` dù cùng ý; và (2) tiêu đề ngắn chỉ còn 1 token sau khi loại stopword (tập 2-gram rỗng).

### 2.3 Công thức tính điểm `score` (`0..1`)
Nếu không có bất kỳ trùng lặp token hay mã lỗi nào, `score = 0`. Ngược lại:
- `textComponent = 0.40 * titleSim + 0.40 * descSim + 0.20 * combinedSim`
- `kindBonus = 0.08` nếu cùng `kind`; `releaseBonus = 0.07` nếu cùng `release_version` khác null.
- `baseScore = 0.85 * textComponent + kindBonus + releaseBonus`
- Nếu có trùng mã lỗi (`errorCodeSim = Jaccard(errorCodesA, errorCodesB) > 0`):
  `errorScore = 0.65 * errorCodeSim + 0.20 * textComponent + kindBonus + releaseBonus`
- `score = min(1, max(baseScore, errorScore))`, làm tròn 4 chữ số thập phân.

Công thức đảm bảo **đối xứng** (`score(A, B) === score(B, A)`), nên Union-Find không phụ thuộc thứ tự duyệt.

### 2.4 Mã lý do cố định (`reasons`)
- `same_error_code`: trùng ít nhất 1 mã lỗi trích xuất được.
- `title_overlap`: `titleSim > 0`.
- `description_overlap`: `descSim > 0`.
- `same_kind`: trùng `kind` (chỉ gắn khi có overlap nội dung/mã lỗi).
- `same_release`: trùng `release_version` khác `null` (chỉ gắn khi có overlap nội dung/mã lỗi).
- `security_never_grouped`: trả ở cấp kết quả của `findDuplicateCandidates` khi ticket mục tiêu là `security`.

---

## 3. Cô lập dữ liệu, An toàn và Ngưỡng đề xuất

1. **Cô lập theo `product`:** Mọi ứng viên hoặc cặp ticket khác `product` bị bỏ qua tuyệt đối (`skipped_other_product` / `cross_product_pairs_skipped`). Không bao giờ gợi ý gộp giữa hai sản phẩm khác nhau.
2. **Chặn tuyệt đối `security`:** Ticket có `kind = "security"` hoặc `triage_category = "security"` không bao giờ được gợi ý gộp (`candidates: []`, `reasons: ["security_never_grouped"]` với `findDuplicateCandidates`; đưa vào `excludedSecurityIds` với `groupDuplicateClusters`), nhằm tránh gộp nhầm hoặc làm mờ sự cố bảo mật cần xử lý độc lập.
3. **Ngưỡng đề xuất (`REQUIRES_OWNER_APPROVAL`):**
   - `DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE = 0.6`
   - Ngưỡng `0.6` giúp: (a) giữ lại các cặp trùng tiếng Việt có/không dấu, đảo từ hoặc trùng mã lỗi `1/1` dù diễn đạt khác; (b) loại bỏ các ticket chỉ trùng `kind` + `release_version` hoặc vài từ phổ biến.
4. **Đo hiệu năng thực tế (máy dev Windows, Node.js, sau build `@aidevteam/contracts`):**
   - 500 ứng viên trong `findDuplicateCandidates`: **50.46 ms** (< 200 ms).
   - 500 ticket trong `groupDuplicateClusters`: **105.33 ms** trên máy agent; QA trên máy Windows đo được **209–260 ms** (O(n²), ~125k cặp). Unit test chỉ chặn thô < 2000 ms cho cả hai hàm (chống độ phức tạp bất thường, tránh lỗi chập chờn khi máy tải nặng, FIX-0912); số đo 200 ms của AC-1 cho `findDuplicateCandidates` ghi ở trên.

---

## 4. Giới hạn đã biết

1. **Chỉ phân tích từ vựng (lexical), không hiểu ngữ nghĩa:** Hai mô tả dùng từ hoàn toàn khác nhau cho cùng một hiện tượng (ví dụ *"màn hình đứng yên"* và *"treo giao diện"*) sẽ có điểm thấp nếu không dùng chung mã lỗi hoặc từ khoá trùng lặp.
2. **Không hiểu phủ định hay ngữ cảnh câu:** Thuật toán không phân biệt *"không lỗi khi xuất"* với *"lỗi khi xuất"*.
3. **Nhạy với lỗi chính tả hoặc viết tắt tự phát:** Các từ viết sai chính tả hoặc viết tắt không có trong văn bản đối chiếu sẽ không khớp token.
4. **Union-Find có tính bắc cầu:** Nếu `A ~ B` và `B ~ C` đạt ngưỡng nhưng `A ~ C` thấp hơn ngưỡng, cụm vẫn gộp `{A, B, C}`. `minScore` và `maxScore` của cụm giúp người duyệt nhận biết mức độ chặt của cụm trước khi quyết định.

---

## 5. Câu hỏi cho Owner (`REQUIRES_OWNER_APPROVAL`)

1. **Ngưỡng mặc định `DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE = 0.6`:**
   - *Bối cảnh:* Giá trị `0.6` ưu tiên bắt được các cặp đảo từ và cặp trùng mã lỗi khác câu chữ (`score >= 0.65`), có thể phát sinh một số gợi ý cần người duyệt loại bỏ.
   - *Phương án:* A) Giữ `0.6` cho giai đoạn thử nghiệm ở P8-07B; B) Tăng lên `0.7` để giảm gợi ý dư nhưng chấp nhận bỏ sót cặp khác câu chữ chỉ trùng một phần.
   - *Đề xuất:* **A (`0.6`)** vì mọi gợi ý đều chỉ để hiển thị tham khảo (`requiresHuman: true`), không tự động hành động.
2. **Có hiển thị gợi ý ticket trùng cho role `viewer` không?**
   - *Bối cảnh:* Theo `SUPPORT_GATEWAY.md §4.1`, endpoint danh sách/chi tiết ticket quản trị (`GET /support/products/:id/tickets*`) hiện yêu cầu `support_product:write` (`org_admin` only, đang chờ Owner duyệt mở rộng cho `maintainer` hay không).
   - *Phương án:* A) Chỉ hiển thị gợi ý duplicate cho vai trò được phép xem ticket quản trị (`org_admin`, và `maintainer` nếu được duyệt), **không** hiển thị cho `viewer`; B) Mở chế độ chỉ đọc gợi ý duplicate cho `viewer`.
   - *Đề xuất:* **A (không hiển thị cho `viewer`)** để thống nhất kiểm soát truy cập nội dung ticket (có thể chứa chi tiết sự cố nhạy cảm).
3. **Tích hợp vào trang ticket admin ở task sau (P8-07B):**
   - *Bối cảnh:* `P8-07B` sẽ nối hàm thuần vào API/UI quản trị ticket (chỉ đọc gợi ý hoặc cho phép nhân sự đánh dấu liên kết/trùng thủ công kèm audit).
   - *Phương án:* A) Hiển thị danh sách ứng viên trùng tối đa 10 mục + cụm gợi ý ở panel chi tiết ticket, thao tác đánh dấu trùng là hành động xác nhận thủ công ghi audit (`requiresHuman: true`); B) Chưa thêm thao tác đánh dấu trong DB, chỉ hiển thị panel gợi ý tham khảo.
   - *Đề xuất:* **A** (panel gợi ý + thao tác liên kết thủ công có ghi audit, tuyệt đối không tự đóng hoặc tự gộp).

---

## Owner cần kiểm tra

- [ ] Phê duyệt hoặc điều chỉnh ngưỡng đề xuất `DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE = 0.6`.
- [ ] Quyết định quyền xem gợi ý trùng cho `viewer` / `maintainer` / `org_admin`.
- [ ] Xác nhận định hướng tích hợp giao diện admin cho **P8-07B** và quy tắc chặn tuyệt đối ticket `security` (`security_never_grouped`).
