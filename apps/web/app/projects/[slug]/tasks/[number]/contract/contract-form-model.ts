import { TaskContractSchema, type TaskContract } from "@aidevteam/contracts";
import {
  buildContractFromTemplate,
  getTaskTemplate,
  TASK_TEMPLATES,
  type TaskTemplateKey,
} from "../../../../../../lib/task-templates";

export interface AcceptanceCriterionItem {
  id: string;
  text: string;
}

export interface ContractFormState {
  objective: string;
  acceptanceCriteria: AcceptanceCriterionItem[];
  allowedPathsText: string;
  forbiddenPathsText: string;
  testCommandsText: string;
  outOfScopeText: string;
  notes: string;
}

export type ContractFieldKey =
  | "objective"
  | "acceptanceCriteria"
  | "allowedPaths"
  | "forbiddenPaths"
  | "testCommands"
  | "outOfScope"
  | "notes";

export function splitNonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Split each non-empty line by whitespace into argv tokens.
 * Quotes are not supported (kept literal if entered).
 */
export function parseTestCommands(text: string): string[][] {
  return splitNonEmptyLines(text).map((line) =>
    line.split(/\s+/).filter((token) => token.length > 0),
  );
}

export function renumberAcceptanceCriteria(
  items: AcceptanceCriterionItem[],
): AcceptanceCriterionItem[] {
  return items.map((item, idx) => ({
    id: `AC-${idx + 1}`,
    text: item.text,
  }));
}

export function addAcceptanceCriterion(
  items: AcceptanceCriterionItem[],
): AcceptanceCriterionItem[] {
  return renumberAcceptanceCriteria([...items, { id: `AC-${items.length + 1}`, text: "" }]);
}

export function removeAcceptanceCriterion(
  items: AcceptanceCriterionItem[],
  index: number,
): AcceptanceCriterionItem[] {
  const next = items.filter((_, idx) => idx !== index);
  if (next.length === 0) {
    return [{ id: "AC-1", text: "" }];
  }
  return renumberAcceptanceCriteria(next);
}

export function contractToFormState(contract: Partial<TaskContract> | null | undefined): ContractFormState {
  if (!contract) {
    return {
      objective: "",
      acceptanceCriteria: [{ id: "AC-1", text: "" }],
      allowedPathsText: "",
      forbiddenPathsText: "",
      testCommandsText: "pnpm test",
      outOfScopeText: "",
      notes: "",
    };
  }

  const acList = Array.isArray(contract.acceptanceCriteria) && contract.acceptanceCriteria.length > 0
    ? contract.acceptanceCriteria.map((ac, idx) => ({
        id: typeof ac?.id === "string" && ac.id.trim() ? ac.id : `AC-${idx + 1}`,
        text: typeof ac?.text === "string" ? ac.text : "",
      }))
    : [{ id: "AC-1", text: "" }];

  const allowedPaths = Array.isArray(contract.allowedPaths) ? contract.allowedPaths : [];
  const forbiddenPaths = Array.isArray(contract.forbiddenPaths) ? contract.forbiddenPaths : [];
  const testCommands = Array.isArray(contract.testCommands) ? contract.testCommands : [];
  const outOfScope = Array.isArray(contract.outOfScope) ? contract.outOfScope : [];

  return {
    objective: typeof contract.objective === "string" ? contract.objective : "",
    acceptanceCriteria: acList,
    allowedPathsText: allowedPaths.join("\n"),
    forbiddenPathsText: forbiddenPaths.join("\n"),
    testCommandsText: testCommands
      .map((cmd) => (Array.isArray(cmd) ? cmd.join(" ") : ""))
      .filter(Boolean)
      .join("\n"),
    outOfScopeText: outOfScope.join("\n"),
    notes: typeof contract.notes === "string" ? contract.notes : "",
  };
}

export function formStateToContract(state: ContractFormState): TaskContract {
  const notesTrimmed = state.notes.trim();
  return {
    version: 1,
    objective: state.objective.trim(),
    acceptanceCriteria: state.acceptanceCriteria.map((ac, idx) => ({
      id: ac.id.trim() || `AC-${idx + 1}`,
      text: ac.text.trim(),
    })),
    allowedPaths: splitNonEmptyLines(state.allowedPathsText),
    forbiddenPaths: splitNonEmptyLines(state.forbiddenPathsText),
    testCommands: parseTestCommands(state.testCommandsText),
    outOfScope: splitNonEmptyLines(state.outOfScopeText),
    notes: notesTrimmed.length > 0 ? notesTrimmed : null,
  };
}

const ZOD_MESSAGE_VI: Array<[RegExp, string]> = [
  [/objective is required/i, "Mục tiêu không được để trống."],
  [/objective: at most 2000/i, "Mục tiêu tối đa 2000 ký tự."],
  [/at least 1 acceptance criterion/i, "Cần ít nhất 1 tiêu chí nghiệm thu."],
  [/at most 30 acceptance criteria/i, "Tối đa 30 tiêu chí nghiệm thu."],
  [/text is required/i, "Nội dung tiêu chí nghiệm thu không được để trống."],
  [/text: at most 500/i, "Mỗi tiêu chí nghiệm thu tối đa 500 ký tự."],
  [/duplicate acceptance criteria id/i, "Mã tiêu chí nghiệm thu bị trùng."],
  [/id must be in format AC-n/i, "Mã tiêu chí phải có dạng AC-1, AC-2…"],
  [/path_forbidden/i, "Đường dẫn được phép nằm trong danh sách cấm mặc định (denylist)."],
  [/relative path traversal/i, "Không được dùng đường dẫn tương đối (..)."],
  [/absolute path is not allowed/i, "Không được dùng đường dẫn tuyệt đối (bắt đầu bằng / hoặc \\)."],
  [/drive letter path is not allowed/i, "Không được dùng đường dẫn ổ đĩa (ví dụ C:)."],
  [/path: only letters, digits/i, "Đường dẫn chỉ được chứa chữ, số và ký tự glob (. _ @ + - / * ? { } [ ] ! ,)."],
  [/at most 50 allowed paths/i, "Tối đa 50 đường dẫn được phép."],
  [/at most 50 forbidden paths/i, "Tối đa 50 đường dẫn cấm."],
  [/shell characters/i, "Lệnh test không được chứa ký tự shell (;, &&, |, `, $())."],
  [/control characters/i, "Lệnh test không được chứa ký tự điều khiển."],
  [/at most 10 test commands/i, "Tối đa 10 lệnh test."],
  [/at most 20 argv elements/i, "Mỗi lệnh test tối đa 20 tham số."],
  [/at most 20 out of scope/i, "Tối đa 20 mục ngoài phạm vi."],
  [/out of scope item: at most 300/i, "Mỗi mục ngoài phạm vi tối đa 300 ký tự."],
  [/notes: at most 2000/i, "Ghi chú tối đa 2000 ký tự."],
  [/null byte/i, "Nội dung không được chứa ký tự null."],
];

export function translateContractZodMessage(msg: string): string {
  for (const [pattern, vi] of ZOD_MESSAGE_VI) {
    if (pattern.test(msg)) return vi;
  }
  return msg;
}

export function validateContractWithZod(
  input: unknown,
):
  | { ok: true; contract: TaskContract }
  | { ok: false; fieldErrors: Partial<Record<ContractFieldKey, string>>; generalError: string } {
  const parsed = TaskContractSchema.safeParse(input);
  if (parsed.success) {
    return { ok: true, contract: parsed.data };
  }

  const fieldErrors: Partial<Record<ContractFieldKey, string>> = {};
  const validKeys = new Set<ContractFieldKey>([
    "objective",
    "acceptanceCriteria",
    "allowedPaths",
    "forbiddenPaths",
    "testCommands",
    "outOfScope",
    "notes",
  ]);

  for (const issue of parsed.error.issues) {
    const rootKey = issue.path[0];
    const msg = translateContractZodMessage(issue.message);
    if (typeof rootKey === "string" && validKeys.has(rootKey as ContractFieldKey)) {
      const k = rootKey as ContractFieldKey;
      if (!fieldErrors[k]) {
        fieldErrors[k] = msg;
      }
    }
  }

  const firstMsg = parsed.error.issues[0]
    ? translateContractZodMessage(parsed.error.issues[0].message)
    : "Hợp đồng chưa hợp lệ.";

  return {
    ok: false,
    fieldErrors,
    generalError: "Hợp đồng chưa hợp lệ. Vui lòng kiểm tra lại các trường bên dưới: " + firstMsg,
  };
}

export function hasContractFormData(state: ContractFormState): boolean {
  if (state.objective.trim().length > 0) return true;
  if (state.acceptanceCriteria.some((ac) => ac.text.trim().length > 0)) return true;
  if (state.allowedPathsText.trim().length > 0) return true;
  if (state.forbiddenPathsText.trim().length > 0) return true;
  if (state.outOfScopeText.trim().length > 0) return true;
  if (state.notes.trim().length > 0) return true;
  const testCmd = state.testCommandsText.trim();
  if (testCmd.length > 0 && testCmd !== "pnpm test") return true;
  return false;
}

export function applyTemplateToFormState(
  key: TaskTemplateKey,
  current: ContractFormState,
): ContractFormState {
  if (key === "custom") {
    return contractToFormState(null);
  }
  const template = getTaskTemplate(key);
  const contract = buildContractFromTemplate(key, {
    title: current.objective.trim() || template.label,
    description: "",
    allowedPaths: splitNonEmptyLines(current.allowedPathsText),
  });
  return contractToFormState(contract);
}

/**
 * Infers which preset template was used for an existing contract based on its
 * acceptance criteria, or returns "custom" / null when none matches.
 */
export function detectAppliedTemplate(
  contract: Partial<TaskContract> | null | undefined,
): TaskTemplateKey | null {
  if (!contract) {
    return null;
  }
  const acTexts = Array.isArray(contract.acceptanceCriteria)
    ? contract.acceptanceCriteria.map((ac) => (typeof ac?.text === "string" ? ac.text.trim() : ""))
    : [];

  for (const tpl of TASK_TEMPLATES) {
    if (tpl.key === "custom" || tpl.acceptanceCriteria.length === 0) {
      continue;
    }
    if (
      acTexts.length === tpl.acceptanceCriteria.length &&
      tpl.acceptanceCriteria.every((text, idx) => acTexts[idx] === text)
    ) {
      return tpl.key;
    }
  }
  return "custom";
}

/**
 * Formats the currently applied template label and optional unapplied notice
 * when the dropdown selection differs from what is currently applied.
 */
export function getTemplateSelectionStatus(
  appliedKey: TaskTemplateKey | null,
  selectedKey: TaskTemplateKey,
): { appliedLabel: string; pendingNotice: string | null } {
  const appliedLabel = appliedKey
    ? `Đang dùng: ${getTaskTemplate(appliedKey).label}`
    : "Đang dùng: Chưa chọn mẫu";
  const pendingNotice =
    appliedKey !== selectedKey ? "chưa áp dụng — bấm Áp dụng mẫu" : null;
  return { appliedLabel, pendingNotice };
}

export function parseAndValidateContractJson(
  rawText: string,
): { ok: true; contract: TaskContract } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Vui lòng dán nội dung JSON hợp đồng." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Cú pháp JSON không hợp lệ." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "JSON hợp đồng phải là một object." };
  }
  const validation = validateContractWithZod(parsed);
  if (!validation.ok) {
    return { ok: false, error: validation.generalError };
  }
  return { ok: true, contract: validation.contract };
}

/**
 * Checks whether the current form or JSON editor state differs from the saved contract.
 */
export function isContractModified(
  initialContract: TaskContract | null,
  current: { jsonMode: boolean; formState: ContractFormState; jsonText: string },
): boolean {
  if (!initialContract) {
    return false;
  }
  const baseline = JSON.stringify(formStateToContract(contractToFormState(initialContract)));
  if (!current.jsonMode) {
    return JSON.stringify(formStateToContract(current.formState)) !== baseline;
  }
  try {
    const parsed: unknown = JSON.parse(current.jsonText);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return true;
    }
    return (
      JSON.stringify(formStateToContract(contractToFormState(parsed as Partial<TaskContract>))) !==
      baseline
    );
  } catch {
    return true;
  }
}

/**
 * Guards contract saving when an approved contract has been modified:
 * prompts for confirmation first unless already confirmed.
 */
export async function submitContractSave<T extends { ok: boolean }>(options: {
  isApproved: boolean;
  isModified: boolean;
  confirmed: boolean;
  saveFn: () => Promise<T>;
}): Promise<{ action: "confirm" } | ({ action: "submitted" } & T)> {
  if (options.isApproved && options.isModified && !options.confirmed) {
    return { action: "confirm" };
  }
  const result = await options.saveFn();
  return { action: "submitted", ...result };
}
