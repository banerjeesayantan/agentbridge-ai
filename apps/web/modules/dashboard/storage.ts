import { createJSONStorage } from "jotai/utils";
import type { Doc } from "@workspace/backend/_generated/dataModel";

const LEGACY_STATUS_FILTER_KEY = "echo-status-filter";

// Preserve the user's existing dashboard filter during the storage-key rename.
export const dashboardStorage = createJSONStorage<Doc<"conversations">["status"] | "all">(() => ({
  getItem(key: string) {
    const currentValue = localStorage.getItem(key);
    if (currentValue !== null) {
      if (key === "agentbridge-status-filter") {
        localStorage.removeItem(LEGACY_STATUS_FILTER_KEY);
      }
      return currentValue;
    }

    if (key !== "agentbridge-status-filter") return null;

    const legacyValue = localStorage.getItem(LEGACY_STATUS_FILTER_KEY);
    if (legacyValue !== null) {
      localStorage.setItem(key, legacyValue);
      localStorage.removeItem(LEGACY_STATUS_FILTER_KEY);
    }
    return legacyValue;
  },
  setItem(key: string, value: string) {
    localStorage.setItem(key, value);
    if (key === "agentbridge-status-filter") {
      localStorage.removeItem(LEGACY_STATUS_FILTER_KEY);
    }
  },
  removeItem(key: string) {
    localStorage.removeItem(key);
    if (key === "agentbridge-status-filter") {
      localStorage.removeItem(LEGACY_STATUS_FILTER_KEY);
    }
  },
}));
