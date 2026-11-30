import { useEffect, useState } from "react";
import API from "../services/api";

const DEFAULT_BRANDING = {
  blindEvaluationMode: true,
  platformName: "ComplaintSync",
  institutionName: "Smart Campus Institution",
  headerSubtitle: "Smart Campus Governance & Wayfinding",
  institutionCode: "CAMPUS",
  allowedDomain: "campus.edu",
  demoLabels: {
    student: "Evaluator Student (Demo)",
    staff: "Campus Facilities Lead (Demo)",
    admin: "Campus Governance Admin (Demo)",
  },
};

let cachedBranding = null;
let inflightPromise = null;
const listeners = new Set();

function syncDocumentTitle(branding) {
  if (typeof document === "undefined" || !branding) return;
  const name = branding.platformName || "ComplaintSync";
  const subtitle = branding.headerSubtitle || "Smart Campus Grievance Platform";
  document.title = `${name} — ${subtitle}`;
}

export function broadcastBrandingUpdate(next) {
  cachedBranding = next ? { ...DEFAULT_BRANDING, ...next } : DEFAULT_BRANDING;
  syncDocumentTitle(cachedBranding);
  for (const fn of listeners) {
    try {
      fn(cachedBranding);
    } catch {
      // ignore
    }
  }
}

export async function refreshInstitutionBranding() {
  try {
    const res = await API.get("/public/branding", {
      headers: { "Cache-Control": "no-cache" },
    });
    if (res.data?.success && res.data?.data) {
      broadcastBrandingUpdate(res.data.data);
      return res.data.data;
    }
  } catch {
    // keep current branding if offline
  }
  return cachedBranding || DEFAULT_BRANDING;
}

export default function useInstitutionBranding() {
  const [branding, setBranding] = useState(cachedBranding || DEFAULT_BRANDING);

  useEffect(() => {
    let active = true;
    listeners.add(setBranding);

    if (cachedBranding) {
      syncDocumentTitle(cachedBranding);
    } else {
      if (!inflightPromise) {
        inflightPromise = API.get("/public/branding")
          .then((res) => {
            if (res.data?.success && res.data?.data) {
              broadcastBrandingUpdate(res.data.data);
            }
          })
          .catch(() => {
            // keep safe defaults
          })
          .finally(() => {
            inflightPromise = null;
          });
      }
    }

    const handleBrandingUpdated = () => {
      if (!active) return;
      refreshInstitutionBranding();
    };

    window.addEventListener("branding-updated", handleBrandingUpdated);

    return () => {
      active = false;
      listeners.delete(setBranding);
      window.removeEventListener("branding-updated", handleBrandingUpdated);
    };
  }, []);

  return branding;
}
