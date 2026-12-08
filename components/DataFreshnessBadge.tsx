"use client";

import React from "react";
import { RefreshCw } from "lucide-react";

export type FreshnessStatus = "LIVE" | "POST_CLOSE" | "CACHED";

export interface FreshnessMeta {
  updatedAt: Date;
  freshness: FreshnessStatus;
  source: string | null;
}

export function readFreshnessHeaders(res: Response): FreshnessMeta {
  const rawDate = res.headers.get("X-Data-Updated-At");
  const parsed = rawDate ? new Date(rawDate) : null;
  const updatedAt = parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date();

  const rawFreshness = res.headers.get("X-Data-Freshness");
  const freshness: FreshnessStatus =
    rawFreshness === "LIVE" || rawFreshness === "POST_CLOSE" || rawFreshness === "CACHED"
      ? rawFreshness
      : "CACHED";

  const source = res.headers.get("X-Data-Source");
  return { updatedAt, freshness, source };
}

interface DataFreshnessBadgeProps {
  updatedAt: Date | null;
  freshness?: FreshnessStatus | string | null;
  source?: string | null;
  onRefresh?: () => void;
  refreshing?: boolean;
  compact?: boolean;
}

export default function DataFreshnessBadge({
  updatedAt,
  freshness,
  source,
  onRefresh,
  refreshing = false,
  compact = false,
}: DataFreshnessBadgeProps) {
  const normalized: FreshnessStatus =
    freshness === "LIVE" || freshness === "POST_CLOSE" || freshness === "CACHED"
      ? freshness
      : "CACHED";

  const badgeCfg =
    normalized === "LIVE"
      ? {
          dotClass: "bg-emerald-400 animate-pulse",
          textClass: "text-emerald-300",
          label: "LIVE",
        }
      : normalized === "POST_CLOSE"
        ? {
            dotClass: "bg-amber-400",
            textClass: "text-amber-300",
            label: "LAST CLOSE",
          }
        : {
            dotClass: "bg-sky-400",
            textClass: "text-sky-300",
            label: "CACHED",
          };

  const formattedTime = updatedAt
    ? updatedAt.toLocaleTimeString("en-US", {
        timeZone: "America/New_York",
        hour: "numeric",
        minute: "2-digit",
      })
    : null;

  return (
    <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/5 border border-white/10 text-[10px] font-mono text-gray-300">
      <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${badgeCfg.dotClass}`} />
        <span className={badgeCfg.textClass}>{badgeCfg.label}</span>
      </span>

      {formattedTime && (
        <span className="text-gray-300">Updated {formattedTime} ET</span>
      )}

      {!compact && source && (
        <span className="hidden sm:inline text-gray-400 truncate max-w-[200px]">
          · {source}
        </span>
      )}

      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          title="Refresh data (2m cooldown)"
          aria-label="Refresh data"
          className="ml-0.5 p-0.5 rounded text-gray-300 hover:text-white hover:bg-white/10 disabled:opacity-50 transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`} />
        </button>
      )}
    </div>
  );
}
