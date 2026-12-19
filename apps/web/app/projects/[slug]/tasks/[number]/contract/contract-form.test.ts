import type { TaskContract } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

import { ContractEditForm, ContractReapprovalConfirmDialog } from "./contract-form";
import {
  contractToFormState,
  isContractModified,
  submitContractSave,
} from "./contract-form-model";

const sampleContract: TaskContract = {
  version: 1,
  objective: "Implement feature X",
  acceptanceCriteria: [{ id: "AC-1", text: "Tests pass" }],
  allowedPaths: ["apps/web/**"],
  forbiddenPaths: [],
  testCommands: [["pnpm", "test"]],
  outOfScope: [],
  notes: "Original note",
};

const NOTICE_TEXT =
  "Hợp đồng này đã được duyệt. Lưu thay đổi sẽ huỷ duyệt — cần duyệt lại trước khi giao việc cho agent coding.";

describe("UXR-22 ContractEditForm reapproval notice & confirmation", () => {
  it("shows the fixed reapproval notice above save button only when contract is currently approved", () => {
    const approvedHtml = renderToStaticMarkup(
      createElement(ContractEditForm, {
        slug: "proj-a",
        taskNumber: "1",
        initialContract: sampleContract,
        isApproved: true,
      }),
    );
    expect(approvedHtml).toContain(NOTICE_TEXT);
    expect(approvedHtml).toContain('data-testid="contract-approved-save-notice"');

    const unapprovedHtml = renderToStaticMarkup(
      createElement(ContractEditForm, {
        slug: "proj-a",
        taskNumber: "1",
        initialContract: sampleContract,
        isApproved: false,
      }),
    );
    expect(unapprovedHtml).not.toContain(NOTICE_TEXT);
    expect(unapprovedHtml).not.toContain('data-testid="contract-approved-save-notice"');
  });

  it("renders in-page confirmation dialog with 'Lưu và huỷ duyệt' and 'Huỷ' buttons", () => {
    const html = renderToStaticMarkup(
      createElement(ContractReapprovalConfirmDialog, {
        busy: false,
        onConfirm: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('data-testid="save-reapproval-confirm"');
    expect(html).toContain("Lưu và huỷ duyệt");
    expect(html).toContain("Huỷ");
  });

  it("detects whether form content differs from saved initialContract", () => {
    const initialForm = contractToFormState(sampleContract);
    expect(
      isContractModified(sampleContract, {
        jsonMode: false,
        formState: initialForm,
        jsonText: JSON.stringify(sampleContract, null, 2),
      }),
    ).toBe(false);

    expect(
      isContractModified(sampleContract, {
        jsonMode: false,
        formState: { ...initialForm, notes: "Edited note" },
        jsonText: "",
      }),
    ).toBe(true);

    expect(
      isContractModified(sampleContract, {
        jsonMode: true,
        formState: initialForm,
        jsonText: JSON.stringify({ ...sampleContract, notes: "Edited in JSON" }, null, 2),
      }),
    ).toBe(true);
  });

  it("requires confirmation only when approved AND modified; cancel does not save, confirm calls save", async () => {
    const saveFn = vi.fn(async () => ({ ok: true as const }));

    // 1. Approved + unmodified -> saves directly without confirmation
    const unmodifiedRes = await submitContractSave({
      isApproved: true,
      isModified: false,
      confirmed: false,
      saveFn,
    });
    expect(unmodifiedRes).toEqual({ action: "submitted", ok: true });
    expect(saveFn).toHaveBeenCalledTimes(1);

    // 2. Unapproved + modified -> saves directly without confirmation
    saveFn.mockClear();
    const unapprovedRes = await submitContractSave({
      isApproved: false,
      isModified: true,
      confirmed: false,
      saveFn,
    });
    expect(unapprovedRes).toEqual({ action: "submitted", ok: true });
    expect(saveFn).toHaveBeenCalledTimes(1);

    // 3. Approved + modified + not yet confirmed -> opens confirm, does NOT call save
    saveFn.mockClear();
    const promptRes = await submitContractSave({
      isApproved: true,
      isModified: true,
      confirmed: false,
      saveFn,
    });
    expect(promptRes).toEqual({ action: "confirm" });
    expect(saveFn).not.toHaveBeenCalled();

    // 4. User clicks "Lưu và huỷ duyệt" (confirmed: true) -> calls save
    const confirmRes = await submitContractSave({
      isApproved: true,
      isModified: true,
      confirmed: true,
      saveFn,
    });
    expect(confirmRes).toEqual({ action: "submitted", ok: true });
    expect(saveFn).toHaveBeenCalledTimes(1);
  });
});
