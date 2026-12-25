"use client";

import type { PasskeyItem } from "@aidevteam/contracts";
import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog } from "../../lib/confirm-dialog";
import { formatDateTime } from "../../lib/datetime";
import { deletePasskey, listPasskeys, performStepUp, registerPasskey } from "../../lib/passkeys";
import { TableWrap } from "../components/ui";

export function PasskeysSection() {
  const [items, setItems] = useState<PasskeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [registering, setRegistering] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PasskeyItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listPasskeys();
    if (res.ok) {
      setItems(res.items);
      setUnavailable(false);
      setError(null);
    } else if (res.status === 503 && res.code === "passkey_unavailable") {
      setUnavailable(true);
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (registering || unavailable) return;
    setError(null);
    setNotice(null);
    setRegistering(true);
    // SEC-2: adding a further passkey needs a recent step-up with an existing one.
    if (items.length > 0) {
      const step = await performStepUp();
      if (!step.ok) {
        setRegistering(false);
        setError(step.error);
        return;
      }
    }
    const res = await registerPasskey(label);
    setRegistering(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setLabel("");
    setNotice("Đã thêm passkey mới.");
    setItems((prev) => [res.passkey, ...prev]);
  }

  async function handleConfirmDelete() {
    if (!pendingDelete || deleting) return;
    setError(null);
    setNotice(null);
    setDeleting(true);
    // SEC-2: removing a passkey needs a recent step-up.
    const step = await performStepUp();
    if (!step.ok) {
      setDeleting(false);
      setError(step.error);
      setPendingDelete(null);
      return;
    }
    const res = await deletePasskey(pendingDelete.id);
    setDeleting(false);
    if (!res.ok) {
      setError(res.error);
      setPendingDelete(null);
      return;
    }
    setItems((prev) => prev.filter((item) => item.id !== pendingDelete.id));
    setPendingDelete(null);
    setNotice("Đã xoá passkey.");
  }

  return (
    <div className="stack" data-testid="passkeys-section">
      <p className="muted text-sm">
        Passkey dùng để xác thực lại (step-up, hiệu lực 5 phút) trước các thao tác nhạy cảm như đặt hoặc thay đổi API key.
      </p>

      {unavailable ? (
        <p role="status" className="banner-warning" data-testid="passkeys-unavailable">
          Tính năng passkey chưa được cấu hình trên máy chủ.
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="banner-danger" data-testid="passkeys-error">
          {error}
        </p>
      ) : null}

      {notice ? (
        <p role="status" className="banner-info" data-testid="passkeys-notice">
          {notice}
        </p>
      ) : null}

      <form onSubmit={handleAdd} className="cluster">
        <div className="field">
          <label htmlFor="passkey-label" className="sr-only">
            Tên thiết bị passkey (tuỳ chọn)
          </label>
          <input
            id="passkey-label"
            type="text"
            className="input input-md"
            placeholder="Tên thiết bị (tuỳ chọn, vd: Touch ID)"
            maxLength={100}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            disabled={unavailable || registering}
          />
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          data-testid="add-passkey-btn"
          disabled={unavailable || registering}
        >
          {registering ? "Đang chờ xác thực..." : "Thêm passkey"}
        </button>
      </form>

      {loading ? (
        <p className="muted text-sm">Đang tải danh sách passkey...</p>
      ) : unavailable ? null : items.length === 0 ? (
        <p className="muted text-sm" data-testid="passkeys-empty">
          Bạn chưa đăng ký passkey nào.
        </p>
      ) : (
        <TableWrap label="Danh sách passkey đã đăng ký">
          <table>
            <thead>
              <tr>
                <th scope="col">Thiết bị</th>
                <th scope="col">Loại kết nối</th>
                <th scope="col">Ngày tạo</th>
                <th scope="col">Dùng gần nhất</th>
                <th scope="col">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} data-testid={`passkey-row-${item.id}`}>
                  <td>{item.label ?? "Passkey"}</td>
                  <td>{item.transports.length > 0 ? item.transports.join(", ") : "—"}</td>
                  <td className="tabular-nums">{formatDateTime(item.createdAt)}</td>
                  <td className="tabular-nums">
                    {item.lastUsedAt ? formatDateTime(item.lastUsedAt) : "Chưa sử dụng"}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      data-testid={`delete-passkey-${item.id}`}
                      onClick={() => setPendingDelete(item)}
                    >
                      Xoá
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Xoá passkey?"
        message="Sau khi xoá, passkey này sẽ không còn dùng được để xác thực lại. Bạn có thể đăng ký passkey mới bất kỳ lúc nào."
        confirmLabel="Xoá passkey"
        cancelLabel="Không"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
