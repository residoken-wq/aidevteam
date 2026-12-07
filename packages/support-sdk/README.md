# @aidevteam/support-sdk

SDK ESM mỏng (không dependency) để nhúng widget hỗ trợ của AI Dev Team Control Center qua `<iframe>`.

## Sử dụng

```ts
import { mountSupportWidget } from "@aidevteam/support-sdk";

const widget = mountSupportWidget({
  baseUrl: "https://support.example.com",
  publishableKeyId: "pk_prd_demoerp_0001",
  container: document.getElementById("support-container")!,
  releaseVersion: "1.4.0",
  getIdentityToken: async () => {
    const res = await fetch("/api/support-identity-token", { method: "POST" });
    const data = await res.json();
    return data.identity_token;
  },
  onReady: () => {},
  onError: (err) => {
    console.warn("Support widget error:", err.code);
  },
});

// Khi rời trang / đóng widget:
widget.unmount();
```

## Bảo mật bắt buộc

1. **Identity Token phải do backend của sản phẩm ký (HMAC-SHA256)** bằng secret của môi trường. **Tuyệt đối không** nhúng HMAC secret hoặc ký Identity Token trong mã JavaScript phía trình duyệt.
2. SDK chỉ dùng `postMessage` với `targetOrigin = new URL(baseUrl).origin` (không bao giờ dùng `"*"`) và chỉ nhận sự kiện khi `event.origin === new URL(baseUrl).origin` và `event.source === iframe.contentWindow`.
3. Thuộc tính `sandbox` của `<iframe>` chỉ cấp quyền tối thiểu:
   - `allow-scripts`: chạy UI React và gọi `postMessage`/`fetch` trong `/embed`.
   - `allow-same-origin`: giữ đúng origin Control Center cho các request cùng origin `/api/support/embed/*` và xác thực `event.origin` (host app ở origin khác vẫn không truy cập được DOM của iframe).
   - `allow-forms`: cho phép gửi biểu mẫu khung chat trong iframe (điều hướng bị khoá bởi CSP `form-action 'self'`).
4. `referrerPolicy="no-referrer"` ngăn rò rỉ đường dẫn/query của trang host qua header `Referer`.
