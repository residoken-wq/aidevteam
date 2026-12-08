import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import {
  DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE,
  extractErrorCodes,
  findDuplicateCandidates,
  FindDuplicateCandidatesInputSchema,
  FindDuplicateCandidatesOutputSchema,
  groupDuplicateClusters,
  GroupDuplicateClustersOutputSchema,
  normalizeDuplicateText,
  SUPPORT_DUPLICATE_MAX_CANDIDATES,
  SUPPORT_DUPLICATE_MAX_TICKETS,
  tokenizeDuplicateText,
} from "./support-duplicates";

const BASE_TIME = "2026-12-01T08:00:00.000Z";

function makeTicket(
  overrides: Partial<{
    id: string;
    product: string;
    title: string;
    description: string;
    kind: "bug" | "question" | "feature" | "security";
    triage_category: "faq" | "user_error" | "bug" | "feature_request" | "security" | "unknown";
    release_version: string | null;
    status: "open" | "triaged" | "closed";
    created_at: string;
  }> = {},
) {
  return {
    id: overrides.id ?? "ticket-001",
    product: overrides.product ?? "product-alpha",
    title: overrides.title ?? "Không lưu được hóa đơn bán hàng",
    description:
      overrides.description ?? "Học viên Test 01 bấm nút lưu hóa đơn nhưng hệ thống không lưu được.",
    kind: overrides.kind ?? ("bug" as const),
    ...(overrides.triage_category !== undefined
      ? { triage_category: overrides.triage_category }
      : {}),
    ...(overrides.release_version !== undefined
      ? { release_version: overrides.release_version }
      : {}),
    status: overrides.status ?? ("open" as const),
    created_at: overrides.created_at ?? BASE_TIME,
  };
}

describe("support-duplicates detection and clustering (P8-07A)", () => {
  describe("normalization, tokenization, and error code extraction", () => {
    it("normalizes lowercase, Vietnamese diacritics (including đ), special chars, and stopwords", () => {
      expect(normalizeDuplicateText("  ĐÂY LÀ: Lỗi của Học viên Test 01! (v2)  ")).toBe(
        "day la loi cua hoc vien test 01 v2",
      );
      const tokens = tokenizeDuplicateText("Và khi bấm nút lưu của hóa đơn trong hệ thống");
      expect(tokens).not.toContain("va");
      expect(tokens).not.toContain("khi");
      expect(tokens).not.toContain("cua");
      expect(tokens).not.toContain("trong");
      expect(tokens).toContain("hoa");
      expect(tokens).toContain("don");
    });

    it("extracts error codes E\\d+, HTTP 5xx, and ERR_[A-Z_]+ accurately", () => {
      const codes = extractErrorCodes(
        "Gặp lỗi e1042 kèm http 502 và err_db_timeout; không phải page1 hay test500.",
      );
      expect(codes).toEqual(["E1042", "ERR_DB_TIMEOUT", "HTTP 502"]);
    });
  });

  describe("findDuplicateCandidates matching rules", () => {
    it("matches Vietnamese with diacritics against without diacritics and mixed case", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "KHÔNG LƯU ĐƯỢC HÓA ĐƠN BÁN HÀNG",
          description: "Khi Học viên Test 01 bấm nút lưu hóa đơn thì màn hình báo lỗi không lưu được.",
          kind: "bug",
          release_version: "1.4.0",
        },
        candidates: [
          makeTicket({
            id: "cand-vi-unaccented",
            title: "khong luu duoc hoa don ban hang",
            description: "Khi hoc vien test 01 bam nut luu hoa don thi man hinh bao loi khong luu duoc",
            kind: "bug",
            release_version: "1.4.0",
            created_at: "2026-12-01T07:00:00.000Z",
          }),
        ],
      });

      expect(result.requiresHuman).toBe(true);
      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0]!.id).toBe("cand-vi-unaccented");
      expect(result.candidates[0]!.score).toBeGreaterThanOrEqual(0.95);
      expect(result.candidates[0]!.reasons).toEqual(
        expect.arrayContaining(["title_overlap", "description_overlap", "same_kind", "same_release"]),
      );
      expect(result.candidates[0]!.requiresHuman).toBe(true);
    });

    it("matches reordered words (đảo từ) across title and description", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Hóa đơn bán hàng không lưu được",
          description: "Hệ thống báo lỗi không lưu được khi bấm nút lưu hóa đơn",
          kind: "bug",
        },
        candidates: [
          makeTicket({
            id: "cand-reordered",
            title: "Không lưu được hóa đơn bán hàng",
            description: "Khi bấm nút lưu hóa đơn thì hệ thống báo lỗi không lưu được",
            kind: "bug",
          }),
        ],
      });

      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0]!.id).toBe("cand-reordered");
      expect(result.candidates[0]!.score).toBeGreaterThanOrEqual(DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE);
      expect(result.candidates[0]!.reasons).toContain("title_overlap");
      expect(result.candidates[0]!.reasons).toContain("description_overlap");
    });

    it("matches short 3-word reordered titles and descriptions", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Lỗi xuất PDF",
          description: "Xuất PDF không được",
          kind: "bug",
        },
        candidates: [
          makeTicket({
            id: "cand-short-reorder",
            title: "Xuất PDF lỗi",
            description: "Không xuất được PDF",
            kind: "bug",
          }),
        ],
      });

      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0]!.score).toBeGreaterThanOrEqual(DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE);
    });

    it("matches English duplicates with minor phrasing and case differences", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Cannot export monthly PDF report",
          description: "Export monthly PDF report button spins forever for user test01@example.com",
          kind: "bug",
        },
        candidates: [
          makeTicket({
            id: "cand-en",
            title: "CANNOT EXPORT MONTHLY PDF REPORT",
            description: "The export monthly pdf report button spins forever when clicked",
            kind: "bug",
          }),
        ],
      });

      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0]!.score).toBeGreaterThanOrEqual(DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE);
    });

    it("matches tickets sharing the same error code (E\\d+, HTTP 5xx, ERR_*) despite different wording", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Trang chủ không mở được buổi sáng",
          description: "Màn hình hiện mã ERR_GATEWAY_TIMEOUT kèm HTTP 502 và mã E1042",
          kind: "bug",
        },
        candidates: [
          makeTicket({
            id: "cand-same-err",
            title: "Sự cố kết nối máy chủ khi tải danh sách",
            description: "Ứng dụng bị treo và trả về E1042 / HTTP 502 (ERR_GATEWAY_TIMEOUT).",
            kind: "bug",
          }),
          makeTicket({
            id: "cand-diff-err",
            title: "Sự cố kết nối máy chủ khi tải danh sách",
            description: "Ứng dụng bị treo và trả về E9999 / HTTP 503 (ERR_DISK_FULL).",
            kind: "bug",
          }),
        ],
      });

      expect(result.candidates.map((c) => c.id)).toEqual(["cand-same-err"]);
      expect(result.candidates[0]!.reasons).toContain("same_error_code");
      expect(result.candidates[0]!.matchedErrorCodes).toEqual([
        "E1042",
        "ERR_GATEWAY_TIMEOUT",
        "HTTP 502",
      ]);
      expect(result.candidates[0]!.score).toBeGreaterThanOrEqual(DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE);
    });

    it("does not match unrelated tickets below threshold", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Đề xuất thêm chế độ giao diện tối",
          description: "Mong muốn bổ sung dark mode cho bảng điều khiển quản trị.",
          kind: "feature",
        },
        candidates: [
          makeTicket({
            id: "cand-unrelated",
            title: "Lỗi đồng bộ hóa đơn điện tử",
            description: "Không gửi được hóa đơn điện tử sang cơ quan thuế.",
            kind: "bug",
          }),
        ],
      });

      expect(result.candidates).toEqual([]);
      expect(result.stats.below_threshold).toBe(1);
    });
  });

  describe("product isolation and security suppression", () => {
    it("never matches candidates from a different product and records skipped_other_product", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Không lưu được hóa đơn bán hàng",
          description: "Hệ thống báo lỗi ERR_DB_TIMEOUT khi bấm nút lưu hóa đơn.",
          kind: "bug",
          release_version: "1.4.0",
        },
        candidates: [
          makeTicket({
            id: "cand-other-product",
            product: "product-beta",
            title: "Không lưu được hóa đơn bán hàng",
            description: "Hệ thống báo lỗi ERR_DB_TIMEOUT khi bấm nút lưu hóa đơn.",
            kind: "bug",
            release_version: "1.4.0",
          }),
          makeTicket({
            id: "cand-same-product",
            product: "product-alpha",
            title: "Không lưu được hóa đơn bán hàng",
            description: "Hệ thống báo lỗi ERR_DB_TIMEOUT khi bấm nút lưu hóa đơn.",
            kind: "bug",
            release_version: "1.4.0",
          }),
        ],
      });

      expect(result.candidates.map((c) => c.id)).toEqual(["cand-same-product"]);
      expect(result.stats.skipped_other_product).toBe(1);
      expect(result.stats.evaluated).toBe(1);
    });

    it("returns [] with security_never_grouped when target ticket has kind=security", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Lộ dữ liệu khách hàng trên trang báo cáo",
          description: "Tài khoản test01@example.com nhìn thấy dữ liệu của công ty khác.",
          kind: "security",
        },
        candidates: [
          makeTicket({
            id: "cand-1",
            title: "Lộ dữ liệu khách hàng trên trang báo cáo",
            description: "Tài khoản test02@example.com nhìn thấy dữ liệu của công ty khác.",
            kind: "bug",
          }),
        ],
      });

      expect(result.candidates).toEqual([]);
      expect(result.reasons).toEqual(["security_never_grouped"]);
      expect(result.requiresHuman).toBe(true);
    });

    it("returns [] with security_never_grouped when target ticket has triage_category=security", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Nghi vấn lộ token truy cập",
          description: "Phát hiện token trong log API.",
          kind: "bug",
          triage_category: "security",
        },
        candidates: [
          makeTicket({
            id: "cand-1",
            title: "Nghi vấn lộ token truy cập",
            description: "Phát hiện token trong log API.",
            kind: "bug",
          }),
        ],
      });

      expect(result.candidates).toEqual([]);
      expect(result.reasons).toEqual(["security_never_grouped"]);
    });

    it("never suggests a candidate whose kind or triage_category is security", () => {
      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Lỗi truy cập trang quản trị",
          description: "Không mở được trang quản trị báo cáo",
          kind: "bug",
        },
        candidates: [
          makeTicket({
            id: "cand-sec-kind",
            title: "Lỗi truy cập trang quản trị",
            description: "Không mở được trang quản trị báo cáo",
            kind: "security",
          }),
          makeTicket({
            id: "cand-sec-triage",
            title: "Lỗi truy cập trang quản trị",
            description: "Không mở được trang quản trị báo cáo",
            kind: "bug",
            triage_category: "security",
          }),
        ],
      });

      expect(result.candidates).toEqual([]);
      expect(result.stats.skipped_security).toBe(2);
    });

    it("skips self when target id matches a candidate id", () => {
      const result = findDuplicateCandidates({
        ticket: {
          id: "ticket-self",
          product: "product-alpha",
          title: "Không lưu được hóa đơn",
          description: "Bấm lưu không phản hồi.",
          kind: "bug",
        },
        candidates: [
          makeTicket({
            id: "ticket-self",
            title: "Không lưu được hóa đơn",
            description: "Bấm lưu không phản hồi.",
          }),
        ],
      });

      expect(result.candidates).toEqual([]);
      expect(result.stats.skipped_self).toBe(1);
    });
  });

  describe("limits, determinism, and sorting", () => {
    it("returns at most 10 candidates sorted by score descending then created_at/id ascending", () => {
      const candidates = Array.from({ length: 25 }, (_, i) =>
        makeTicket({
          id: `cand-${String(i + 1).padStart(2, "0")}`,
          title: "Không lưu được hóa đơn bán hàng",
          description: `Khi Học viên Test 01 bấm nút lưu hóa đơn thì màn hình báo lỗi không lưu được`,
          kind: "bug",
          release_version: i % 2 === 0 ? "1.4.0" : "1.3.0",
          created_at: `2026-12-01T08:${String(25 - i).padStart(2, "0")}:00.000Z`,
        }),
      );

      const result = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Không lưu được hóa đơn bán hàng",
          description: "Khi Học viên Test 01 bấm nút lưu hóa đơn thì màn hình báo lỗi không lưu được",
          kind: "bug",
          release_version: "1.4.0",
        },
        candidates,
      });

      expect(result.candidates).toHaveLength(SUPPORT_DUPLICATE_MAX_CANDIDATES);
      for (let i = 1; i < result.candidates.length; i++) {
        const prev = result.candidates[i - 1]!;
        const curr = result.candidates[i]!;
        expect(prev.score).toBeGreaterThanOrEqual(curr.score);
        if (prev.score === curr.score) {
          expect(Date.parse(prev.created_at)).toBeLessThanOrEqual(Date.parse(curr.created_at));
        }
      }
      expect(FindDuplicateCandidatesOutputSchema.safeParse(result).success).toBe(true);
    });

    it("is strictly deterministic across repeated invocations", () => {
      const input = {
        ticket: {
          product: "product-alpha",
          title: "Lỗi HTTP 502 khi xuất báo cáo",
          description: "Hệ thống báo HTTP 502 cho Học viên Test 01",
          kind: "bug" as const,
        },
        candidates: [
          makeTicket({
            id: "b-2",
            title: "Xuất báo cáo gặp HTTP 502",
            description: "Lỗi HTTP 502 xảy ra lúc tải tệp",
            created_at: "2026-12-01T08:00:00.000Z",
          }),
          makeTicket({
            id: "a-1",
            title: "Xuất báo cáo gặp HTTP 502",
            description: "Lỗi HTTP 502 xảy ra lúc tải tệp",
            created_at: "2026-12-01T08:00:00.000Z",
          }),
        ],
      };

      const first = findDuplicateCandidates(input);
      const second = findDuplicateCandidates(input);
      expect(first).toEqual(second);
      expect(first.candidates.map((c) => c.id)).toEqual(["a-1", "b-2"]);
    });

    it("respects custom min_score and limit options", () => {
      const candidates = [
        makeTicket({
          id: "c-1",
          title: "Lỗi xuất báo cáo PDF",
          description: "Không xuất được báo cáo PDF trên trang chủ",
          created_at: "2026-12-01T08:01:00.000Z",
        }),
        makeTicket({
          id: "c-2",
          title: "Lỗi xuất báo cáo PDF",
          description: "Không xuất được báo cáo PDF trên trang chủ",
          created_at: "2026-12-01T08:02:00.000Z",
        }),
      ];

      const limited = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Lỗi xuất báo cáo PDF",
          description: "Không xuất được báo cáo PDF trên trang chủ",
          kind: "bug",
        },
        candidates,
        limit: 1,
      });
      expect(limited.candidates).toHaveLength(1);
      expect(limited.candidates[0]!.id).toBe("c-1");

      const strictThreshold = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Lỗi xuất báo cáo PDF",
          description: "Không xuất được báo cáo PDF trên trang thống kê",
          kind: "bug",
        },
        candidates,
        min_score: 0.99,
      });
      expect(strictThreshold.candidates).toEqual([]);
    });
  });

  describe("groupDuplicateClusters (union-find)", () => {
    it("clusters transitive duplicates via union-find with oldest ticket as canonicalId", () => {
      const tickets = [
        makeTicket({
          id: "t-newest",
          title: "Không xuất được báo cáo PDF theo tháng",
          description: "Xuất báo cáo PDF bị lỗi ERR_PDF_RENDER trên trang thống kê",
          created_at: "2026-12-03T10:00:00.000Z",
        }),
        makeTicket({
          id: "t-oldest",
          title: "Lỗi xuất báo cáo PDF theo tháng",
          description: "Bấm xuất PDF theo tháng không tải được tệp báo cáo",
          created_at: "2026-12-01T08:00:00.000Z",
        }),
        makeTicket({
          id: "t-bridge",
          title: "Không xuất được báo cáo PDF theo tháng",
          description: "Bấm xuất PDF theo tháng bị lỗi ERR_PDF_RENDER không tải được tệp",
          created_at: "2026-12-02T09:00:00.000Z",
        }),
        makeTicket({
          id: "t-unique",
          title: "Đề xuất thêm ngôn ngữ tiếng Nhật",
          description: "Mong muốn giao diện có tùy chọn ngôn ngữ tiếng Nhật cho học viên.",
          kind: "feature",
          created_at: "2026-12-01T07:00:00.000Z",
        }),
      ];

      const grouped = groupDuplicateClusters(tickets);
      expect(GroupDuplicateClustersOutputSchema.safeParse(grouped).success).toBe(true);
      expect(grouped.requiresHuman).toBe(true);
      expect(grouped.clusters).toHaveLength(1);
      expect(grouped.clusters[0]!.canonicalId).toBe("t-oldest");
      expect(grouped.clusters[0]!.ticketIds).toEqual(["t-oldest", "t-bridge", "t-newest"]);
      expect(grouped.clusters[0]!.requiresHuman).toBe(true);
      expect(grouped.singletonIds).toEqual(["t-unique"]);
    });

    it("breaks canonicalId ties deterministically by id when created_at is equal", () => {
      const tickets = [
        makeTicket({
          id: "t-z",
          title: "Lỗi đăng nhập tài khoản học viên",
          description: "Học viên Test 01 không đăng nhập được với lỗi E1001",
          created_at: BASE_TIME,
        }),
        makeTicket({
          id: "t-a",
          title: "Lỗi đăng nhập tài khoản học viên",
          description: "Học viên Test 01 không đăng nhập được với lỗi E1001",
          created_at: BASE_TIME,
        }),
      ];

      const reversed = groupDuplicateClusters([tickets[1]!, tickets[0]!]);
      const forward = groupDuplicateClusters(tickets);
      expect(forward).toEqual(reversed);
      expect(forward.clusters[0]!.canonicalId).toBe("t-a");
      expect(forward.clusters[0]!.ticketIds).toEqual(["t-a", "t-z"]);
    });

    it("never clusters tickets across different products or security tickets", () => {
      const tickets = [
        makeTicket({
          id: "alpha-1",
          product: "product-alpha",
          title: "Lộ dữ liệu bảng lương",
          description: "Xem được dữ liệu nhân viên khác",
          kind: "bug",
          created_at: "2026-12-01T08:00:00.000Z",
        }),
        makeTicket({
          id: "beta-1",
          product: "product-beta",
          title: "Lộ dữ liệu bảng lương",
          description: "Xem được dữ liệu nhân viên khác",
          kind: "bug",
          created_at: "2026-12-01T09:00:00.000Z",
        }),
        makeTicket({
          id: "alpha-sec",
          product: "product-alpha",
          title: "Lộ dữ liệu bảng lương",
          description: "Xem được dữ liệu nhân viên khác",
          kind: "security",
          created_at: "2026-12-01T07:00:00.000Z",
        }),
        makeTicket({
          id: "alpha-triage-sec",
          product: "product-alpha",
          title: "Lộ dữ liệu bảng lương",
          description: "Xem được dữ liệu nhân viên khác",
          kind: "bug",
          triage_category: "security",
          created_at: "2026-12-01T07:30:00.000Z",
        }),
      ];

      const grouped = groupDuplicateClusters(tickets);
      expect(grouped.clusters).toEqual([]);
      expect(grouped.excludedSecurityIds).toEqual(["alpha-sec", "alpha-triage-sec"]);
      expect(grouped.singletonIds).toEqual(["alpha-1", "beta-1"]);
      expect(grouped.stats.skipped_security).toBe(2);
    });
  });

  describe("input validation, limits, and null-byte rejection", () => {
    it("rejects > 500 candidates in findDuplicateCandidates and > 500 tickets in groupDuplicateClusters", () => {
      const tooMany = Array.from({ length: SUPPORT_DUPLICATE_MAX_TICKETS + 1 }, (_, i) =>
        makeTicket({ id: `t-${i}` }),
      );

      expect(
        FindDuplicateCandidatesInputSchema.safeParse({
          ticket: {
            product: "product-alpha",
            title: "Test title",
            description: "Test description",
            kind: "bug",
          },
          candidates: tooMany,
        }).success,
      ).toBe(false);

      expect(() => groupDuplicateClusters(tooMany)).toThrow(/500/);
    });

    it("rejects null bytes (\\u0000), extra fields (.strict()), overlong strings, and duplicate IDs", () => {
      expect(() =>
        findDuplicateCandidates({
          ticket: {
            product: "product-alpha",
            title: "Lỗi\u0000hệ thống",
            description: "Mô tả hợp lệ",
            kind: "bug",
          },
          candidates: [],
        }),
      ).toThrow(/null bytes/);

      expect(() =>
        findDuplicateCandidates({
          ticket: {
            product: "product-alpha",
            title: "Lỗi hệ thống",
            description: "Mô tả\u0000hệ thống",
            kind: "bug",
          },
          candidates: [],
        }),
      ).toThrow(/null bytes/);

      expect(
        FindDuplicateCandidatesInputSchema.safeParse({
          ticket: {
            product: "product-alpha",
            title: "Lỗi hệ thống",
            description: "Mô tả hợp lệ",
            kind: "bug",
            extraProp: "injected",
          },
          candidates: [],
        }).success,
      ).toBe(false);

      expect(() =>
        findDuplicateCandidates({
          ticket: {
            product: "product-alpha",
            title: "a".repeat(201),
            description: "Mô tả hợp lệ",
            kind: "bug",
          },
          candidates: [],
        }),
      ).toThrow();

      expect(() =>
        groupDuplicateClusters([makeTicket({ id: "dup-id" }), makeTicket({ id: "dup-id" })]),
      ).toThrow(/duplicate/i);

      expect(() =>
        groupDuplicateClusters([makeTicket({ id: "bad-date", created_at: "not-a-timestamp" })]),
      ).toThrow(/created_at/i);
    });
  });

  describe("performance and bundle safety", () => {
    it("processes 500 candidates in findDuplicateCandidates and 500 tickets in groupDuplicateClusters within budget", () => {
      const candidates = Array.from({ length: 500 }, (_, i) =>
        makeTicket({
          id: `perf-${String(i).padStart(3, "0")}`,
          product: "product-alpha",
          title: `Ticket mẫu số ${i % 25} về lỗi hóa đơn điện tử mã E${1000 + (i % 25)}`,
          description: `Học viên Test 01 gặp lỗi HTTP 502 và ERR_SYNC_BATCH_${i % 10} khi xuất dữ liệu lần ${i}.`,
          kind: i % 3 === 0 ? "bug" : "question",
          release_version: `1.${i % 5}.0`,
          created_at: new Date(Date.parse(BASE_TIME) + i * 60_000).toISOString(),
        }),
      );

      const t0 = performance.now();
      const candResult = findDuplicateCandidates({
        ticket: {
          product: "product-alpha",
          title: "Ticket mẫu số 3 về lỗi hóa đơn điện tử mã E1003",
          description: "Học viên Test 01 gặp lỗi HTTP 502 và ERR_SYNC_BATCH_3 khi xuất dữ liệu.",
          kind: "bug",
          release_version: "1.3.0",
        },
        candidates,
      });
      const candMs = performance.now() - t0;

      const t1 = performance.now();
      const clusterResult = groupDuplicateClusters(candidates);
      const clusterMs = performance.now() - t1;

      expect(candResult.candidates.length).toBeGreaterThan(0);
      expect(candResult.candidates.length).toBeLessThanOrEqual(10);
      expect(clusterResult.clusters.length).toBeGreaterThan(0);
      // Wall-clock bounds are a coarse guard against pathological complexity only: the dev
      // measurement for AC-1 (< 200 ms) is recorded in docs/operations/SUPPORT_DUPLICATES.md.
      // A tight bound failed on a loaded Windows QA machine (FIX-0912).
      expect(candMs).toBeLessThan(2000);
      expect(clusterMs).toBeLessThan(2000);
    });

    it("exports support-duplicates symbols through barrel without node:* imports", () => {
      expect("findDuplicateCandidates" in barrel).toBe(true);
      expect("groupDuplicateClusters" in barrel).toBe(true);
      expect("DEFAULT_SUPPORT_DUPLICATE_MIN_SCORE" in barrel).toBe(true);
      const src = readFileSync(path.join(__dirname, "support-duplicates.ts"), "utf8");
      expect(src).not.toMatch(/["']node:/);
    });
  });
});
