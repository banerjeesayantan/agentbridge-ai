import { createJSONStorage } from "jotai/utils";
import type { Id } from "@workspace/backend/_generated/dataModel";

const LEGACY_CONTACT_SESSION_PREFIX = "echo_contact_session_";
const CONTACT_SESSION_PREFIX = "agentbridge_contact_session_";

const legacyKeyFor = (key: string) =>
  key.startsWith(CONTACT_SESSION_PREFIX)
    ? `${LEGACY_CONTACT_SESSION_PREFIX}${key.slice(CONTACT_SESSION_PREFIX.length)}`
    : null;

// Move existing contact-session IDs forward so current visitors keep their sessions.
export const widgetStorage = createJSONStorage<Id<"contactSessions"> | null>(() => ({
  getItem(key: string) {
    const currentValue = localStorage.getItem(key);
    const legacyKey = legacyKeyFor(key);

    if (currentValue !== null) {
      if (legacyKey) localStorage.removeItem(legacyKey);
      return currentValue;
    }

    if (!legacyKey) return null;

    const legacyValue = localStorage.getItem(legacyKey);
    if (legacyValue !== null) {
      localStorage.setItem(key, legacyValue);
      localStorage.removeItem(legacyKey);
    }
    return legacyValue;
  },
  setItem(key: string, value: string) {
    localStorage.setItem(key, value);
    const legacyKey = legacyKeyFor(key);
    if (legacyKey) localStorage.removeItem(legacyKey);
  },
  removeItem(key: string) {
    localStorage.removeItem(key);
    const legacyKey = legacyKeyFor(key);
    if (legacyKey) localStorage.removeItem(legacyKey);
  },
}));
