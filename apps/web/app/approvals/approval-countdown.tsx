"use client";

import { useEffect, useState } from "react";

function formatDateTimeInZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
}

export function formatUtcAndVnTimestamp(iso: string): { utc: string; vn: string } | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return {
    utc: `${formatDateTimeInZone(date, "UTC")} UTC`,
    // Kept fixed to Asia/Ho_Chi_Minh (policy timezone): approval TTL deadlines belong to
    // policies/approval-policy.yaml rather than the active org's display timezone (MO-09B).
    vn: `${formatDateTimeInZone(date, "Asia/Ho_Chi_Minh")} (UTC+7)`,
  };
}

export function formatCountdownText(expiresAtIso: string, nowMs: number): string {
  const expiresMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expiresMs) || !Number.isFinite(nowMs)) {
    return "Hết hạn";
  }
  const diffMs = expiresMs - nowMs;
  if (diffMs <= 0) {
    return "Hết hạn";
  }
  const totalSeconds = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `Còn ${hours}g ${String(minutes).padStart(2, "0")}p ${String(seconds).padStart(2, "0")}s`;
}

export function ApprovalCountdown({
  expiresAt,
  initialNowMs,
}: {
  expiresAt: string;
  initialNowMs: number;
}) {
  const [nowMs, setNowMs] = useState<number>(initialNowMs);

  useEffect(() => {
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const formatted = formatUtcAndVnTimestamp(expiresAt);
  const countdown = formatCountdownText(expiresAt, nowMs);

  return (
    <span>
      <strong>{countdown}</strong>
      {formatted ? (
        <>
          {" — "}
          <span>{formatted.utc}</span>
          {" / "}
          <span>{formatted.vn}</span>
        </>
      ) : null}
    </span>
  );
}
