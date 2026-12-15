import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt = "AgentBridge AI — AI customer support platform";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "88px",
          background: "linear-gradient(135deg, #07111f 0%, #142b52 58%, #1d4ed8 100%)",
          color: "#f8fafc",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: 5, color: "#93c5fd" }}>AI CUSTOMER SUPPORT</div>
        <div style={{ fontSize: 82, fontWeight: 800, marginTop: 28, letterSpacing: -3 }}>AgentBridge AI</div>
        <div style={{ fontSize: 36, lineHeight: 1.35, marginTop: 24, maxWidth: 940, color: "#dbeafe" }}>
          Build, deploy, and manage intelligent support agents.
        </div>
        <div style={{ display: "flex", marginTop: 64, fontSize: 24, color: "#bfdbfe" }}>One platform. Connected conversations.</div>
      </div>
    ),
    { ...size },
  );
}
