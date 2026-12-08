// Simulator registry — resolves an ExternalSystem to its adapter.
// Both systems are simulated in this phase; a real adapter is added
// here later without touching the sync service.
import type { IntegrationAdapter } from "../adapter";
import { mgcrAdapter, MGCR_SYSTEM_NAME } from "./maple-grove";
import { northviewAdapter, NORTHVIEW_SYSTEM_NAME } from "./northview";

export function adapterForSystem(systemName: string): IntegrationAdapter | null {
  if (systemName === NORTHVIEW_SYSTEM_NAME) return northviewAdapter;
  if (systemName === MGCR_SYSTEM_NAME) return mgcrAdapter;
  return null;
}

export { NORTHVIEW_SYSTEM_NAME, MGCR_SYSTEM_NAME };
