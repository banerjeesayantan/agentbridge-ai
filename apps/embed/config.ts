const rawWidgetUrl = import.meta.env.VITE_WIDGET_URL?.trim() ?? "";
const rawBootstrapUrl = import.meta.env.VITE_WIDGET_BOOTSTRAP_URL?.trim() ?? "";

function validateProductionUrl(value: string, name: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(\`\${name} must be a valid absolute URL in production builds.\`);
  }
  if (url.protocol !== "https:") {
    throw new Error(\`\${name} must use HTTPS in production builds.\`);
  }
  return url;
}

if (import.meta.env.PROD) {
  if (!rawWidgetUrl) {
    throw new Error("VITE_WIDGET_URL must be configured for production builds.");
  }
  if (!rawBootstrapUrl) {
    throw new Error("VITE_WIDGET_BOOTSTRAP_URL must be configured for production builds.");
  }

  validateProductionUrl(rawWidgetUrl, "VITE_WIDGET_URL");
  const bootstrapUrl = validateProductionUrl(rawBootstrapUrl, "VITE_WIDGET_BOOTSTRAP_URL");
  if (bootstrapUrl.pathname.replace(/\/+$/, "") !== "/widget/bootstrap") {
    throw new Error("VITE_WIDGET_BOOTSTRAP_URL must end with /widget/bootstrap.");
  }
}

export const EMBED_CONFIG = {
  WIDGET_URL: rawWidgetUrl || "http://localhost:3001",
  BOOTSTRAP_URL: rawBootstrapUrl,
  DEFAULT_ORG_ID: "org_3L56300Ir3DhbH165p8PPdxt0XA",
  DEFAULT_POSITION: "bottom-right" as const,
};
