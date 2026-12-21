export interface GuideStep {
  order: number;
  id: string;
  title: string;
  action: string;
  why: string;
  href: string;
  actionLabel: string;
}

export interface GuideGlossaryItem {
  term: string;
  definition: string;
}

export interface GuideFaqItem {
  id: string;
  question: string;
  answer: string;
}

export const GUIDE_STEPS: readonly GuideStep[] = [
  {
    order: 1,
    id: "project",
    title: "Tạo dự án",
    action: "Mở trang Dự án, nhập tên và slug để tạo không gian làm việc cho sản phẩm của bạn.",
    why: "Mọi task, repo GitHub, hợp đồng và lượt chạy đều được gom theo từng dự án để dễ theo dõi và phân quyền.",
    href: "/projects",
    actionLabel: "Đi tới Dự án",
  },
  {
    order: 2,
    id: "github",
    title: "Gắn repo GitHub",
    action:
      "Mở dự án vừa tạo, vào tab GitHub rồi dùng khối Gắn repo để chọn repository. Nếu đã cấp quyền GitHub App trên GitHub mà chưa thấy repo, bấm nút Đồng bộ từ GitHub.",
    why: "Worker code thật cần biết repository đích để đọc mã nguồn và tạo nhánh làm việc cho từng task.",
    href: "/projects",
    actionLabel: "Mở danh sách Dự án",
  },
  {
    order: 3,
    id: "task-template",
    title: "Tạo task từ mẫu",
    action:
      "Vào tab Task của dự án và chọn mẫu phù hợp như Sửa lỗi, Tính năng nhỏ hoặc Tính năng lớn (có sẵn câu hỏi gợi ý về phân quyền, dữ liệu cá nhân, migration, test và hiệu năng).",
    why: "Dùng mẫu giúp không bỏ sót thông tin quan trọng; với Tính năng lớn, bạn nên tách nhỏ nếu phạm vi quá rộng.",
    href: "/projects",
    actionLabel: "Chọn Dự án để tạo Task",
  },
  {
    order: 4,
    id: "contract",
    title: "Viết hợp đồng task tốt",
    action:
      "Soạn hợp đồng với tiêu chí nghiệm thu (AC) cụ thể (ít nhất 3 AC, thay các câu mẫu chung bằng điều kiện kiểm chứng được), liệt kê rõ file được phép sửa và thêm lệnh test (ví dụ pnpm test).",
    why: "Hệ thống sẽ hiện cảnh báo vàng nếu thiếu giới hạn file, ít hơn 3 AC, AC trùng câu mẫu, thiếu lệnh test hoặc có dấu hiệu thu thập dữ liệu cá nhân mà chưa ghi rõ lưu trữ/quyền truy cập.",
    href: "/projects",
    actionLabel: "Mở Dự án để soạn Hợp đồng",
  },
  {
    order: 5,
    id: "approve-contract",
    title: "Duyệt hợp đồng",
    action:
      "Vào tab Hợp đồng của dự án, lọc theo Chờ duyệt, Đã đổi sau khi duyệt, Đã duyệt hoặc Chưa có hợp đồng; kiểm tra các cảnh báo vàng (nếu có) rồi bấm Duyệt cho từng hợp đồng.",
    why: "Chỉ hợp đồng đã duyệt (và chưa bị sửa đổi sau khi duyệt) mới đủ điều kiện để giao task cho worker code thật.",
    href: "/projects",
    actionLabel: "Đi tới Dự án duyệt Hợp đồng",
  },
  {
    order: 6,
    id: "dispatch-worker",
    title: "Chuẩn bị agent, worker và giao việc",
    action:
      "Đảm bảo đã có agent và worker đang kết nối (tại trang Agent và Worker), sau đó mở chi tiết task để giao việc cho worker thực thi.",
    why: "Worker là tiến trình chạy thực tế; phải có worker sẵn sàng và hợp đồng hợp lệ thì nút Giao việc mới mở.",
    href: "/workers",
    actionLabel: "Đi tới Worker",
  },
  {
    order: 7,
    id: "run-patch",
    title: "Xem lượt chạy và patch đề xuất",
    action:
      "Mở trang Lượt chạy để theo dõi trạng thái, log chi tiết và xem phần Patch agent đề xuất; dùng nút Sao chép patch hoặc Tải file .patch để kiểm tra và áp dụng thử.",
    why: "Bạn luôn kiểm soát thay đổi trước khi áp dụng hoặc duyệt release, hạn chế rủi ro sửa nhầm mã nguồn.",
    href: "/runs",
    actionLabel: "Xem Lượt chạy",
  },
];

export const GUIDE_SUPPORT_STEPS: readonly GuideStep[] = [
  {
    order: 1,
    id: "support-product-config",
    title: "Cấu hình sản phẩm hỗ trợ, môi trường và release",
    action:
      "Mở trang Hỗ trợ khách hàng, chọn dự án trong mục Dự án chưa có sản phẩm hỗ trợ để Tạo sản phẩm hỗ trợ; sau đó dùng Thêm môi trường (nhập Allowed origins và tham chiếu secret dạng env: hoặc file:) và Đăng ký release cho từng môi trường (Phiên bản semver, Commit SHA, Thời điểm deploy).",
    why: "Mỗi sản phẩm và môi trường cần tách riêng cấu hình xác thực, nguồn gốc được phép gọi và danh sách release đã triển khai để tra cứu đúng phiên bản.",
    href: "/support",
    actionLabel: "Mở Hỗ trợ khách hàng",
  },
  {
    order: 2,
    id: "support-kb",
    title: "Soạn và duyệt tài liệu KB",
    action:
      "Mở sản phẩm hỗ trợ, chuyển sang tab Tài liệu KB, điền biểu mẫu Tạo bản nháp mới rồi bấm Tạo bản nháp. Sau khi kiểm tra nội dung (không chứa token, email, SĐT hoặc CCCD), bấm Duyệt để đưa tài liệu sang trạng thái Đã duyệt (approved) và dùng khối Xem trước tra cứu KB để kiểm tra kết quả.",
    why: "Chỉ các tài liệu KB đã duyệt mới xuất hiện trong tra cứu hỗ trợ và được đối chiếu đúng theo phạm vi phiên bản phát hành.",
    href: "/support",
    actionLabel: "Đi tới Tài liệu KB",
  },
  {
    order: 3,
    id: "support-tickets",
    title: "Xem danh sách và chi tiết ticket",
    action:
      "Vào tab Ticket của sản phẩm (cần quyền đọc ticket), lọc theo trạng thái Mở (open), Đã phân loại (triaged) hoặc Đã đóng (closed), rồi mở từng ticket để xem Thông tin ticket, Mô tả và Evidence (JSON đã che PII).",
    why: "Giúp người quản trị CSKH nắm đầy đủ bối cảnh lỗi, môi trường, phiên bản phát hành và dữ liệu đã được che thông tin cá nhân trước khi đánh giá.",
    href: "/support",
    actionLabel: "Xem Ticket hỗ trợ",
  },
  {
    order: 4,
    id: "support-triage-sev",
    title: "Đọc gợi ý phân loại và người chốt mức SEV",
    action:
      "Trong chi tiết ticket, xem khối Gợi ý (chỉ tham khảo, cần người xác nhận) gồm Phân loại (Triage) và Mức độ (SEV) & SLA gợi ý. Sau đó người có quyền (org_admin hoặc maintainer) tự chọn SEV chốt, nhập Lý do (tối thiểu 10 ký tự) và bấm Lưu quyết định SEV.",
    why: "Hệ thống chỉ đưa ra gợi ý tham khảo, còn con người quyết định mức SEV cuối cùng (với ticket bảo mật chỉ được chọn SEV1 hoặc SEV2).",
    href: "/support",
    actionLabel: "Kiểm tra gợi ý và chốt SEV",
  },
  {
    order: 5,
    id: "support-ticket-task",
    title: "Xác nhận tạo task kỹ thuật từ ticket (nếu cần)",
    action:
      "Với ticket không thuộc nhóm bảo mật, rà soát khối Bản nháp task kỹ thuật, chỉnh sửa tiêu đề hoặc nội dung nếu cần, đánh dấu ô Tôi đã đọc và xác nhận tạo task rồi bấm Tạo task để liên kết sang dự án.",
    why: "Đảm bảo việc chuyển ticket thành task kỹ thuật luôn có bước con người kiểm tra và xác nhận rõ ràng; riêng ticket bảo mật phải xử lý thủ công.",
    href: "/support",
    actionLabel: "Mở Ticket để tạo Task",
  },
  {
    order: 6,
    id: "support-status-feedback",
    title: "Kiểm tra, sao chép hoặc gửi phản hồi vào widget",
    action:
      "Xem khối Bản nháp phản hồi cho người dùng (có cảnh báo Bản nháp — cần người kiểm tra trước khi gửi. Hệ thống không tự gửi.), chọn Ngôn ngữ (Tiếng Việt (vi) hoặc English (en)), rồi bấm Sao chép để trực tiếp gửi cho khách hàng hoặc bấm Gửi vào widget và bấm Xác nhận gửi. Lưu ý: nút Gửi vào widget chỉ có tác dụng khi gateway CSKH được bật (hiện production đang tắt mặc định SUPPORT_GATEWAY_ENABLED) và bản nháp không bị chặn.",
    why: "Nội dung do hệ thống tạo chỉ là bản nháp tham khảo; con người luôn chịu trách nhiệm kiểm chứng thông tin và trực tiếp gửi qua kênh hỗ trợ hoặc xác nhận hiển thị trong widget khi gateway bật.",
    href: "/support",
    actionLabel: "Xem Bản nháp phản hồi",
  },
  {
    order: 7,
    id: "support-duplicates",
    title: "Đánh dấu ticket trùng",
    action:
      "Trong chi tiết ticket, xem mục Ticket có thể trùng. Nếu xác định trùng lặp, bấm Đánh dấu trùng với ticket này rồi bấm Xác nhận; khi cần huỷ liên kết, bấm Gỡ đánh dấu rồi bấm Xác nhận.",
    why: "Giúp đối chiếu các yêu cầu lặp lại mà vẫn giữ nguyên trạng thái xử lý theo quy tắc Đánh dấu trùng không đóng hay gộp ticket.",
    href: "/support",
    actionLabel: "Kiểm tra Ticket trùng",
  },
  {
    order: 8,
    id: "support-kb-proposals",
    title: "Đề xuất sửa KB và duyệt bốn mắt",
    action:
      "Trong chi tiết ticket, mở khối Đề xuất sửa KB từ ticket bằng nút Đề xuất sửa KB, chọn tài liệu KB, loại phản hồi rồi bấm Gửi đề xuất sửa KB. Sau đó vào tab Đề xuất sửa KB (/support/<slug>/kb/proposals) để org_admin khác người tạo bấm Duyệt đề xuất hoặc Từ chối rồi bấm Xác nhận; khi được duyệt, người phụ trách vẫn cần tự soạn revision mới ở tab Tài liệu KB.",
    why: "Tuân thủ nguyên tắc bốn mắt (người tạo không thể tự duyệt hoặc tự từ chối đề xuất của chính mình) và đảm bảo duyệt đề xuất không tự sửa tài liệu KB.",
    href: "/support",
    actionLabel: "Mở Đề xuất sửa KB",
  },
];

export const GUIDE_GLOSSARY: readonly GuideGlossaryItem[] = [
  {
    term: "Dự án",
    definition:
      "Không gian gom nhóm mã nguồn, repository GitHub, danh sách task và lịch sử thực thi của một sản phẩm.",
  },
  {
    term: "Task",
    definition:
      "Một đầu việc cụ thể cần hoàn thành (ví dụ sửa lỗi hoặc thêm tính năng nhỏ), đi qua các trạng thái từ Cần làm tới Hoàn thành.",
  },
  {
    term: "Hợp đồng task",
    definition:
      "Bản mô tả ràng buộc của task gồm mục tiêu, tiêu chí nghiệm thu và danh sách file được phép sửa để agent không đi quá phạm vi.",
  },
  {
    term: "Agent",
    definition:
      "Hồ sơ nhân sự AI có vai trò, chỉ dẫn riêng và gắn với một tài khoản provider để thực hiện task được giao.",
  },
  {
    term: "Tài khoản provider",
    definition:
      "Cấu hình kết nối tới nhà cung cấp mô hình AI (API key hoặc giấy phép đã được duyệt) dùng cho các agent trong tổ chức.",
  },
  {
    term: "Worker (mock / remote_coding)",
    definition:
      "Tiến trình chạy việc: worker mock dùng để thử nghiệm nhanh không sửa repo thật, còn worker remote_coding chạy trên máy ngoài để sửa mã nguồn thật.",
  },
  {
    term: "Lượt chạy",
    definition:
      "Một lần worker nhận task và thực thi từ đầu đến cuối, lưu lại trạng thái, thời gian và log để bạn kiểm tra.",
  },
  {
    term: "Duyệt release",
    definition:
      "Bước kiểm tra cuối cùng do con người thực hiện để xác nhận kết quả đạt yêu cầu trước khi phát hành.",
  },
  {
    term: "Hợp đồng đã đổi sau khi duyệt",
    definition:
      "Trạng thái hợp đồng bị chỉnh sửa sau lần duyệt trước đó (hiển thị nhãn Đã đổi sau khi duyệt trong tab Hợp đồng); cần xem lại thay đổi và bấm Duyệt lại trước khi giao việc.",
  },
  {
    term: "Patch đề xuất",
    definition:
      "Phần Patch agent đề xuất trên trang chi tiết Lượt chạy, chứa diff thay đổi do agent tạo kèm nút Sao chép patch và Tải file .patch để người dùng kiểm tra và áp dụng thủ công.",
  },
  {
    term: "Đồng bộ từ GitHub",
    definition:
      "Nút trong tab GitHub của dự án giúp cập nhật lại danh sách repository từ GitHub App khi bạn đã cấp quyền repo trên GitHub nhưng repo chưa hiện ở khối Gắn repo.",
  },
  {
    term: "SEV1–SEV4",
    definition:
      "4 mức độ nghiêm trọng của ticket hỗ trợ do con người chốt từ gợi ý của hệ thống. Mục tiêu SLA mặc định (phản hồi đầu / cập nhật định kỳ): SEV1 (15 phút / 30 phút), SEV2 (60 phút / 120 phút), SEV3 (240 phút / 1440 phút), SEV4 (1440 phút / 4320 phút). SEV1 và SEV2 có thể được xem xét trình quy trình hotfix với phê duyệt riêng của Owner; SEV3 và SEV4 đi theo release train.",
  },
  {
    term: "KB",
    definition:
      "Kho tài liệu hỗ trợ (Knowledge Base) gắn theo từng sản phẩm và phạm vi phiên bản phát hành trong tab Tài liệu KB. Chỉ các bản Đã duyệt (approved) mới được trả về khi tra cứu; bản nháp (draft) và bản đã lưu trữ (archived) không được sử dụng.",
  },
  {
    term: "Ticket",
    definition:
      "Yêu cầu hỗ trợ từ khách hàng (loại bug, question hoặc feature) gắn với môi trường và phiên bản phát hành cụ thể. Nội dung mô tả và evidence được che PII tự động trước khi lưu, còn mã tenant và mã người dùng cuối được rút gọn khi hiển thị.",
  },
  {
    term: "Bản nháp phản hồi",
    definition:
      "Nội dung gợi ý trả lời trạng thái ticket (hỗ trợ tiếng Việt và tiếng Anh) ở khối Bản nháp phản hồi cho người dùng. Đây chỉ là bản nháp: hệ thống không tự gửi ra ngoài, con người phải kiểm tra rồi bấm Sao chép để tự gửi hoặc bấm Gửi vào widget sau khi Xác nhận gửi (khi gateway bật).",
  },
  {
    term: "Ticket trùng",
    definition:
      "Liên kết tham chiếu do con người xác nhận trong mục Ticket có thể trùng (nút Đánh dấu trùng với ticket này / Gỡ đánh dấu). Đánh dấu trùng không đóng hay gộp ticket.",
  },
  {
    term: "Đề xuất sửa KB",
    definition:
      "Yêu cầu cập nhật tài liệu KB được tạo từ chi tiết ticket (nút Đề xuất sửa KB) và theo dõi tại tab Đề xuất sửa KB. Chỉ org_admin khác người tạo được bấm Duyệt đề xuất hoặc Từ chối; duyệt đề xuất không tự sửa tài liệu KB.",
  },
  {
    term: "Nguyên tắc bốn mắt",
    definition:
      "Quy tắc tách người tạo và người phê duyệt: người tạo đề xuất sửa KB không thể tự duyệt hoặc tự từ chối đề xuất của chính mình (chỉ org_admin khác người tạo mới có quyền xử lý).",
  },
];

export const GUIDE_FAQS: readonly GuideFaqItem[] = [
  {
    id: "dispatch-locked",
    question: "Vì sao nút Giao việc bị khoá?",
    answer:
      "Nút Giao việc sẽ bị khoá nếu chưa có worker sẵn sàng, task không ở trạng thái Cần làm hoặc Đang làm, hoặc bạn đang dùng worker code thật nhưng task chưa có hợp đồng hợp lệ.",
  },
  {
    id: "allowed-files",
    question: "Agent sửa được file nào?",
    answer:
      "Agent chỉ được phép chỉnh sửa các file có sẵn khớp với mục File được phép sửa trong hợp đồng task; hệ thống không cho phép tự ý tạo mới hoặc xoá file ngoài phạm vi đó.",
  },
  {
    id: "run-failed",
    question: "Lượt chạy thất bại thì làm gì?",
    answer:
      "Hãy mở trang chi tiết Lượt chạy để xem lý do lỗi và log thực thi, sau đó cập nhật lại mô tả hoặc hợp đồng task cho rõ ràng hơn rồi giao lại cho worker.",
  },
  {
    id: "auto-merge-deploy",
    question: "Agent có tự merge hoặc deploy không?",
    answer:
      "Không. Agent chỉ tạo đề xuất thay đổi trong phạm vi task; con người luôn là người review kết quả và thực hiện bước duyệt release.",
  },
  {
    id: "github-sync-missing-repo",
    question: "Đã cấp quyền GitHub App cho repo mà không thấy repo để gắn?",
    answer:
      "Vào tab GitHub của dự án và bấm nút Đồng bộ từ GitHub (thao tác này cần quyền quản trị tổ chức). Nếu hệ thống báo GitHub App chưa được cấu hình, hãy liên hệ người vận hành để kiểm tra cấu hình.",
  },
  {
    id: "good-acceptance-criteria",
    question: "Viết tiêu chí nghiệm thu thế nào cho đủ?",
    answer:
      "Hãy viết tiêu chí cụ thể, kiểm chứng được thay vì câu chung chung. Ví dụ với tính năng thêm bộ lọc ngày cho báo cáo — SAI: \"Bộ lọc hoạt động tốt\". ĐÚNG: \"Chọn khoảng ngày hợp lệ lọc đúng dữ liệu theo ngày tạo; ngày bắt đầu lớn hơn ngày kết thúc hiển thị lỗi rõ ràng; người dùng chưa đăng nhập nhận mã 401; có test tự động cho cả trường hợp hợp lệ và lỗi\".",
  },
  {
    id: "personal-data-contract",
    question: "Tính năng có thu thập dữ liệu cá nhân thì cần ghi gì trong hợp đồng?",
    answer:
      "Cần ghi rõ loại dữ liệu thu thập, thời gian lưu trữ, ai được quyền xem và có cần người dùng đồng ý trước hay không. Phần yêu cầu pháp lý liên quan phải do người phụ trách xác nhận trước khi duyệt hợp đồng.",
  },
  {
    id: "contract-reapproval-on-edit",
    question: "Vì sao hợp đồng đã duyệt lại về Chờ duyệt?",
    answer:
      "Sửa nội dung hợp đồng sẽ tự huỷ duyệt để đảm bảo agent chỉ chạy đúng bản đã được người duyệt; hãy duyệt lại ở tab Hợp đồng.",
  },
  {
    id: "support-ai-auto-reply",
    question: "AI có tự trả lời khách không?",
    answer:
      "Không. Hệ thống chỉ tạo bản nháp gợi ý trong khối Bản nháp phản hồi cho người dùng kèm cảnh báo cần kiểm tra trước khi gửi. Con người luôn phải rà soát, sao chép và trực tiếp gửi phản hồi cho khách hàng.",
  },
  {
    id: "support-who-decides-sev",
    question: "Ai có quyền chốt mức SEV?",
    answer:
      "Thành viên có vai trò org_admin hoặc maintainer (có quyền xem ticket và task:write) mới chốt được mức SEV ở biểu mẫu Lưu quyết định SEV kèm lý do tối thiểu 10 ký tự. Gợi ý của hệ thống chỉ mang tính tham khảo; với ticket bảo mật, chỉ được chọn SEV1 hoặc SEV2.",
  },
  {
    id: "support-security-ticket-task",
    question: "Vì sao ticket bảo mật không tạo được task trực tiếp?",
    answer:
      "Ticket thuộc nhóm bảo mật yêu cầu con người xử lý thủ công theo quy trình riêng, nên giao diện chi tiết ticket không hiển thị bản nháp tạo task kỹ thuật tự động.",
  },
  {
    id: "support-kb-proposal-self-review",
    question: "Vì sao tôi không duyệt được đề xuất KB của mình?",
    answer:
      "Hệ thống áp dụng nguyên tắc bốn mắt nên không thể tự duyệt hoặc tự từ chối đề xuất của chính mình. Chỉ org_admin khác người tạo mới được bấm Duyệt đề xuất hoặc Từ chối tại tab Đề xuất sửa KB (và đề xuất đã stale do tài liệu KB có phiên bản mới hơn cũng không thể duyệt).",
  },
  {
    id: "support-widget-send-email",
    question: "Gửi vào widget có gửi email không?",
    answer:
      "Không. Nút Gửi vào widget (sau khi bấm Xác nhận gửi) chỉ hiển thị tin nhắn trạng thái trong widget hỗ trợ khi gateway CSKH bật (hiện production đang tắt mặc định SUPPORT_GATEWAY_ENABLED). Hệ thống không gửi email; nếu cần phản hồi qua email, hãy bấm Sao chép và tự gửi.",
  },
];
