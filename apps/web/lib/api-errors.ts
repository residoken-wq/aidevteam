/** Turn an api error body into a short Vietnamese message. Never renders HTML; values are not echoed by the api. */
const CONFLICTS: Record<string, string> = {
  approval_not_pending: "Yêu cầu duyệt tool này đã được quyết định hoặc đã hết hạn.",
  project_slug_or_name_taken: "Mã hoặc tên dự án đã tồn tại trong tổ chức.",
  project_archived: "Dự án đã lưu trữ, không sửa được.",
  project_already_archived: "Dự án đã được lưu trữ trước đó.",
  provider_account_slug_taken: "Mã tài khoản provider đã tồn tại trong tổ chức.",
  provider_account_archived: "Tài khoản provider đã lưu trữ, không sửa được.",
  provider_account_already_archived: "Tài khoản provider đã được lưu trữ trước đó.",
  worker_slug_or_path_taken: "Mã worker hoặc thư mục làm việc đã tồn tại trong tổ chức.",
  workspace_path_in_use: "Thư mục làm việc trùng, nằm trong hoặc chứa thư mục của một worker đang hoạt động.",
  worker_archived: "Worker đã lưu trữ, không sửa được.",
  worker_already_archived: "Worker đã được lưu trữ trước đó.",
  org_slug_taken: "Mã tổ chức đã tồn tại.",
  task_status_changed: "Task vừa được chuyển trạng thái ở nơi khác. Bảng đã được tải lại, vui lòng thử lại.",
  task_closed: "Task đã hoàn thành hoặc đã hủy, không sửa được.",
  task_blocked: "Task đang bị chặn bởi các task phụ thuộc chưa hoàn thành.",
  task_run_active: "Task đang có một lượt chạy chờ hoặc đang chạy. Chờ lượt đó kết thúc hoặc hủy nó trước khi chạy lại.",
  dependency_cycle: "Không thể thêm phụ thuộc: phát hiện vòng lặp giữa các task.",
  agent_slug_taken: "Mã agent đã tồn tại trong tổ chức.",
  agent_archived: "Agent đã lưu trữ, không sửa được.",
  agent_already_archived: "Agent đã được lưu trữ trước đó.",
  agent_reporting_cycle: "Không thể chọn cấp trên này: sẽ tạo vòng lặp trong sơ đồ tổ chức.",
  agent_has_reports: "Agent còn cấp dưới đang hoạt động. Chuyển cấp dưới sang người khác trước khi lưu trữ.",
  org_archived: "Tổ chức đã lưu trữ, không sửa được.",
  org_already_archived: "Tổ chức đã được lưu trữ trước đó.",
  org_not_archived: "Tổ chức đang hoạt động, không cần khôi phục.",
  epic_slug_already_exists: "Mã epic đã tồn tại trong dự án.",
  epic_archived: "Epic đã lưu trữ, không sửa được.",
  epic_already_archived: "Epic đã được lưu trữ trước đó.",
  milestone_slug_already_exists: "Mã milestone đã tồn tại trong dự án.",
  milestone_archived: "Milestone đã lưu trữ, không sửa được.",
  milestone_already_archived: "Milestone đã được lưu trữ trước đó.",
  another_sprint_is_already_active: "Dự án đã có sprint đang hoạt động. Mỗi dự án chỉ có tối đa 1 sprint ACTIVE.",
  sprint_already_active: "Sprint đã ở trạng thái ACTIVE.",
  cannot_update_closed_sprint: "Sprint đã đóng, không thể sửa đổi.",
  worker_busy: "Worker đang bận thực hiện lượt chạy khác.",
  idempotency_key_reused: "Yêu cầu chạy này đã được dùng cho task hoặc worker khác. Hãy mở lại hộp thoại và thử lại.",
  idempotency_key_invalid: "Yêu cầu chạy không hợp lệ. Hãy tải lại trang và thử lại.",
  queue_full: "Hàng đợi đã đầy (tối đa 20 lượt chạy chờ). Vui lòng thử lại sau.",
  worker_not_dispatchable: "Worker không khả dụng (đã tắt, đã lưu trữ hoặc loại không hỗ trợ).",
  remote_worker_disabled: "Worker agent code thật chưa được bật trên máy chủ (Worker API/coding đang tắt). Hãy dùng worker mock hoặc chờ quản trị bật D-6.",
  worker_project_mismatch: "Worker đã gắn với dự án khác, không tương thích với dự án của task.",
  agent_not_dispatchable: "Agent đã bị vô hiệu hóa hoặc đã lưu trữ, không thể nhận việc.",
  provider_account_not_licensed: "Tài khoản provider chưa được duyệt hoặc đã bị cấm/lưu trữ.",
  agent_at_capacity: "Agent đã đủ số việc tối đa đang làm, không thể nhận thêm task.",
  task_not_dispatchable: "Chỉ có thể chạy task ở trạng thái Cần làm hoặc Đang làm.",
  run_not_cancellable: "Chỉ có thể hủy lượt chạy đang ở hàng đợi hoặc đang chạy.",
  run_not_assisted: "Lượt chạy này không ở chế độ assisted nên không thể xem brief hoặc gắn PR. Hãy tạo lượt chạy mới ở chế độ assisted từ trang task.",
  run_not_linkable: "Lượt chạy không còn ở trạng thái đang chạy (RUNNING) nên không thể gắn PR. Hãy tải lại trang để kiểm tra hoặc tạo lượt chạy assisted mới.",
  cannot_change_own_roles: "Không thể tự thay đổi vai trò của chính mình.",
  last_org_admin: "Không thể gỡ vai trò quản trị viên (org_admin) cuối cùng của tổ chức.",
  rate_limit_exceeded: "Quá nhiều bình luận trong thời gian ngắn (tối đa 30 bình luận/phút). Vui lòng thử lại sau.",
  pr_review_rate_limit_exceeded: "Quá nhiều yêu cầu review PR trong thời gian ngắn (tối đa 10 lần/giờ). Vui lòng thử lại sau.",
  contract_not_approved: "Hợp đồng chưa được duyệt hoặc đã thay đổi sau khi duyệt.",
  contract_changed: "Hợp đồng vừa thay đổi, tải lại để xem bản mới",
  contract_missing: "Task chưa có hợp đồng hợp lệ để duyệt.",
  review_not_completed: "Review chưa hoàn tất hoặc thiếu commit SHA, không thể đăng lên GitHub.",
  review_stale: "Review đã cũ so với commit hiện tại của PR.",
  fix_loop_exhausted: "Đã hết số lần sửa tự động, cần người xử lý.",
  review_not_fixable: "Review chưa hoàn tất hoặc không ở trạng thái yêu cầu sửa (CHANGES_REQUIRED).",
  review_already_fixed: "Review này đã có lượt sửa hoàn thành, vui lòng chờ review mới.",
  support_product_archived: "Sản phẩm hỗ trợ đã lưu trữ, không thể thay đổi.",
  support_product_already_exists: "Dự án đã có sản phẩm hỗ trợ hoặc mã sản phẩm đã được dùng.",
  support_product_already_archived: "Sản phẩm hỗ trợ đã được lưu trữ trước đó.",
  support_product_environment_already_exists: "Môi trường này đã được cấu hình cho sản phẩm.",
  environment_in_use: "Không xoá được: môi trường đã có release hoặc hội thoại hỗ trợ.",
  support_product_release_already_exists: "Release với phiên bản này đã được đăng ký cho môi trường.",
  ticket_status_conflict: "Trạng thái ticket vừa thay đổi ở nơi khác. Vui lòng tải lại trang để xem trạng thái mới nhất trước khi thử lại.",
  ticket_closed: "Ticket đã đóng, không thể gắn hotfix.",
  hotfix_cancelled: "Hotfix đã bị huỷ (CANCELLED), không thể gắn ticket.",
  ticket_hotfix_already_linked: "Ticket này đã gắn với một hotfix khác. Vui lòng gỡ liên kết cũ trước khi gắn hotfix mới.",
  deployment_withdrawn: "Bản ghi deploy của phiên bản này đã bị rút lại (withdrawn).",
  older_release_deployed: "Bản đang chạy là phiên bản cũ hơn phiên bản này, nên không thể xác nhận đã sửa.",
  newer_deployment_required:
    "Ticket đã được mở lại sau khi xác nhận đã sửa, nên cần một bản deploy mới hơn lần xác nhận trước mới được xác nhận lại.",
  draft_changed: "Bản nháp phản hồi vừa thay đổi do trạng thái hoặc xác nhận của ticket thay đổi. Vui lòng kiểm tra lại bản nháp mới trước khi gửi.",
  connector_not_configured: "Connector Sentry chưa được cấu hình cho môi trường này.",
  connector_disabled: "Connector Sentry đang tắt trên môi trường này.",
  connector_invalid_config: "Cấu hình connector Sentry chưa đầy đủ (thiếu org slug).",
  kb_document_superseded: "Không thể duyệt: đã có phiên bản (revision) mới hơn của tài liệu này được duyệt.",
  kb_document_already_approved: "Tài liệu KB này đã được duyệt trước đó.",
  kb_document_archived: "Tài liệu KB này đã được lưu trữ.",
  kb_document_already_archived: "Tài liệu KB này đã được lưu trữ trước đó.",
  kb_document_not_approved: "Chỉ có thể lưu trữ tài liệu KB đang ở trạng thái đã duyệt.",
  kb_document_archive_conflict: "Trạng thái tài liệu KB vừa thay đổi, vui lòng tải lại trang.",
  kb_document_already_reviewed: "Tài liệu KB này vừa được xử lý ở nơi khác, vui lòng tải lại trang.",
  kb_source_changed: "Tài liệu KB được trích dẫn vừa bị lưu trữ hoặc thay đổi phiên bản. Vui lòng thử soạn gợi ý lại.",
  support_answer_rate_limited: "Đã vượt giới hạn số lần gọi gợi ý trả lời AI. Vui lòng thử lại sau.",
  passkey_already_registered: "Passkey này đã được đăng ký trước đó.",
  passkey_not_registered: "Bạn chưa đăng ký passkey nào. Vui lòng thêm passkey tại trang Hồ sơ trước khi xác thực lại.",
  org_budget_exceeded: "Ngân sách AI hằng tháng của tổ chức đã vượt hạn mức, không thể sinh bản nháp tài liệu.",
  account_budget_exceeded: "Ngân sách tài khoản provider Anthropic đã vượt hạn mức.",
  instance_budget_exceeded: "Ngân sách hệ thống đã vượt hạn mức.",
  purpose_budget_exceeded: "Ngân sách AI hằng tháng cho tính năng này đã vượt hạn mức.",
  docs_draft_already_reviewed: "Bản nháp này đã được đánh dấu đã rà soát trước đó.",
  docs_draft_not_reviewed: "Cần đánh dấu đã rà soát (REVIEWED) trước khi xuất bản.",
  docs_draft_already_published: "Bản nháp này đã được xuất bản trước đó.",
  docs_draft_digest_mismatch:
    "Nội dung tài liệu đã thay đổi so với bản bạn đang xem. Hãy tải lại trang, đọc lại rồi rà soát.",
  docs_draft_manifest_missing:
    "Không tìm thấy release manifest khớp phiên bản và target SHA của tài liệu nên chưa thể rà soát.",
  docs_draft_review_stale:
    "Lượt rà soát không gắn với nội dung hiện tại. Cần một người không phải tác giả rà soát lại trước khi xuất bản.",
  docs_publish_blocked: "Tài liệu chưa đủ điều kiện xuất bản. Hãy tải lại trang để xem lý do.",
};

const UPSTREAM_502: Record<string, string> = {
  rate_limited: "GitHub API đang giới hạn tốc độ (rate limit). Vui lòng thử lại sau.",
  forbidden: "GitHub App không có quyền tạo issue trên repository này.",
  unauthorized: "Xác thực GitHub App thất bại.",
  not_found: "Không tìm thấy repository trên GitHub.",
  server_error: "GitHub đang gặp sự cố phía máy chủ. Vui lòng thử lại sau.",
  network: "Không thể kết nối tới GitHub API.",
  invalid_response: "Phản hồi từ GitHub API không hợp lệ.",
};

const SPECIFIC_422: Record<string, string> = {
  user_not_allowlisted: "Người dùng chưa có trong danh sách được phép (allowlist).",
  user_disabled: "Tài khoản người dùng đã bị vô hiệu hóa.",
  role_not_found: "Vai trò không tồn tại trong tổ chức.",
  provider_account_not_licensed: "Tài khoản provider chưa được duyệt hoặc đã bị cấm/lưu trữ.",
  agent_not_assignable: "Agent đã bị vô hiệu hóa hoặc đã lưu trữ, không thể nhận việc.",
  agent_capability_mismatch: "Agent không có đủ năng lực (capability) yêu cầu cho task.",
  path_forbidden: "Đường dẫn không được phép hoặc thuộc danh sách cấm (denylist).",
  kb_content_contains_sensitive_data: "Nội dung hoặc tiêu đề chứa dữ liệu nhạy cảm (token, secret, email, SĐT hoặc CCCD). Vui lòng xoá thông tin nhạy cảm trước khi lưu.",
  contract_not_approved: "Hợp đồng chưa được duyệt, không thể giao việc cho agent coding.",
  provider_mismatch: "Chỉ hỗ trợ chế độ API và đặt API key cho tài khoản provider Anthropic hoặc Google.",
  usage_mode_assisted: "Tài khoản provider đang ở chế độ Hỗ trợ (không cần API key). Đổi chế độ: liên hệ org_admin hoặc Platform Operator.",
  license_not_approved: "Tài khoản provider phải ở trạng thái giấy phép Đã duyệt trước khi đặt API key.",
  account_archived: "Tài khoản provider đã lưu trữ, không thể thay đổi.",
  invalid_api_key: "API key không hợp lệ (độ dài 16–512 ký tự ASCII in được, không chứa khoảng trắng).",
  evidence_consent_required: "Ticket chưa có chấp thuận gửi bằng chứng (evidence_consent).",
  invalid_sentry_event_id: "Ticket không có mã sentry_event_id hợp lệ trong evidence.",
  invalid_ticket_transition: "Không thể chuyển từ trạng thái hiện tại sang trạng thái được chọn.",
  severity_not_hotfix_eligible: "Chỉ gắn được hotfix khi SEV do người chốt mới nhất là SEV1 hoặc SEV2.",
  ticket_has_no_project: "Ticket chưa gắn với dự án nào, không thể gắn hotfix.",
  release_not_deployed: "Phiên bản này chưa có bản ghi deploy hợp lệ (hoặc thiếu digest).",
  ticket_not_a_bug: "Chỉ có thể xác nhận đã sửa cho ticket loại lỗi (bug).",
  provider_not_supported: "Nhà cung cấp bằng chứng này chưa được hỗ trợ.",
  org_budget_not_configured: "Tổ chức chưa được cấu hình ngân sách AI (org_budgets), không thể sinh bản nháp tài liệu.",
  provider_account_unavailable: "Tài khoản provider Anthropic không khả dụng hoặc chưa được duyệt.",
  provider_key_unavailable: "Chưa cấu hình API key Anthropic hợp lệ cho tổ chức.",
  model_refused: "Model AI đã từ chối sinh nội dung cho yêu cầu này.",
  max_tokens_exceeded: "Đầu ra vượt quá giới hạn max_tokens khi sinh bản nháp.",
  invalid_model_output: "Đầu ra từ model AI không đúng định dạng yêu cầu.",
  release_manifest_required:
    "Chưa có release manifest nào được đăng ký cho phiên bản và target SHA này trong dự án. Hãy kiểm tra lại hai giá trị hoặc nhờ người vận hành đăng ký manifest trước.",
  release_manifest_mismatch: "Phiên bản hoặc target SHA không khớp với release manifest đã chọn.",
  release_manifest_no_pull_requests:
    "Release manifest này không có danh sách pull request hợp lệ nên không thể sinh bản nháp.",
  release_manifest_prs_not_synced:
    "Chưa có pull request đã merge nào của release này trong dữ liệu đồng bộ. Hãy kiểm tra repository đã liên kết với dự án và đồng bộ GitHub rồi thử lại.",
  invalid_pr_url: "URL Pull Request không hợp lệ. Vui lòng nhập đúng định dạng https://github.com/<owner>/<repo>/pull/<số>.",
  project_repo_not_linked: "Dự án chưa liên kết repository GitHub nào nên không thể xác minh PR. Hãy liên kết repository trong mục GitHub của dự án rồi thử lại.",
  pr_repo_mismatch: "Pull Request không thuộc repository đã liên kết với dự án này. Hãy kiểm tra lại URL PR hoặc liên kết đúng repository trong mục GitHub của dự án.",
};

const NOT_FOUND: Record<string, string> = {
  project_not_found: "Không tìm thấy dự án hoặc dự án đã bị lưu trữ. Hãy kiểm tra lại đường dẫn hoặc quay lại danh sách dự án.",
  task_not_found: "Không tìm thấy task trong dự án này. Hãy quay lại danh sách task của dự án để kiểm tra.",
  run_not_found: "Không tìm thấy lượt chạy. Hãy quay lại danh sách lượt chạy của task để kiểm tra.",
};

const FORBIDDEN: Record<string, string> = {
  docs_draft_self_review: "Bạn là tác giả của tài liệu này nên không được tự rà soát. Hãy nhờ người khác.",
  docs_draft_self_publish: "Bạn là tác giả của tài liệu này nên không được tự xuất bản. Hãy nhờ org_admin khác.",
};

export function apiErrorMessage(status: number, body: unknown): string {
  const b = (typeof body === "object" && body !== null ? body : {}) as {
    message?: unknown;
    reason?: unknown;
    missing?: unknown[];
    blocked?: unknown[];
    issues?: Array<{ path?: unknown; message?: unknown; problem?: unknown; missing?: unknown[] }>;
  };
  if (
    status === 409 &&
    b.message === "docs_publish_blocked" &&
    Array.isArray(b.blocked) &&
    b.blocked.includes("version_not_deployed")
  ) {
    return "Chưa thể xuất bản: hệ thống chưa có bằng chứng bản phát hành này đã được triển khai lên production.";
  }
  if (status === 422 && Array.isArray(b.issues) && b.issues.some((i) => i?.problem === "secret_like")) {
    return "Giá trị vừa nhập trông giống một secret thật. Không dán secret vào đây — đặt secret trên máy worker rồi nhập tham chiếu (env:AIDEV_SECRET_… hoặc file:/run/secrets/…).";
  }
  if (status === 422 && typeof b.message === "string" && Object.prototype.hasOwnProperty.call(SPECIFIC_422, b.message)) {
    if (b.message === "agent_capability_mismatch" && Array.isArray(b.missing) && b.missing.length > 0) {
      return `Agent không có đủ năng lực yêu cầu cho task (thiếu: ${b.missing.join(", ")}).`;
    }
    return SPECIFIC_422[b.message]!;
  }
  if (status === 422 && Array.isArray(b.issues)) {
    const specific = b.issues.find((i) => typeof i?.message === "string" && Object.prototype.hasOwnProperty.call(SPECIFIC_422, i.message));
    if (specific && typeof specific.message === "string") return SPECIFIC_422[specific.message]!;
    return b.issues.map((i) => `${String(i.path ?? "")}: ${String(i.message ?? "")}`).join("; ");
  }
  if ((status === 409 || status === 429) && typeof b.message === "string" && Object.prototype.hasOwnProperty.call(CONFLICTS, b.message)) return CONFLICTS[b.message]!;
  if (status === 502 && typeof b.message === "string" && Object.prototype.hasOwnProperty.call(UPSTREAM_502, b.message)) return UPSTREAM_502[b.message]!;
  if (status === 502) return "Lỗi kết nối tới GitHub API. Vui lòng thử lại sau.";
  if (status === 429) return "Hàng đợi đã đầy hoặc có quá nhiều yêu cầu. Vui lòng thử lại sau.";
  if (status === 403 && typeof b.message === "string" && b.message === "fresh_login_required") {
    return "Để thêm passkey đầu tiên, vui lòng đăng xuất rồi đăng nhập lại (phiên đăng nhập phải mới trong vòng 15 phút).";
  }
  if (status === 403 && typeof b.message === "string" && b.message === "step_up_required") {
    return "Cần xác thực lại bằng passkey trước khi thực hiện thao tác này.";
  }
  if (
    status === 403 &&
    (b.message === "support_answer_disabled" ||
      (b.reason === "flag_disabled" && b.message !== "docs_draft_disabled"))
  ) {
    return "Tính năng gợi ý trả lời từ tài liệu bằng AI đang tắt trên máy chủ (SUPPORT_ANSWER_ENABLED=false).";
  }
  if (
    status === 403 &&
    (b.reason === "flag_disabled" || b.message === "docs_draft_disabled")
  ) {
    return "Tính năng sinh bản nháp tài liệu bằng AI đang tắt trên máy chủ (DOCS_DRAFT_ENABLED=false).";
  }
  if (status === 403 && b.message === "provider_usage_mode_assisted") {
    return "Tài khoản Anthropic của tổ chức đang ở chế độ Hỗ trợ (assisted), không thể gọi API sinh bản nháp tự động.";
  }
  if (status === 503 && typeof b.message === "string" && b.message === "passkey_unavailable") {
    return "Xác thực passkey chưa được cấu hình trên máy chủ.";
  }
  if (status === 503 && typeof b.message === "string" && b.message === "secret_store_unavailable") {
    return "Máy chủ chưa cấu hình khoá mã hoá (KEK); liên hệ Platform Operator.";
  }
  if (status === 503 && typeof b.message === "string" && b.message === "connector_secret_unavailable") {
    return "Không đọc được secret của connector trên máy chủ (kiểm tra secret_ref).";
  }
  if (status === 503 && typeof b.message === "string" && b.message === "model_pricing_missing") {
    return "Chưa cấu hình đơn giá cho model sinh bản nháp trên máy chủ (model_pricing_missing).";
  }
  if (status === 503 && typeof b.message === "string" && b.message === "docs_draft_client_error") {
    return "Lỗi kết nối tới Claude API khi sinh bản nháp. Vui lòng thử lại sau.";
  }
  if (status === 503 && typeof b.message === "string" && b.message === "support_answer_client_error") {
    return "Lỗi kết nối tới Claude API khi soạn gợi ý trả lời. Vui lòng thử lại sau.";
  }
  if (status === 503 && typeof b.message === "string" && b.message === "support_answer_budget_not_configured") {
    return "Máy chủ chưa cấu hình trần ngân sách hằng tháng cho tính năng gợi ý trả lời (SUPPORT_ANSWER_MONTHLY_BUDGET_USD).";
  }
  if (status === 400 && typeof b.message === "string") {
    if (b.message === "invalid_or_expired_challenge") return "Phiên xác thực passkey đã hết hạn hoặc đã được dùng. Vui lòng thử lại.";
    if (b.message === "passkey_verification_failed") return "Xác thực passkey không thành công. Vui lòng thử lại.";
  }
  if (status === 403 && typeof b.message === "string" && Object.prototype.hasOwnProperty.call(FORBIDDEN, b.message)) {
    return FORBIDDEN[b.message]!;
  }
  if (status === 403) return "Bạn không có quyền thực hiện thao tác này.";
  if (status === 401) return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  if (status === 404 && typeof b.message === "string" && Object.prototype.hasOwnProperty.call(NOT_FOUND, b.message)) {
    return NOT_FOUND[b.message]!;
  }
  if (status === 404) return "Không tìm thấy.";
  return "Có lỗi xảy ra. Vui lòng thử lại.";
}

export async function sendJson<T = unknown>(
  method: "POST" | "PATCH" | "DELETE" | "PUT",
  url: string,
  body?: unknown,
): Promise<
  | { ok: true; data: T }
  | { ok: false; status: number; code?: string; error: string; issues?: Array<{ path?: string; message?: string }> }
> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  if (res.ok) {
    const data = (await res.json().catch(() => null)) as T;
    return { ok: true, data };
  }
  const errBody = await res.json().catch(() => null);
  const code =
    errBody && typeof errBody === "object" && typeof (errBody as { message?: unknown }).message === "string"
      ? (errBody as { message: string }).message
      : undefined;
  const issues =
    errBody && typeof errBody === "object" && Array.isArray((errBody as { issues?: unknown }).issues)
      ? ((errBody as { issues: Array<{ path?: string; message?: string }> }).issues)
      : undefined;
  return { ok: false, status: res.status, code, error: apiErrorMessage(res.status, errBody), issues };
}
