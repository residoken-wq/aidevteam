"use client";

import type { AgentModelsByProviderItem, AgentModelsResponse } from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import { AGENT_TEMPLATES, getAgentTemplate, type AgentTemplateKey } from "../../lib/agent-templates";
import { sendJson } from "../../lib/api-errors";

export type AgentAccountOption = string | { slug: string; provider: string };

function normalizeAccountOption(item: AgentAccountOption): { slug: string; provider: string | null } {
  return typeof item === "string" ? { slug: item, provider: null } : { slug: item.slug, provider: item.provider };
}

export function formatAgentProviderError(
  error: string,
  issues?: Array<{ path?: string; message?: string }>,
): string {
  if (issues?.some((i) => i.message === "model_not_allowed")) {
    return "Model này không nằm trong danh sách được phép (mã lỗi: model_not_allowed). Hãy chọn một model trong danh sách hoặc để mặc định.";
  }
  if (issues?.some((i) => i.message === "provider_account_not_licensed")) {
    return "Không thể gắn tài khoản provider: tài khoản chưa được duyệt giấy phép, đã bị cấm hoặc đã lưu trữ (mã lỗi: provider_account_not_licensed). Hãy kiểm tra trạng thái giấy phép tại trang Tài khoản provider.";
  }
  return error;
}

/** GEM-6: resolves the allowed models slice for the selected provider; falls back to anthropic when unbound. */
export function resolveModelsForProvider(
  models: AgentModelsResponse | null,
  provider: string | null = null,
): AgentModelsByProviderItem | null {
  if (!models) return null;
  if (provider === "google") {
    const google = models.byProvider?.find((entry) => entry.provider === "google");
    return google
      ? { provider: "google", models: [...google.models], defaultModel: google.defaultModel }
      : { provider: "google", models: [], defaultModel: null };
  }
  const anthropic = models.byProvider?.find((entry) => entry.provider === "anthropic");
  return anthropic
    ? { provider: "anthropic", models: [...anthropic.models], defaultModel: anthropic.defaultModel }
    : { provider: "anthropic", models: [...models.models], defaultModel: models.defaultModel };
}

/** GEM-6: clears a previously chosen model when switching to a provider account that does not allow it. */
export function nextModelAfterAccountChange(
  currentModel: string,
  models: AgentModelsResponse | null,
  nextProvider: string | null,
): string {
  if (!currentModel) return "";
  const allowed = resolveModelsForProvider(models, nextProvider)?.models ?? [];
  return allowed.includes(currentModel) ? currentModel : "";
}

/** AGT-1: true when the agent's stored model is set but no longer in the allowed list for its provider. */
export function isUnsupportedModel(
  model: string | null,
  models: AgentModelsResponse | null,
  provider: string | null = null,
): boolean {
  if (model === null || model === "") return false;
  const resolved = resolveModelsForProvider(models, provider);
  return !(resolved?.models ?? []).includes(model);
}

export function defaultModelLabel(models: AgentModelsResponse | null, provider: string | null = null): string {
  const resolved = resolveModelsForProvider(models, provider);
  if (!resolved) return "(mặc định)";
  if (resolved.defaultModel) return `(mặc định: ${resolved.defaultModel})`;
  return "(để trống)";
}

/** Model cell in the agent list: the stored model, with a warning when it is no longer allowed. */
export function AgentModelCell({
  model,
  models,
  provider = null,
}: {
  model: string | null;
  models: AgentModelsResponse | null;
  provider?: string | null;
}) {
  if (!model) return <span className="muted">{defaultModelLabel(models, provider)}</span>;
  return (
    <span className="cluster-sm">
      <code>{model}</code>
      {isUnsupportedModel(model, models, provider) ? (
        <span className="badge badge-warning" data-testid="model-unsupported">
          Model không còn được hỗ trợ
        </span>
      ) : null}
    </span>
  );
}

/** Select of allowed models for a provider; empty value = default/blank model (sent as null on edit, omitted on create). */
export function ModelSelect({
  models,
  provider = null,
  defaultValue = "",
  value,
  onChange,
}: {
  models: AgentModelsResponse | null;
  provider?: string | null;
  defaultValue?: string;
  value?: string;
  onChange?: (next: string) => void;
}) {
  const resolved = resolveModelsForProvider(models, provider);
  const options = resolved?.models ?? [];
  const emptyGemini = resolved?.provider === "google" && options.length === 0;
  const selectProps =
    value !== undefined && onChange !== undefined
      ? {
          value: options.includes(value) ? value : "",
          onChange: (e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value),
        }
      : {
          defaultValue: options.includes(defaultValue) ? defaultValue : "",
        };

  return (
    <label className="field">
      Model{" "}
      <select name="model" {...selectProps} data-testid="agent-model-select">
        <option value="">{defaultModelLabel(models, provider)}</option>
        {options.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
      {emptyGemini ? (
        <span className="muted" role="status" data-testid="gemini-models-empty">
          Chưa có model Gemini được phép (cần cấu hình giá và allowlist)
        </span>
      ) : null}
    </label>
  );
}

function Select({ name, label, options, empty, defaultValue = "" }: { name: string; label: string; options: string[]; empty: string; defaultValue?: string }) {
  return (
    <label className="field">
      {label}{" "}
      <select name={name} defaultValue={defaultValue}>
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CreateAgentForm({
  accounts,
  managers,
  models = null,
  defaultProviderAccountSlug = "",
}: {
  accounts: AgentAccountOption[];
  managers: string[];
  models?: AgentModelsResponse | null;
  defaultProviderAccountSlug?: string;
}) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [templateKey, setTemplateKey] = useState<AgentTemplateKey>("custom");
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [capabilities, setCapabilities] = useState("");
  const [description, setDescription] = useState("");
  const normalizedAccounts = accounts.map(normalizeAccountOption);
  const [providerAccountSlug, setProviderAccountSlug] = useState(defaultProviderAccountSlug);
  const [selectedModel, setSelectedModel] = useState("");
  const selectedProvider = normalizedAccounts.find((a) => a.slug === providerAccountSlug)?.provider ?? null;

  function onAccountChange(nextSlug: string) {
    const nextProvider = normalizedAccounts.find((a) => a.slug === nextSlug)?.provider ?? null;
    setProviderAccountSlug(nextSlug);
    setSelectedModel((prev) => nextModelAfterAccountChange(prev, models, nextProvider));
  }

  function applyTemplate(nextKey: string) {
    const tpl = getAgentTemplate(nextKey);
    setTemplateKey(tpl.key);
    setSlug(tpl.slug);
    setName(tpl.name);
    setTitle(tpl.title);
    setCapabilities(tpl.capabilities);
    setDescription(tpl.description);
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSuccess(null);
    const form = e.currentTarget;
    const d = new FormData(form);
    const opt = (k: string) => {
      const v = String(d.get(k) ?? "").trim();
      return v ? { [k]: v } : {};
    };
    const capsRaw = String(d.get("capabilities") ?? "");
    const capabilities = capsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const maxActiveTasksRaw = d.get("maxActiveTasks");
    const maxActiveTasks = maxActiveTasksRaw ? Number(maxActiveTasksRaw) : undefined;

    const r = await sendJson("POST", "/api/agents", {
      slug: String(d.get("slug") ?? ""),
      name: String(d.get("name") ?? ""),
      ...opt("title"),
      ...opt("model"),
      ...opt("providerAccountSlug"),
      ...opt("reportsToSlug"),
      ...opt("description"),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      ...(maxActiveTasks !== undefined && !Number.isNaN(maxActiveTasks) ? { maxActiveTasks } : {}),
    });
    if (!r.ok) return setError(formatAgentProviderError(r.error, r.issues));
    setError(null);
    setSuccess("Đã tạo agent.");
    form.reset();
    applyTemplate("custom");
    setProviderAccountSlug("");
    setSelectedModel("");
    router.refresh();
  }

  return (
    <div className="stack">
      {normalizedAccounts.length === 0 ? (
        <div className="banner-info" role="note" data-testid="no-approved-provider-guidance">
          <strong>Cần một tài khoản provider đã duyệt trước.</strong>{" "}
          Thứ tự thiết lập: tạo tài khoản provider → người có thẩm quyền duyệt giấy phép → quay lại gắn cho agent.{" "}
          <Link href="/provider-accounts">Đi tới Tài khoản provider</Link>
        </div>
      ) : null}
      <form onSubmit={onSubmit} aria-label="Tạo agent" className="form-inline card">
      <label className="field">
        Mẫu{" "}
        <select
          name="template"
          value={templateKey}
          onChange={(e) => applyTemplate(e.target.value)}
          data-testid="agent-template-select"
        >
          {AGENT_TEMPLATES.map((tpl) => (
            <option key={tpl.key} value={tpl.key}>
              {tpl.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Mã (slug){" "}
        <input
          name="slug"
          required
          pattern="[a-z0-9][a-z0-9\-]{1,62}"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          aria-describedby={error ? errorId : undefined}
        />
      </label>
      <label className="field">
        Tên{" "}
        <input
          name="name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field">
        Chức danh{" "}
        <input
          name="title"
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <ModelSelect models={models} provider={selectedProvider} value={selectedModel} onChange={setSelectedModel} />
      <label className="field">
        Tài khoản provider{" "}
        <select
          name="providerAccountSlug"
          value={providerAccountSlug}
          onChange={(e) => onAccountChange(e.target.value)}
        >
          <option value="">(chưa gắn)</option>
          {normalizedAccounts.map((o) => (
            <option key={o.slug} value={o.slug}>
              {o.slug}
            </option>
          ))}
        </select>
      </label>
      <Select name="reportsToSlug" label="Báo cáo cho" options={managers} empty="(không có)" />
      <label className="field">
        Năng lực (cách nhau bởi dấu phẩy){" "}
        <input
          name="capabilities"
          placeholder="backend, nodejs"
          value={capabilities}
          onChange={(e) => setCapabilities(e.target.value)}
        />
      </label>
      <label className="field">
        Số việc tối đa <input name="maxActiveTasks" type="number" min={1} max={50} defaultValue={3} className="input-sm" />
      </label>
      <label className="field">
        Mô tả{" "}
        <input
          name="description"
          maxLength={2000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <button type="submit" className="btn-primary">Tạo agent</button>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
      {success ? <p role="status" className="alert-success">{success}</p> : null}
      </form>
    </div>
  );
}

export function AgentRowActions({
  slug,
  name,
  enabled,
  reportsTo,
  managers,
  model = null,
  models = null,
  provider = null,
}: {
  slug: string;
  name: string;
  enabled: boolean;
  reportsTo: string | null;
  managers: string[];
  model?: string | null;
  models?: AgentModelsResponse | null;
  provider?: string | null;
}) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);

  async function patch(body: Record<string, unknown>) {
    const r = await sendJson("PATCH", `/api/agents/${encodeURIComponent(slug)}`, body);
    if (!r.ok) return setError(formatAgentProviderError(r.error, r.issues));
    setError(null);
    router.refresh();
  }

  async function onManager(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const v = String(new FormData(e.currentTarget).get("reportsToSlug") ?? "");
    await patch({ reportsToSlug: v || null });
  }

  async function onModel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const v = String(new FormData(e.currentTarget).get("model") ?? "");
    await patch({ model: v || null });
  }

  async function archive() {
    if (!window.confirm(`Lưu trữ agent "${name}"?`)) return;
    const r = await sendJson("POST", `/api/agents/${encodeURIComponent(slug)}/archive`);
    if (!r.ok) return setError(formatAgentProviderError(r.error, r.issues));
    setError(null);
    router.refresh();
  }

  return (
    <span className="cluster-sm">
      <form onSubmit={onManager} aria-label={`Đổi cấp trên ${slug}`} className="form-inline-compact">
        <Select name="reportsToSlug" label="Cấp trên" options={managers} empty="(không có)" defaultValue={reportsTo ?? ""} />
        <button type="submit" className="btn-secondary">Lưu cấp trên</button>
      </form>
      <form onSubmit={onModel} aria-label={`Đổi model ${slug}`} className="form-inline-compact">
        <ModelSelect models={models} provider={provider} defaultValue={model ?? ""} />
        <button type="submit" className="btn-secondary">Lưu model</button>
      </form>
      <button type="button" className="btn-secondary" onClick={() => patch({ enabled: !enabled })} aria-describedby={error ? errorId : undefined}>
        {enabled ? "Tắt" : "Bật"}
      </button>
      <button type="button" className="btn-secondary" onClick={archive}>
        Lưu trữ
      </button>
      {error ? <span id={errorId} role="alert" className="alert-error"> {error}</span> : null}
    </span>
  );
}
