# Bật chế độ gate: từ comment duyệt tới biên nhận trong app

> Dành cho Owner, người chạy lệnh tay trên VPS. Làm **khi production còn chạy 0.16.1**, xong trước **16:00 ngày 02/01/2027** (giờ Việt Nam).
> Yêu cầu lấy từ code đang chạy, commit `2cbc5daa`. Chỗ ghi `UNVERIFIED` là chưa thử trên production.
> Lệnh của chính buổi release nằm trong hồ sơ 0.17.0, không nằm ở đây.

## 1. Mục tiêu

Gate chỉ cho deploy khi app production đã tự đọc và xác minh comment `/approve-production`. Chuỗi xử lý:

comment trên PR → GitHub App gửi webhook → `api` lưu → `worker` đồng bộ → `worker` đọc lại comment qua GitHub API → ghi biên nhận vào `release_approvals` → gửi email

Hiện chuỗi này chưa chạy: app chỉ bật `CLAUDE_MANAGER_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_ENABLED`, và GitHub App chưa cài trên repo `aidevteam`.

**Ba quy tắc**

- Gõ secret thẳng vào file trên VPS. Không dán vào chat, PR hay issue.
- Thiếu một biến là `api`, `worker` hoặc `notifier` **không khởi động**. Luôn chạy bước kiểm tra cấu hình trước khi tạo lại container.
- Không tự chuyển sang `--manual-approval`. Có bước nào không đạt thì báo Claude.

## 2. Chuẩn bị

**2.1.** Mở shell root và nạp các lệnh tắt. Mở shell mới thì chạy lại khối này.

```bash
sudo -i
```

```bash
set -a; . <(grep '^PG' /etc/aidevteam/release-0.16.1.env); set +a
dc() { docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml "$@"; }
admin() { docker run --rm --network host --env-file /etc/aidevteam/app.env "$(sed -n 's/^IMAGE_API=//p' /opt/aidevteam/release.env)" node node_modules/@aidevteam/db/dist/admin-cli.js "$@"; }
q() { psql -w -X -c "$1"; }
q "SELECT max(version) FROM schema_migrations"
```

Thấy: `0064`. File release-env không chứa mật khẩu; mật khẩu DB vẫn nằm trong `.pgpass`.

**2.2.** Sao lưu cấu hình. Bản sao chứa secret nên chỉ để trên VPS.

```bash
cp -a /etc/aidevteam/app.env /etc/aidevteam/app.env.truoc-gate
cp -a /opt/aidevteam/host.env /opt/aidevteam/host.env.truoc-gate
ls -l /etc/aidevteam/app.env.truoc-gate /opt/aidevteam/host.env.truoc-gate
```

Thấy: 2 file, quyền như file gốc.

**2.3.** Xem việc tồn đọng. Bật email và đồng bộ sẽ xử lý luôn các dòng này.

```bash
q "SELECT event_kind, state, count(*), min(created_at) FROM notification_outbox WHERE state <> 'sent' GROUP BY 1,2"
q "SELECT process_state, count(*) FROM github_webhook_deliveries GROUP BY 1"
```

Thấy: 0 dòng `pending` là tốt nhất. Có dòng `pending` ở bảng đầu thì email cũ sẽ được gửi khi bật; báo Claude trước khi làm tiếp nếu không muốn gửi.

**2.4.** Thử sớm địa chỉ công khai từ chính VPS. Bước 1 và bước 3 của release đều chạy kiểm tra này, không đạt thì release dừng. Mạng VPS có thể không đi vòng ra được domain của chính nó, nên thử ngay khi còn thời gian sửa.

Mở `nano /etc/aidevteam/release-0.16.1.env`, thêm dòng này nếu chưa có. Bước 1 chép file này sang bản 0.17.0.

```ini
PUBLIC_URL=https://<domain production>
```

```bash
bash /opt/aidevteam/smoke.sh --api-url http://127.0.0.1:3001 --web-url "http://$(sed -n 's/^WEB_PUBLISH_ADDR=//p' /opt/aidevteam/host.env):3301" --public-url "$(sed -n 's/^PUBLIC_URL=//p' /etc/aidevteam/release-0.16.1.env)"; echo "exit=$?"
```

Thấy: không có dòng `FAIL`, và `exit=0`. Có `FAIL` thì gửi Claude các dòng đó. Không tự thêm `--skip-public-smoke`; bỏ kiểm tra này là quyết định riêng của Owner.

**Hoàn tác cho mọi bước ở mục 3 và 5:**

```bash
cp -a /etc/aidevteam/app.env.truoc-gate /etc/aidevteam/app.env
cp -a /opt/aidevteam/host.env.truoc-gate /opt/aidevteam/host.env
dc up -d --no-deps --force-recreate api worker notifier
```

## 3. Bật email

App bắt buộc có email trước khi cho bật xác minh comment.

**3.1.** Tạo file mật khẩu SMTP, rồi gõ mật khẩu vào file.

```bash
install -o 1000 -g 1000 -m 600 /dev/null /etc/aidevteam/smtp-password
nano /etc/aidevteam/smtp-password
```

**3.2.** Mở `nano /opt/aidevteam/host.env`, đặt:

```ini
SMTP_PASSWORD_HOST_FILE=/etc/aidevteam/smtp-password
```

**3.3.** Mở `nano /etc/aidevteam/app.env`. Biến đã có thì sửa dòng đó, không thêm dòng thứ hai.

```ini
NOTIFICATION_EMAIL_ENABLED=true
SMTP_HOST=<máy chủ SMTP>
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<tài khoản gửi>
SMTP_PASSWORD_FILE=/run/secrets/smtp_password
NOTIFICATION_EMAIL_FROM=<địa chỉ gửi>
NOTIFICATION_EMAIL_TO=<1 đến 3 địa chỉ nhận, cách nhau dấu phẩy>
```

Cổng 587 đi với `SMTP_SECURE=false` (app vẫn bắt buộc mã hoá STARTTLS). Cổng 465 đi với `SMTP_SECURE=true`. Ghép sai cặp thì bước 3.4 không phát hiện, bước 3.5 mới phát hiện. Không đặt `SMTP_PASSWORD`, app sẽ từ chối.

**3.4.** Kiểm tra cấu hình trong container tạm, chưa đụng dịch vụ đang chạy. Lệnh chỉ in tên biến, không in giá trị.

```bash
check() { dc run --rm --no-deps -T worker node -e 'try{const a=require("./dist/config.js"),w=require("./dist/worker-config.js");a.loadConfig(process.env);const c=w.loadWorkerConfig(process.env);w.readGithubAppPrivateKey(c);a.readSmtpPassword(c);console.log("CONFIG OK");console.log(Object.keys(process.env).filter(k=>k.endsWith("_ENABLED")&&process.env[k]==="true").sort().join(","))}catch(e){console.log("CONFIG LOI: "+e.message);process.exit(1)}'; }
check
```

Thấy: `CONFIG OK` và dòng cờ đang bật. Thấy `CONFIG LOI` thì sửa biến được nêu tên rồi chạy lại.

**3.5.** Thử đăng nhập SMTP, không gửi email nào:

```bash
dc run --rm --no-deps -T notifier node -e 'const n=require("nodemailer"),f=require("fs"),e=process.env,s=e.SMTP_SECURE==="true";n.createTransport({host:e.SMTP_HOST,port:+e.SMTP_PORT,secure:s,requireTLS:!s,connectionTimeout:10000,auth:{user:e.SMTP_USER,pass:f.readFileSync(e.SMTP_PASSWORD_FILE,"utf8").replace(/[\r\n]+$/,"")}}).verify().then(()=>console.log("SMTP OK"),x=>{console.log("SMTP LOI: "+x.code);process.exit(1)})'
```

Thấy: `SMTP OK`. `EAUTH` là sai tài khoản hoặc mật khẩu. `ESOCKET`, `ETIMEDOUT` là sai máy chủ, sai cổng hoặc bị chặn mạng.

Chưa tạo lại container. Làm chung một lần ở bước 5.3.

## 4. GitHub App

Vào GitHub → **Settings → Developer settings → GitHub Apps → `conixaicenter` → Edit**.

**4.1. Permissions & events**

| Mục | Cần có | Lý do |
|---|---|---|
| Repository permission **Issues** | Read-only trở lên | `worker` xin token `issues: read` để đọc lại comment |
| Repository permission **Metadata** | Read-only | Bắt buộc |
| Subscribe to events: **Issue comment** | Được chọn | Comment trên PR đến bằng sự kiện này |

Các quyền và sự kiện khác giữ nguyên. Nếu đổi quyền, GitHub yêu cầu chấp nhận lại trong phần cài đặt App. Mức quyền tối thiểu để đọc comment trên PR là `UNVERIFIED`; buổi diễn tập ở mục 7 sẽ xác nhận.

**4.2. Tạo webhook secret.** Giá trị chỉ dán vào 2 nơi: ô **Webhook secret** trên GitHub, và `app.env` ở bước 5.1.

```bash
openssl rand -hex 32
```

**4.3. General → Webhook**

- **Active**: chọn.
- **Webhook URL**: `https://<domain production>/api/webhooks/github`
- **Webhook secret**: dán giá trị ở 4.2.
- **SSL verification**: bật. Bấm **Save changes**.

**Hoàn tác:** bỏ chọn **Active**, lưu.

## 5. Bật webhook, đồng bộ và xác minh

**5.1.** Mở `nano /etc/aidevteam/app.env`, đặt:

```ini
GITHUB_WEBHOOK_ENABLED=true
GITHUB_WEBHOOK_SECRET=<giá trị ở 4.2>
GITHUB_SYNC_ENABLED=true
RELEASE_APPROVAL_VERIFY_ENABLED=true
RELEASE_APPROVER_GITHUB_IDS=228839459
```

Các biến sau **có lẽ đã có**, vì `WORKER_API_CODING_ENABLED` cũng cần chúng. Chỉ thêm nếu thiếu:

```ini
GITHUB_APP_ID=6002521
GITHUB_APP_INSTALLATION_ID=187716338
GITHUB_APP_INSTALLATION_ORG=conix
GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/github_app_private_key
```

Trong `host.env` phải có `GITHUB_APP_PRIVATE_KEY_HOST_FILE=/etc/aidevteam/github-app.pem`. Chưa có file key thì làm theo [GITHUB_APP.md](./GITHUB_APP.md) §6.

Không cần bật: `GITHUB_RECONCILE_ENABLED`, `GITHUB_ISSUES_ENABLED`, `GITHUB_CHECKS_PUBLISH_ENABLED`, `CLAUDE_PR_REVIEW_ENABLED`, `NOTIFICATION_RULES_ENABLED`.

**5.2.** Chạy lại `check`. Thấy `CONFIG OK` và đúng dòng này:

```text
CLAUDE_MANAGER_ENABLED,GITHUB_SYNC_ENABLED,GITHUB_WEBHOOK_ENABLED,NOTIFICATION_EMAIL_ENABLED,RELEASE_APPROVAL_VERIFY_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED
```

Dòng này phải khớp danh sách cờ trong hồ sơ 0.17.0. Khác thì gửi dòng này cho Claude, nếu không bước 1 của release sẽ dừng.

**5.3.** Kiểm tra không có run đang chạy, rồi tạo lại 3 dịch vụ. Image giữ nguyên. Không dùng `restart`, vì lệnh đó không nạp lại `app.env`.

```bash
q "SELECT status, count(*) FROM agent_runs WHERE status IN ('QUEUED','RUNNING') GROUP BY 1"
```

Thấy 0 dòng thì chạy tiếp. App gián đoạn vài giây đến vài chục giây.

```bash
dc up -d --no-deps --force-recreate api worker notifier
sleep 20; dc ps; curl -s http://127.0.0.1:3001/health/ready; echo
dc logs --tail=50 worker notifier | grep -E 'loop|failed|idle'
```

Thấy:

- `api`, `web`, `worker`, `notifier` đều `running`, không `restarting`;
- `{"status":"ok","checks":{"database":"ok","migrations":"ok"}}`;
- `github sync loop started`, `release approval verify loop started`, `notification outbox loop started`, `notifier started`.

Dịch vụ không lên: chạy ngay khối hoàn tác ở mục 2, rồi báo Claude dòng `failed to start` (chỉ có tên biến).

### Dịch vụ nào dùng biến nào

Cả 3 dịch vụ đọc chung `app.env`.

| Dịch vụ | Dùng để |
|---|---|
| `api` | Nhận webhook: `GITHUB_WEBHOOK_*`, `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ORG`. Cũng kiểm tra biến xác minh và SMTP lúc khởi động |
| `worker` | Đồng bộ, xác minh, gửi email: `GITHUB_SYNC_ENABLED`, `RELEASE_APPROVAL_*`, key App, SMTP |
| `notifier` | Gửi email: SMTP. `worker` và `notifier` dùng chung hàng đợi, không gửi trùng |

## 6. Cài App trên repo và gắn vào project

Làm sau mục 5, để chính thao tác này thử luôn webhook.

**6.1.** GitHub → **Settings → Applications → Installed GitHub Apps → `conixaicenter` → Configure** → thêm repo `aidevteam` → **Save**.

**6.2.** Trang App → **Advanced → Recent Deliveries**, mở dòng `installation_repositories` mới nhất.

| Response | Nghĩa là | Làm gì |
|---|---|---|
| **202** | Đúng. `ping` cũng trả 202 kèm `ignored`, bình thường | Đi tiếp |
| 401 | Secret hai bên khác nhau | Dán lại secret, làm lại 5.3 |
| 403 `app_mismatch` | Header của GitHub không khớp `GITHUB_APP_ID` | **Dừng, báo Claude.** Code ghi chỗ này là `UNVERIFIED` |
| 404 | Cờ webhook chưa bật, hoặc sai URL | Xem lại 4.3 và 5.1 |
| Timeout, 502 | Mạng hoặc proxy | Kiểm tra domain từ ngoài Internet |

```bash
q "SELECT received_at, event, action, status, process_state, last_error FROM github_webhook_deliveries ORDER BY received_at DESC LIMIT 5"
```

Thấy: dòng `installation_repositories`, `status` là `accepted`. Nếu là `ignored`, app không biết bản cài App thuộc org nào; xem lại `GITHUB_APP_INSTALLATION_ORG`.

**6.3.** Mở `https://<domain production>/projects/aidevteam/github` bằng tài khoản `org_admin` của org `conix`:

1. Thẻ trạng thái ghi **Webhook: Đang bật**.
2. Bấm **Đồng bộ từ GitHub**, chờ xong.
3. Mục **Gắn repo**: chọn `residoken-wq/aidevteam`, gắn.

Không dùng được giao diện thì chạy lệnh tương đương. Repo phải hiện ra ở bước 2 trước.

```bash
admin repo link conix aidevteam residoken-wq/aidevteam
admin repo list conix
```

Thấy: `link ok`, và danh sách có `residoken-wq/aidevteam` ở project `aidevteam`. Một repo chỉ gắn được vào một project.

**Hoàn tác:** `admin repo unlink conix aidevteam residoken-wq/aidevteam`; bỏ repo khỏi trang Configure của App.

## 7. Diễn tập bằng `/approve-uat` của 0.16.1

Dùng digest của 0.16.1 trên PR #500 vì hai lý do. Manifest này đã đăng ký trong app, và Owner đã gửi đúng lệnh này trên PR đó ngày 30/12, nên lặp lại ít gây hiểu lầm nhất. Không diễn tập bằng `/approve-production`.

**Lệnh này để lại gì:** một biên nhận **vĩnh viễn**, môi trường `uat`, của 0.16.1, ghi giờ diễn tập. Biên nhận không sửa, không xoá được. Gate 0.17.0 bỏ qua nó vì khác môi trường và khác digest. Kết quả từng ca UAT của 0.16.1 vẫn là `UNVERIFIED`; biên nhận này không chứng minh điều đó. Không đồng ý để lại dấu vết này thì báo Claude, đừng bỏ qua diễn tập.

**7.1.** Trên PR #500, gửi comment giải thích trước:

```text
Diễn tập kênh xác minh comment trước release 0.17.0. Lệnh tiếp theo lặp lại /approve-uat đã gửi ngày 30/12/2026, không phải lần UAT mới.
```

**7.2.** Gửi comment thứ hai ở ô "Add a comment", đúng một dòng. Không sửa sau khi gửi.

```text
/approve-uat sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0
```

**7.3.** Chờ khoảng 30 giây, rồi chạy:

```bash
q "SELECT comment_id, state, reason, attempts, updated_at FROM release_approval_verifications ORDER BY created_at DESC LIMIT 3"
q "SELECT environment, decision, left(release_manifest_digest,19) AS digest, pipeline_run_id, decided_at, recorded_at FROM release_approvals ORDER BY recorded_at DESC LIMIT 3"
q "SELECT event_kind, state, attempts, last_error_code, sent_at FROM notification_outbox ORDER BY created_at DESC LIMIT 3"
```

Thấy đủ 4 điều:

- xác minh: `state` là `recorded`;
- biên nhận: `uat`, `APPROVE`, `sha256:2f9ad8fe28b6`, run `52679129523`;
- hàng đợi email: `release_approval_recorded`, `sent`;
- hộp thư nhận được email. Biên nhận cũng hiện ở trang `/approvals`.

**7.4.** Không đạt thì xem bảng này. Mỗi comment chỉ được xác minh một lần, nên sau khi sửa phải gửi **comment mới**.

| Thấy | Nguyên nhân |
|---|---|
| Không có dòng xác minh, Recent Deliveries không có `issue_comment` | Chưa chọn sự kiện Issue comment, hoặc App chưa cài trên repo |
| Có delivery 202, không có dòng xác minh | Đồng bộ chưa chạy, hoặc comment không **bắt đầu** bằng `/approve-` |
| `repo_not_linked` | Chưa làm 6.3 |
| `manifest_not_found` | Sai digest, hoặc manifest chưa đăng ký |
| `approver_not_allowed` | Sai `RELEASE_APPROVER_GITHUB_IDS`, hoặc comment bằng tài khoản khác |
| `comment_edited` | Comment đã bị sửa |
| `not_a_command` | Thừa chữ, thừa dòng hoặc sai cú pháp |
| `failed` | Key App sai, App thiếu quyền Issues, hoặc GitHub lỗi. Lỗi mạng được thử tối đa 5 lần |

### Comment gửi trước khi bật

App **không** tự quét lại comment cũ. Comment gửi trước khi App cài trên repo không có delivery nào để gửi lại, nên phải gửi comment mới. Nếu delivery đã có nhưng lỗi, có thể bấm **Redeliver** trong [3 ngày](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks); GitHub không tự gửi lại. Hạn duyệt luôn tính từ giờ **gửi comment**, không phải giờ gửi lại.

### Ảnh hưởng tới các repo khác đã cài App

- App bắt đầu nhận và lưu sự kiện của 5 repo kia, gồm nội dung PR và comment đã che thông tin nhạy cảm. Bảng này chưa có lịch tự xoá.
- PR, issue và check được đồng bộ. PR có mã task hợp lệ tự gắn vào task của project đã gắn repo.
- Comment bắt đầu bằng `/approve-` ở các repo đó cũng được xác minh. Nhiều khả năng bị từ chối, có ghi audit và gửi email.
- Các cờ này không làm app ghi gì lên GitHub.

## 8. Ngày release: gate từ chối khi nào

| Gate báo | Nghĩa là | Cách tránh |
|---|---|---|
| `approval:approval_expired` | Quá **120 phút** từ lúc gửi comment tới lúc gate chạy | Gửi comment trong khoảng 16:15 đến 16:45 |
| `approval:no_approval` | Chưa có biên nhận đúng digest | Chờ biên nhận `production` hiện ra rồi mới chạy bước 3 |
| `approval:receipt_already_deployed` | Biên nhận này đã dùng cho một lần deploy trước | Muốn deploy lại thì gửi comment `/approve-production` mới |
| `approval:approver_not_in_allowlist` | Người duyệt không còn trong danh sách được đăng nhập | Không gỡ tài khoản Owner khỏi allowlist trước release |
| (không có biên nhận, `comment_edited`) | Comment bị sửa | Gửi comment mới, không sửa comment cũ |
| `train_missing` | Chưa mở train, hoặc chưa gắn manifest | Bước 1 của release tự làm cả hai. Chạy lại bước 1 |
| `train_manifest_mismatch` | Train gắn manifest khác | Chỉ gắn bản cuối, xem cảnh báo dưới |
| `deploy_before_train_window` | Chạy trước **16:45** | Chờ tới 16:45 |
| `train_window_invalid` | Sai khung hoặc sai ngày | Khung `17:00`, ngày 02/01 |
| `policy_version_mismatch` | Manifest ghi khác policy `1.0.4` | Không merge policy mới trước release |
| `digest_mismatch`, `target_sha_mismatch`, `image_mismatch` | Hồ sơ hoặc image khác bản đã duyệt | Báo Claude, không tự sửa số |
| `approval:pipeline_run_changed` | Run trong release-env không phải run **`ci`** của manifest | Dùng đúng số trong hồ sơ |
| `approval:rejected_after_approval` | Có lệnh từ chối sau khi duyệt | Báo Claude |

Ba điểm dễ mất khung:

- **Cài lại hai script trước bước 1.** `release-prepare.sh` và `release-run.sh` trên VPS là bản cũ, chưa biết chế độ gate. Lệnh cài nằm ở phần "Lần đầu" trong [RELEASE_AUTOMATION.md](./RELEASE_AUTOMATION.md) §5.0.
- **Bước 1 phải chạy trong chính ngày 02/01.** Bước này mở train, và train chỉ mở được trong ngày của nó.
- **Bước 1 cũng gắn manifest vào train, không gỡ được.** Hồ sơ đổi sau đó thì mất khung 17:00. Chỉ chạy bước 1 khi Claude xác nhận hồ sơ đã chốt.

Xem train: `admin release train list conix aidevteam`.

## 9. Checklist và mốc 16:00

- [ ] Có bản sao `app.env` và `host.env` (2.2)
- [ ] Kiểm tra địa chỉ công khai từ VPS: không có `FAIL` (2.4)
- [ ] `CONFIG OK`, đúng 7 cờ (5.2)
- [ ] `SMTP OK` (3.5)
- [ ] 4 dịch vụ `running`, `/health/ready` trả `ok` (5.3)
- [ ] App có quyền Issues, sự kiện Issue comment, webhook Active (4.1, 4.3)
- [ ] App đã cài trên repo `aidevteam` (6.1)
- [ ] Delivery mới nhất trả 202 (6.2)
- [ ] Repo đã gắn vào project `aidevteam` (6.3)
- [ ] Diễn tập: `recorded`, có biên nhận `uat`, email đã tới hộp thư (7.3)
- [ ] Danh sách cờ trong hồ sơ 0.17.0 khớp 5.2

> **16:00 ngày 02/01, GO hoặc NO-GO.** Đủ 11 ô: GO, gửi cho Claude kết quả bước 7.3.
> Thiếu bất kỳ ô nào: **NO-GO**, báo Claude ô nào thiếu. Không tự chuyển sang duyệt tay; đổi cách duyệt là một quyết định riêng của Owner.

Khi release xong và ổn định, xoá hai bản sao cấu hình vì chúng chứa secret:

```bash
rm /etc/aidevteam/app.env.truoc-gate /opt/aidevteam/host.env.truoc-gate
```

## 10. Đã thử và chưa thử

Đã thử ngày 01/01/2027 trên máy cục bộ, với code 0.16.1 build từ nguồn và giá trị giả:

- `api` bật đủ 4 cờ khởi động được, `/health/ready` trả 200;
- `ping` đúng chữ ký trả 202 `ignored`; sai chữ ký trả 401; sai App ID trả 403; tắt cờ trả 404;
- lệnh `check` báo đúng tên biến thiếu, file key sai và file mật khẩu không đọc được;
- các câu SQL ở trên chạy đúng trên schema 0064.

`UNVERIFIED`: mọi bước trên VPS và GitHub thật, lệnh `check` và SMTP trong container thật, kết nối SMTP thành công, header Target-ID thật của GitHub, toàn chuỗi từ comment tới biên nhận.
