import React from "react";

// A drawn browser bar, so the real one (tabs, bookmarks, extensions, long addresses) is never captured.
export const BrowserBar: React.FC<{ width: number; height: number; title?: string; url?: string }> = ({ width, height, title = "", url = "" }) => {
  const u = height / 88;
  const font = "-apple-system, system-ui, sans-serif";
  const icon = (d: string, x: number) => (
    <svg key={x} viewBox="0 0 16 16" style={{ position: "absolute", left: x * u, top: 13 * u, width: 18 * u, height: 18 * u }}>
      <path d={d} fill="none" stroke="#e4d9e0" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <div style={{ position: "absolute", left: 0, top: 0, width, height, background: "#2a1722", fontFamily: font, color: "#f3ecf0" }}>
      {["#ff5f57", "#febc2e", "#28c840"].map((c, i) => (
        <div key={c} style={{ position: "absolute", left: (16 + i * 20) * u, top: 15 * u, width: 12 * u, height: 12 * u, borderRadius: "50%", background: c }} />
      ))}
      <div style={{ position: "absolute", left: 92 * u, top: 7 * u, width: 240 * u, height: 37 * u, background: "#432837", borderRadius: `${10 * u}px ${10 * u}px 0 0`, fontSize: 12.5 * u, lineHeight: `${35 * u}px`, padding: `0 ${14 * u}px`, boxSizing: "border-box", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{title}</div>
      <div style={{ position: "absolute", left: 0, top: 43 * u, width, height: 45 * u, background: "#432837" }}>
        {icon("M13 8H3M7 4L3 8l4 4", 14)}
        {icon("M3 8h10M9 4l4 4-4 4", 48)}
        {icon("M13 8a5 5 0 1 1-1.5-3.6M13 2.5V5h-2.500", 82)}
        <div style={{ position: "absolute", left: 116 * u, right: 20 * u, top: 6 * u, height: 32 * u, borderRadius: 16 * u, background: "#2a1722", fontSize: 14 * u, lineHeight: `${32 * u}px`, padding: `0 ${16 * u}px`, whiteSpace: "nowrap", overflow: "hidden" }}>{url}</div>
      </div>
    </div>
  );
};
