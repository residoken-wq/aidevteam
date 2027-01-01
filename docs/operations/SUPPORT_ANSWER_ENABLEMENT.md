# Bật gợi ý trả lời ticket bằng Claude (`SUPPORT_ANSWER_ENABLED`)

> Owner quyết định ngày 01/01/2027: bật sau khi 0.17.0 đã phát hành, tối đa **10 USD/tháng**. 0.16.1 chưa có tính năng này.
> Chỉ làm khi production đã chạy 0.17.0 ổn định. Các lệnh dưới đây chưa chạy trên production (`UNVERIFIED`).

## 1. Trần 10 USD hoạt động thế nào

Biến `SUPPORT_ANSWER_MONTHLY_BUDGET_USD=10` chỉ tính chi phí của gợi ý trả lời, cộng chung mọi org, theo tháng giờ Việt Nam. Claude Manager và coding không bị trần này chặn. Bật tính năng mà thiếu biến này thì `api` không khởi động.

Các trần cũ vẫn áp dụng cùng lúc, và vượt một trần bất kỳ là từ chối:

| Trần | Đặt ở đâu | Tính những gì |
|---|---|---|
| **Gợi ý trả lời** | `SUPPORT_ANSWER_MONTHLY_BUDGET_USD` trong `app.env` | Chỉ gợi ý trả lời, mọi org |
| Org | `budget org set` | Mọi lời gọi Claude của org |
| Tài khoản provider | Cột `provider_accounts.monthly_budget_usd` | Mọi lời gọi dùng key đó |
| Toàn hệ thống | `CLAUDE_MANAGER_MONTHLY_BUDGET_USD` trong `app.env` | Mọi org |

Theo bảng giá trong code (`claude-haiku-5-5`), một lần gợi ý giữ chỗ nhiều nhất khoảng 0,001 USD.

**Trần có dừng cứng không?** Có. App giữ chỗ chi phí ước tính **trước khi** gọi Claude; vượt trần thì trả 429 và không gọi. Hai sai số nhỏ: chi phí thật có thể cao hơn ước tính của lần gọi cuối, và lần gọi lỗi mạng được ghi 0 USD dù Anthropic có thể đã tính tiền.

## 2. Các bước bật

Dùng các lệnh tắt `dc`, `admin`, `q` ở [GATE_ENABLEMENT.md](./GATE_ENABLEMENT.md) §2.1. Đổi tên file trong khối đó sang release-env của 0.17.0.

**2.1.** Xem chi phí tháng này theo mục đích, và tài khoản sẽ được dùng:

```bash
q "SELECT purpose, round(sum(coalesce(cost_usd_micros, reserved_usd_micros))/1e6, 4) AS usd FROM provider_usage WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh' GROUP BY 1"
q "SELECT slug, usage_mode, license_status, secret_ref IS NOT NULL AS co_key FROM provider_accounts WHERE provider='anthropic' AND archived_at IS NULL ORDER BY created_at"
admin budget org list conix
```

Thấy: ít nhất một tài khoản `api`, `approved`, `co_key` là `t`. Trần org phải còn dư, nếu không gợi ý sẽ bị từ chối.

**2.2.** Trong `/etc/aidevteam/app.env`:

```ini
SUPPORT_ANSWER_ENABLED=true
SUPPORT_ANSWER_MAX_TOKENS=1024
SUPPORT_ANSWER_MONTHLY_BUDGET_USD=10
```

**2.3.** Tạo lại riêng `api`:

```bash
dc up -d --no-deps --force-recreate api
sleep 20; curl -s http://127.0.0.1:3001/health/ready; echo
```

Thấy: `"status":"ok"`.

**2.4.** Mở một ticket thử, khối **Gợi ý trả lời từ tài liệu**, hỏi một câu có trong tài liệu đã duyệt. Thấy gợi ý kèm trích dẫn. Chưa có tài liệu đã duyệt thì app báo không có nguồn và không gọi Claude. Nhân viên luôn tự đọc và tự gửi câu trả lời.

Từ release sau, danh sách cờ trong hồ sơ phải thêm `SUPPORT_ANSWER_ENABLED`. Báo Claude.

## 3. Theo dõi và tắt

- Theo dõi: trang `/usage`, dòng `support_answer`; trang `/budgets`. Hoặc chạy lại 2.1.
- Tắt: đặt `SUPPORT_ANSWER_ENABLED=false`, rồi chạy lại 2.3. Khối gợi ý biến mất, API trả 403. Không mất dữ liệu.
