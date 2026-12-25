"use client";

import type { AgentModelsResponse } from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { AGENT_TEMPLATES, getAgentTemplate, type AgentTemplateKey } from "../../lib/agent-templates";
import { sendJson } from "../../lib/api-errors";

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

/** AGT-1: true when the agent's stored model is set but no longer in the allowed list. */
export function isUnsupportedModel(model: string | null, models: AgentModelsResponse | null): boolean {
  if (model === null || model === "") return false;
  return !(models?.models ?? []).includes(model);
}

export function defaultModelLabel(models: AgentModelsResponse | null): string {
  return models ? `(mặc định: ${models.defaultModel})` : "(mặc định)";
}

/** Model cell in the agent list: the stored model, with a warning when it is no longer allowed. */
export function AgentModelCell({ model, models }: { model: string | null; models: AgentModelsResponse | null }) {
  if (!model) return <span className="muted">{defaultModelLabel(models)}</span>;
  return (
    <span className="cluster-sm">
      <code>{model}</code>
      {isUnsupportedModel(model, models) ? (
        <span className="badge badge-warning" data-testid="model-unsupported">
          Model không còn được hỗ trợ
        </span>
      ) : null}
    </span>
  );
}

/** Select of allowed models; empty value = default model (sent as null on edit, omitted on create). */
export function ModelSelect({ models, defaultValue = "" }: { models: AgentModelsResponse | null; defaultValue?: string }) {
  const options = models?.models ?? [];
  return (
    <label className="field">
      Model{" "}
      <select name="model" defaultValue={options.includes(defaultValue) ? defaultValue : ""} data-testid="agent-model-select">
        <option value="">{defaultModelLabel(models)}</option>
        {options.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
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
}: {
  accounts: string[];
  managers: string[];
  models?: AgentModelsResponse | null;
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
    router.refresh();
  }

  return (
    <div className="stack">
      {accounts.length === 0 ? (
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
      <ModelSelect models={models} />
      <Select name="providerAccountSlug" label="Tài khoản provider" options={accounts} empty="(chưa gắn)" />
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
}: {
  slug: string;
  name: string;
  enabled: boolean;
  reportsTo: string | null;
  managers: string[];
  model?: string | null;
  models?: AgentModelsResponse | null;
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
        <ModelSelect models={models} defaultValue={model ?? ""} />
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
