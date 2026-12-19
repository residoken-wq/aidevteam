import type { TaskContract } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { getContractWarnings } from "./contract-warnings";
import { getTaskTemplate } from "./task-templates";

function makeGoodContract(overrides: Partial<TaskContract> = {}): TaskContract {
  return {
    version: 1,
    objective: "Thêm bộ lọc trạng thái cho danh sách đơn hàng",
    acceptanceCriteria: [
      { id: "AC-1", text: "Người dùng lọc được đơn hàng theo trạng thái chờ duyệt" },
      { id: "AC-2", text: "API trả về 400 nếu tham số trạng thái không hợp lệ" },
      { id: "AC-3", text: "Có unit test cho bộ lọc và trường hợp lỗi" },
    ],
    allowedPaths: ["src/orders/**"],
    forbiddenPaths: [],
    testCommands: [["pnpm", "test"]],
    outOfScope: [],
    notes: null,
    ...overrides,
  };
}

describe("getContractWarnings (UXR-18)", () => {
  it("returns no warnings for a well-defined contract", () => {
    expect(getContractWarnings(makeGoodContract())).toEqual([]);
  });

  it("warns when allowedPaths is empty", () => {
    const warnings = getContractWarnings(makeGoodContract({ allowedPaths: [] }));
    expect(warnings.map((w) => w.code)).toContain("empty_allowed_paths");
    expect(warnings.find((w) => w.code === "empty_allowed_paths")?.message).toBe(
      "Chưa giới hạn file: agent được sửa mọi file ngoài danh sách cấm.",
    );
  });

  it("warns when fewer than 3 non-empty acceptance criteria are provided", () => {
    const warnings = getContractWarnings(
      makeGoodContract({
        acceptanceCriteria: [
          { id: "AC-1", text: "Tiêu chí cụ thể 1" },
          { id: "AC-2", text: "Tiêu chí cụ thể 2" },
          { id: "AC-3", text: "   " },
        ],
      }),
    );
    expect(warnings.map((w) => w.code)).toContain("few_acceptance_criteria");
  });

  it("warns when any AC matches verbatim a preset template AC (including large-feature)", () => {
    const bugfixAc = getTaskTemplate("bugfix").acceptanceCriteria[0]!;
    const largeAc = getTaskTemplate("large-feature").acceptanceCriteria[0]!;

    const w1 = getContractWarnings(
      makeGoodContract({
        acceptanceCriteria: [
          { id: "AC-1", text: bugfixAc },
          { id: "AC-2", text: "Tiêu chí riêng 2" },
          { id: "AC-3", text: "Tiêu chí riêng 3" },
        ],
      }),
    );
    expect(w1.map((w) => w.code)).toContain("template_placeholder_ac");

    const w2 = getContractWarnings(
      makeGoodContract({
        acceptanceCriteria: [
          { id: "AC-1", text: largeAc },
          { id: "AC-2", text: "Tiêu chí riêng 2" },
          { id: "AC-3", text: "Tiêu chí riêng 3" },
        ],
      }),
    );
    expect(w2.map((w) => w.code)).toContain("template_placeholder_ac");
  });

  it("warns when testCommands is empty", () => {
    const warnings = getContractWarnings(makeGoodContract({ testCommands: [] }));
    expect(warnings.map((w) => w.code)).toContain("empty_test_commands");
  });

  it.each([
    "Đo lường visitor và dashboard admin",
    "Thu thập GeoIP và trình duyệt",
    "Ghi nhận địa chỉ IP người dùng",
    "Lưu vị trí hiện tại của khách",
    "Gửi thông báo qua email và số điện thoại",
    "Xác thực CCCD của tài khoản",
    "Bật tracking hành vi trên trang",
  ])(
    "warns on personal-data keyword in objective '%s' when no AC covers storage/IP/retention",
    (objective) => {
      const warnings = getContractWarnings(makeGoodContract({ objective }));
      expect(warnings.map((w) => w.code)).toContain("personal_data_missing_ac");
      expect(warnings.find((w) => w.code === "personal_data_missing_ac")?.message).toBe(
        "Tính năng có thể thu thập dữ liệu cá nhân: thêm tiêu chí về lưu trữ, thời hạn, quyền truy cập.",
      );
    },
  );

  it("does not trigger personal-data warning for unrelated words like script/pipeline or when AC covers it", () => {
    const noKeyword = getContractWarnings(
      makeGoodContract({ objective: "Tối ưu script build và pipeline CI" }),
    );
    expect(noKeyword.map((w) => w.code)).not.toContain("personal_data_missing_ac");

    const coveredByData = getContractWarnings(
      makeGoodContract({
        objective: "Đo lường visitor với GeoIP",
        acceptanceCriteria: [
          { id: "AC-1", text: "Không lưu dữ liệu cá nhân thô của người dùng" },
          { id: "AC-2", text: "Chỉ admin mới xem được thống kê" },
          { id: "AC-3", text: "Có test cho endpoint thống kê" },
        ],
      }),
    );
    expect(coveredByData.map((w) => w.code)).not.toContain("personal_data_missing_ac");

    const coveredByRetention = getContractWarnings(
      makeGoodContract({
        objective: "Ghi nhận IP đăng nhập",
        acceptanceCriteria: [
          { id: "AC-1", text: "Xác định rõ IP được lưu bao lâu (tối đa 30 ngày)" },
          { id: "AC-2", text: "Người dùng thường không truy cập được log" },
          { id: "AC-3", text: "Có test phân quyền" },
        ],
      }),
    );
    expect(coveredByRetention.map((w) => w.code)).not.toContain("personal_data_missing_ac");
  });
});
