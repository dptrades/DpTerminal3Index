"use client";

import React, { useState } from "react";

interface ScoreHistorySparklineProps {
  history: number[];
  currentScore: number;
}

const SVG_WIDTH = 200;
const SVG_HEIGHT = 48;
const PADDING_Y = 6;

const ScoreHistorySparkline: React.FC<ScoreHistorySparklineProps> = ({ history, currentScore }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!history || history.length < 2) return null;

  const trend = history[history.length - 1] - history[history.length - 2];
  const strokeColor = currentScore >= 60 ? "#00FF94" : currentScore >= 40 ? "#FFB800" : "#FF2E2E";

  const minVal = Math.min(...history);
  const maxVal = Math.max(...history);
  const range = maxVal - minVal;

  const points = history.map((score, idx) => {
    const x = (idx / (history.length - 1)) * SVG_WIDTH;
    const y =
      range === 0
        ? SVG_HEIGHT / 2
        : PADDING_Y + ((maxVal - score) / range) * (SVG_HEIGHT - PADDING_Y * 2);
    return { x, y, score };
  });

  const polylinePoints = points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
  const hoveredPoint = hoveredIdx !== null ? points[hoveredIdx] : null;
  const colWidth = SVG_WIDTH / history.length;

  return (
    <div className="mt-4 w-full flex flex-col gap-2">
      <div className="flex items-center justify-between px-1">
        <span className="text-[10px] uppercase tracking-widest text-white/60 font-bold">Score History</span>
        <span className={`text-[10px] font-bold ${trend >= 0 ? "text-[#00FF94]" : "text-[#FF2E2E]"}`}>
          {trend >= 0 ? "▲" : "▼"} {Math.abs(trend)} pts
        </span>
      </div>
      <div className="relative h-12 w-full" onMouseLeave={() => setHoveredIdx(null)}>
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          preserveAspectRatio="none"
          className="h-12 w-full overflow-visible"
          role="img"
          aria-label="Score history sparkline"
        >
          <polyline
            points={polylinePoints}
            fill="none"
            stroke={strokeColor}
            strokeWidth={1.75}
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {hoveredPoint && (
            <circle
              cx={hoveredPoint.x}
              cy={hoveredPoint.y}
              r={3}
              fill={strokeColor}
              stroke="#0B0F17"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          )}
          {points.map((p, idx) => {
            const left = Math.max(0, p.x - colWidth / 2);
            const width = idx === 0 || idx === points.length - 1 ? colWidth / 2 : colWidth;
            const x = idx === points.length - 1 ? SVG_WIDTH - colWidth / 2 : left;
            return (
              <rect
                key={idx}
                x={x}
                y={0}
                width={width}
                height={SVG_HEIGHT}
                fill="transparent"
                onMouseEnter={() => setHoveredIdx(idx)}
              />
            );
          })}
        </svg>
        {hoveredPoint && hoveredIdx !== null && (
          <div
            className="pointer-events-none absolute -top-6 -translate-x-1/2 bg-[#0B0F17] border border-white/10 rounded-lg px-2 py-0.5 text-[10px] text-white font-bold shadow"
            style={{ left: `${(hoveredPoint.x / SVG_WIDTH) * 100}%` }}
          >
            {hoveredPoint.score}
          </div>
        )}
      </div>
    </div>
  );
};

export default ScoreHistorySparkline;
