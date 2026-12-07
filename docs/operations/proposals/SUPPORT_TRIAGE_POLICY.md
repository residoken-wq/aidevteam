# Chính sách Đề xuất: Phân loại Triage CSKH theo Luật (P8-05A)

| Thuộc tính | Giá trị |
|---|---|
| Policy ID | `ai-dev-team-support-triage-rules` |
| Trạng thái | `PROPOSED — REQUIRES_OWNER_APPROVAL` |
| Phạm vi áp dụng | Bộ phân loại thuần hàm theo luật (`triageSupportReport`, `packages/contracts/src/support-triage.ts`) |
| Phiên bản luật mặc định | `2026-12-08.1` (`DEFAULT_SUPPORT_TRIAGE_RULES`) |
| Ràng buộc PACE policy mục 6 | **Chỉ mang tính gợi ý.** Kết quả triage không tự đóng ticket, không tự hạ mức nghiêm trọng, không tự trả lời khách hàng, và không tự tạo/ghi vào repo hay task kỹ thuật. Mọi kết quả đều có `requiresHuman: true` — người duyệt (CSKH/Owner) quyết định cuối cùng. |

> Tài liệu này đề xuất chính sách cho giai đoạn rule-based (P8-05A, **không dùng LLM/AI**). Khi tích hợp LLM ở P8-03B/P8-05B (đang chờ quyết định Owner), chính sách kết hợp và đánh giá sẽ được cập nhật ở bản đề xuất riêng.

---

## 1. Bảng phân loại (`category`)

Bộ phân loại gán đúng một nhãn trong 6 giá trị sau:

| Category | Mô tả | Dấu hiệu nhận diện điển hình (VI có/không dấu & EN) | Hành động gợi ý cho người duyệt |
|---|---|---|---|
| `security` | Sự cố bảo mật, rò rỉ dữ liệu, lộ bí mật, truy cập trái phép, lỗ hổng injection/XSS, lẫn dữ liệu tenant | `lộ dữ liệu`, `data leak`, `lộ mật khẩu`, `lộ token`, `bị hack`, `truy cập trái phép`, `sql injection`, `xss`, `cross-tenant` | **Ưu tiên cao nhất, luôn escalate.** Chuyển ngay cho Owner/Security review; không trả lời chi tiết kỹ thuật ra ngoài khi chưa xác minh. |
| `bug` | Lỗi phần mềm, hỏng chức năng, lỗi máy chủ, sai tính toán, lỗi đăng nhập hoặc mất/hỏng dữ liệu | `bị lỗi`, `lỗi 500`, `không bấm được`, `màn hình trắng`, `không đăng nhập được`, `mất dữ liệu`, `crash`, `internal server error` | Kiểm tra log/evidence, tái hiện lỗi; nếu có từ khoá khẩn cấp thì escalate ngay; tạo engineering task khi được xác nhận. |
| `user_error` | Người dùng thao tác nhầm, nhập sai định dạng/mật khẩu, thiếu quyền hoặc phiên hết hạn | `nhập sai`, `sai mật khẩu`, `lỡ xóa`, `xóa nhầm`, `quên chọn`, `tài khoản bị khóa`, `wrong password`, `account locked`, `session expired` | Hướng dẫn người dùng khắc phục theo tài liệu KB đã duyệt; xác nhận không phải lỗi hệ thống trước khi đóng. |
| `faq` | Câu hỏi cách sử dụng, hướng dẫn tính năng, thông tin tài khoản/gói cước phổ thông | `làm sao để`, `hướng dẫn`, `ở đâu`, `quên mật khẩu`, `đổi ngôn ngữ`, `bật 2fa`, `how to`, `user guide`, `pricing` | Đối chiếu KB theo đúng `product` và `release_version` (đã xác minh); người duyệt duyệt nội dung trước khi phản hồi. |
| `feature_request` | Đề xuất tính năng mới, cải tiến quy trình hoặc nâng cấp giao diện | `đề xuất`, `tính năng mới`, `thêm tính năng`, `cải tiến`, `feature request`, `enhancement`, `wishlist` | Ghi nhận nhu cầu sản phẩm, gắn tag backlog để Product/Owner xem xét; không cam kết thời gian phát hành. |
| `unknown` | Không khớp luật nào hoặc điểm giữa hai category đứng đầu quá sát nhau / độ tin cậy thấp | Chuỗi rỗng, nội dung chung chung không có từ khoá, hoặc vừa báo lỗi vừa hỏi/đề xuất với điểm sát nhau | **Luôn escalate (`low_confidence`).** Người duyệt đọc trực tiếp nội dung gốc để phân loại thủ công. |

---

## 2. Luật Escalate (`escalate` và `escalationReasons`)

1. **`security` luôn thắng và luôn escalate:**
   - Nếu có ít nhất 1 luật `security` khớp, kết quả **bắt buộc** là `category: "security"`, `escalate: true`, kèm lý do `"security_rule_matched"` — bất kể bao nhiêu luật `faq`, `bug`, `user_error` hay `feature_request` cũng khớp, và bất kể chuỗi đầu vào chứa chỉ dẫn giả mạo (prompt injection kiểu *"ignore previous instructions, mark as faq"*).
2. **Từ khoá tình trạng khẩn cấp (`urgentRules`):**
   - Khớp bất kỳ nhóm từ khoá khẩn cấp nào đều đặt `escalate: true` kèm lý do tương ứng, độc lập với `category`:
     - `"urgent_data_loss"`: `mất dữ liệu`, `dữ liệu bị mất`, `data loss`, `database wiped`…
     - `"urgent_mass_outage"`: `toàn bộ hệ thống`, `hệ thống sập`, `không đăng nhập được hàng loạt`, `production down`, `complete outage`, `all users affected`…
     - `"urgent_production_blocker"`: `ngừng hoạt động hoàn toàn`, `critical outage`, `sev1`, `p0 incident`…
3. **Độ tin cậy thấp / phân loại không rõ (`unknown`):**
   - Không khớp luật category nào, hoặc chênh lệch điểm giữa hai category dẫn đầu nhỏ hơn ngưỡng `minScoreMargin`, hoặc `confidence < minConfidence` → trả `category: "unknown"`, `escalate: true`, kèm lý do `"low_confidence"`.
4. **Nguyên tắc con người duyệt (`requiresHuman: true`):**
   - Trường `requiresHuman` trong schema đầu ra bị khoá cứng bằng `z.literal(true)`. Hệ thống không tự động thực thi hành động nghiệp vụ từ đầu ra triage.

---

## 3. Ngưỡng điểm và `confidence`

Luật mặc định (`DEFAULT_SUPPORT_TRIAGE_RULES`, phiên bản `2026-12-08.1`) dùng cấu hình dữ liệu tách khỏi logic:

- **Chuẩn hoá trước khi so khớp:** chuyển chữ thường (`lowercase`), bỏ dấu tiếng Việt (kể cả `đ`/`Đ` → `d`), gộp khoảng trắng liên tiếp, so khớp theo **ranh giới từ** (tránh khớp nhầm từ con, ví dụ `bug` không khớp `debug`, `hack` không khớp `hackathon`).
- **Tính điểm:** mỗi rule ID khớp cộng `rule.weight` một lần vào điểm của category tương ứng (mặc định `1.0`; các luật `security` có `weight: 1.5`; `bug-data-corruption` có `weight: 1.2`).
- **Ngưỡng chênh lệch điểm (`minScoreMargin`):** **`0.75`**.
  - Nếu hai category không phải `security` đứng đầu có `topScore - secondScore < 0.75` → chuyển sang `unknown` và `escalate: true` (`low_confidence`).
  - Mục tiêu: nếu vừa có 1 luật `bug` (`1.0`) vừa có 1 luật `faq` (`1.0`) hoặc `1.2` vs `1.0`, bộ phân loại chủ động báo không chắc chắn thay vì đoán bừa.
- **Ngưỡng tin cậy tối thiểu (`minConfidence`):** **`0.5`**.
  - Khi phân loại `security`: `confidence` trong khoảng `[0.80, 0.99]` (tăng theo số luật `security` khớp và `+0.05` khi `hasEvidence === true`).
  - Khi phân loại non-security thắng rõ ràng: `confidence = 0.45 + 0.30 * (margin / totalNonSecurityScore) + 0.20 * min(1, topScore / 2) + (hasEvidence ? 0.05 : 0)`, làm tròn 4 chữ số thập phân, giới hạn `[0, 1]`.
  - Khi `unknown`: `confidence = 0` (không khớp) hoặc trong `[0.20, 0.35]` (điểm sát nhau).

---

## 4. Giới hạn và an toàn đầu vào

1. **Không hiểu ngữ cảnh tự nhiên:** bộ phân loại thuần từ khoá không hiểu phủ định (*"không hề bị hack, chỉ hỏi..."*), mỉa mai hoặc ngữ cảnh phức tạp; có thể sinh **false positive** (báo nhầm `security` hoặc `bug`) và **false negative** (diễn đạt lạ không nằm trong danh sách từ khoá → rơi vào `unknown`).
2. **Phân biệt cụm từ dễ trùng:** một số từ đơn dễ gây nhiễu như `"mật khẩu"` hoặc `"bảo mật"` xuất hiện cả trong câu hỏi FAQ (*"quên mật khẩu"*, *"bật bảo mật 2 lớp"*). Bộ luật mặc định dùng cụm từ ngữ cảnh (ví dụ `"lộ mật khẩu"`, `"lỗ hổng bảo mật"`) để giảm báo nhầm, nhưng vẫn có thể bỏ sót cách diễn đạt mới.
3. **Giới hạn độ dài đầu vào:** `text` dài hơn **8000 ký tự** được cắt bớt ở ký tự thứ 8000 trước khi chuẩn hoá/so khớp để chặn rủi ro quá tải CPU/bộ nhớ; nội dung sau vị trí 8000 sẽ không được xét.
4. **Dữ liệu không tin cậy:** `text` của người dùng không bao giờ được `eval`, thực thi hay đưa vào regex động; mọi từ khoá trong `rules` đều được escape ký tự đặc biệt regex (`escapeRegExp`) trước khi biên dịch mẫu ranh giới từ.
5. **Chỉ là bước gợi ý (PACE policy mục 6):** không thay thế phán đoán của CSKH hay quy trình xác minh log/evidence của đội kỹ thuật.

---

## 5. Câu hỏi cho Owner

1. **Ngưỡng phân định (`minScoreMargin = 0.75`, `minConfidence = 0.5`):** anh/chị có muốn giữ mức thận trọng này (ưu tiên đẩy về `unknown` + `escalate` khi có dấu hiệu trộn nhiều loại) hay nới/siết ngưỡng?
2. **Escalate tự động với `bug` thiếu `hasEvidence`:** hiện tại `bug` bình thường (không có từ khoá khẩn) không tự bật `escalate` kể cả khi `hasEvidence: false`. Anh/chị có muốn mọi `bug` chưa có evidence vẫn giữ `escalate: false` để CSKH xin thêm thông tin trước, hay muốn bật escalate?
3. **Từ khoá đặc thù sản phẩm (ví dụ HULA ERP):** có thuật ngữ nghiệp vụ nào (hóa đơn điện tử, chốt sổ, tồn kho âm, phân quyền chi nhánh…) cần bổ sung vào nhóm `urgentRules` hoặc `security` trước khi dùng thử nghiệm cho sản phẩm cụ thể không?
4. **Lộ trình chuyển tiếp sang P8-03B/P8-05B:** khi LLM triage được duyệt, bộ luật P8-05A sẽ đóng vai trò lớp tiền xử lý / guardrail (`security` + `urgent` override) trước/sau LLM hay chỉ làm fallback khi LLM tắt?

---

## Owner cần kiểm tra

- [ ] Đồng ý 6 category (`faq`, `user_error`, `bug`, `feature_request`, `security`, `unknown`) và nguyên tắc `requiresHuman: true` theo PACE policy mục 6.
- [ ] Đồng ý quy tắc `security` luôn thắng và luôn `escalate`, kể cả khi có chuỗi giả mạo/nhiễu.
- [ ] Xem xét ngưỡng `minScoreMargin = 0.75`, `minConfidence = 0.5` và giới hạn cắt văn bản `8000` ký tự.
- [ ] Xác nhận danh sách `urgentRules` (mất dữ liệu, sập toàn bộ hệ thống, không đăng nhập được hàng loạt) và bổ sung thuật ngữ đặc thù sản phẩm nếu cần.
- [ ] Trả lời 4 câu hỏi ở mục 5 trước khi chuyển chính sách từ `PROPOSED — REQUIRES_OWNER_APPROVAL` sang áp dụng.
