# Bật gợi ý trả lời ticket bằng Claude (`SUPPORT_ANSWER_ENABLED`)

> Owner quyết định ngày 01/01/2027: bật sau khi 0.17.0 đã phát hành, tối đa **10 USD/tháng**. 0.16.1 chưa có tính năng này.
> **Chưa bật được đúng như quyết định.** Code chưa có trần riêng cho gợi ý trả lời. Owner cần chọn phương án ở mục 1.

## 1. 10 USD đặt ở đâu

Mỗi lần gọi Claude, app kiểm tra các trần tháng sau. Vượt một trần là từ chối.

| Trần | Đặt ở đâu | Tính những gì |
|---|---|---|
| Org | `budget org set` (bảng `org_budgets`) | **Mọi** lời gọi Claude của org: Claude Manager, coding, tài liệu, gợi ý trả lời |
| Tài khoản provider | Cột `provider_accounts.monthly_budget_usd`. Chưa có giao diện hay lệnh để đặt | Mọi lời gọi dùng key của tài khoản đó |
| Toàn hệ thống | `CLAUDE_MANAGER_MONTHLY_BUDGET_USD` trong `app.env` | Mọi org |

| Phương án | Được gì | Mất gì |
|---|---|---|
| **A. Thêm trần riêng cho gợi ý trả lời, rồi mới bật (đề xuất)** | Đúng 10 USD cho tính năng này | Cần một PR nhỏ và một release nữa |
| B. Đặt trần org là 10 USD | Làm được ngay sau 0.17.0 | Claude Manager và coding dùng chung 10 USD. Nếu tháng này đã tiêu quá 10 USD, tất cả dừng ngay |
| C. Bật, chỉ theo dõi chi phí | Làm được ngay | Không tự dừng ở 10 USD, trái với quyết định |

Theo bảng giá trong code (`claude-haiku-5-5`), một lần gợi ý giữ chỗ nhiều nhất khoảng 0,001 USD. 10 USD tương đương hàng nghìn lần.

**Trần có dừng cứng không?** Có. App giữ chỗ chi phí ước tính **trước khi** gọi Claude; vượt trần thì trả 429 và không gọi. Hai sai số nhỏ: chi phí thật có thể cao hơn ước tính của lần gọi cuối, và lần gọi lỗi mạng được ghi 0 USD dù Anthropic có thể đã tính tiền.

## 2. Các bước bật (sau khi chọn A hoặc B)

Dùng các lệnh tắt `dc`, `admin`, `q` ở [GATE_ENABLEMENT.md](./GATE_ENABLEMENT.md) §2.1. Đổi tên file trong khối đó sang release-env của 0.17.0.

**2.1.** Xem chi phí tháng này theo mục đích, và tài khoản sẽ được dùng:

```bash
q "SELECT purpose, round(sum(coalesce(cost_usd_micros, reserved_usd_micros))/1e6, 4) AS usd FROM provider_usage WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh' GROUP BY 1"
q "SELECT slug, usage_mode, license_status, secret_ref IS NOT NULL AS co_key FROM provider_accounts WHERE provider='anthropic' AND archived_at IS NULL ORDER BY created_at"
admin budget org list conix
```

Thấy: ít nhất một tài khoản `api`, `approved`, `co_key` là `t`. Ghi lại trần org hiện tại để hoàn tác.

**2.2.** Chỉ với phương án B:

```bash
admin budget org set conix anthropic 10 228839459
```

Thấy: `org=conix provider=anthropic monthly_budget_usd_micros=10000000`.
**Hoàn tác:** chạy lại lệnh với số cũ. Nếu trước đó org chưa có dòng nào, chưa có lệnh xoá dòng; đặt lại bằng đúng `CLAUDE_MANAGER_MONTHLY_BUDGET_USD`.

**2.3.** Trong `/etc/aidevteam/app.env`:

```ini
SUPPORT_ANSWER_ENABLED=true
SUPPORT_ANSWER_MAX_TOKENS=1024
```

**2.4.** Tạo lại riêng `api`:

```bash
dc up -d --no-deps --force-recreate api
sleep 20; curl -s http://127.0.0.1:3001/health/ready; echo
```

Thấy: `"status":"ok"`.

**2.5.** Mở một ticket thử, khối **Gợi ý trả lời từ tài liệu**, hỏi một câu có trong tài liệu đã duyệt. Thấy gợi ý kèm trích dẫn. Chưa có tài liệu đã duyệt thì app báo không có nguồn và không gọi Claude. Nhân viên luôn tự đọc và tự gửi câu trả lời.

Từ release sau, danh sách cờ trong hồ sơ phải thêm `SUPPORT_ANSWER_ENABLED`. Báo Claude.

## 3. Theo dõi và tắt

- Theo dõi: trang `/usage`, dòng `support_answer`; trang `/budgets`. Hoặc chạy lại 2.1.
- Tắt: đặt `SUPPORT_ANSWER_ENABLED=false`, rồi chạy lại 2.4. Khối gợi ý biến mất, API trả 403. Không mất dữ liệu.

Chưa chạy trên production: toàn bộ các bước là `UNVERIFIED`.
