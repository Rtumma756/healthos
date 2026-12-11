// HealthOS permission model — HCM capability-matrix shape (#18), rebuilt
// as SERVER enforcement. The matrix is the human-readable source; every
// API route and every mutation calls hasPermission()/requirePermission()
// before touching the database. Client-side gates are UX hints only.
// Least-privilege defaults: a new user sees NOTHING until assigned a
// role (no role = no access); facility access further narrows what a
// user can see (see src/lib/access.ts).
// Never the DocketCA persona model (#34, D) — that enforces nothing.
//
// Roles (built-ins seeded per organisation):
//   Organization Admin, Facility Manager, Clinician, Care Staff,
//   Reception, Auditor (read-only).
// "Auditor" is the read-only role: it may read the audit log and export
// it (after MFA step-up); it may change nothing.

export const ROLES = [
  "Organization Admin",
  "Facility Manager",
  "Clinician",
  "Care Staff",
  "Reception",
  "Auditor",
] as const;

export type RoleName = (typeof ROLES)[number];

export const RESOURCES = [
  "organizations",
  "facilities",
  "locations",
  "departments",
  "users",
  "roles",
  "tasks",
  "documents",
  "workflows",
  "referrals",
  "observations",
  "handovers",
  "residents",
  "audit",
  "notifications",
  "integrations",
  "voice",
] as const;

export type Resource = (typeof RESOURCES)[number];

export const ACTIONS = ["read", "create", "update", "delete", "approve", "export"] as const;
export type Action = (typeof ACTIONS)[number];

export interface RolePermission {
  resource: Resource;
  action: Action;
  level: "organisation" | "facility";
}

const READ = (resource: Resource, level: RolePermission["level"] = "organisation"): RolePermission => ({ resource, action: "read", level });
const CREATE = (resource: Resource, level: RolePermission["level"] = "organisation"): RolePermission => ({ resource, action: "create", level });
const UPDATE = (resource: Resource, level: RolePermission["level"] = "organisation"): RolePermission => ({ resource, action: "update", level });
const DEL = (resource: Resource, level: RolePermission["level"] = "organisation"): RolePermission => ({ resource, action: "delete", level });
const APPROVE = (resource: Resource, level: RolePermission["level"] = "organisation"): RolePermission => ({ resource, action: "approve", level });
const EXPORT = (resource: Resource, level: RolePermission["level"] = "organisation"): RolePermission => ({ resource, action: "export", level });

// The capability matrix. A role NOT listed for a resource/action has NO
// access — least privilege by default.
export const ROLE_PERMISSION_MATRIX: Record<RoleName, RolePermission[]> = {
  "Organization Admin": [
    READ("organizations"), UPDATE("organizations"),
    READ("facilities"), CREATE("facilities"), UPDATE("facilities"), DEL("facilities"),
    READ("locations", "facility"), CREATE("locations", "facility"), UPDATE("locations", "facility"), DEL("locations", "facility"),
    READ("departments", "facility"), CREATE("departments", "facility"), UPDATE("departments", "facility"), DEL("departments", "facility"),
    READ("users"), CREATE("users"), UPDATE("users"), DEL("users"),
    READ("roles"), CREATE("roles"), UPDATE("roles"),
    READ("tasks", "facility"), CREATE("tasks", "facility"), UPDATE("tasks", "facility"), DEL("tasks", "facility"),
    READ("documents", "facility"), CREATE("documents", "facility"), UPDATE("documents", "facility"), DEL("documents", "facility"),
    READ("workflows"), CREATE("workflows"), UPDATE("workflows"), APPROVE("workflows"),
    READ("referrals"), CREATE("referrals"), UPDATE("referrals"),
    READ("observations"), CREATE("observations"), UPDATE("observations"), APPROVE("observations"),
    READ("handovers"), CREATE("handovers"), APPROVE("handovers"),
    READ("residents"),
    READ("audit"), EXPORT("audit"),
    READ("notifications"), UPDATE("notifications"),
    READ("integrations"), CREATE("integrations"), UPDATE("integrations"),
    READ("voice"), CREATE("voice"), UPDATE("voice"), APPROVE("voice"),
  ],
  "Facility Manager": [
    READ("organizations"),
    READ("facilities", "facility"), UPDATE("facilities", "facility"),
    READ("locations", "facility"), CREATE("locations", "facility"), UPDATE("locations", "facility"),
    READ("departments", "facility"), CREATE("departments", "facility"), UPDATE("departments", "facility"),
    READ("users"),
    READ("roles"),
    READ("tasks", "facility"), CREATE("tasks", "facility"), UPDATE("tasks", "facility"), DEL("tasks", "facility"),
    READ("documents", "facility"), CREATE("documents", "facility"), UPDATE("documents", "facility"),
    READ("workflows"), CREATE("workflows"), UPDATE("workflows"), APPROVE("workflows"),
    READ("referrals", "facility"), CREATE("referrals", "facility"), UPDATE("referrals", "facility"),
    READ("observations", "facility"), CREATE("observations", "facility"), UPDATE("observations", "facility"), APPROVE("observations", "facility"),
    READ("handovers", "facility"), CREATE("handovers", "facility"), APPROVE("handovers", "facility"),
    READ("residents", "facility"),
    READ("audit"),
    READ("notifications"), UPDATE("notifications"),
    READ("integrations"), UPDATE("integrations", "facility"),
    READ("voice", "facility"), CREATE("voice", "facility"), APPROVE("voice", "facility"),
  ],
  Clinician: [
    READ("organizations"),
    READ("facilities", "facility"),
    READ("locations", "facility"),
    READ("departments", "facility"),
    READ("users"),
    READ("tasks", "facility"), CREATE("tasks", "facility"), UPDATE("tasks", "facility"),
    READ("documents", "facility"), CREATE("documents", "facility"),
    READ("workflows"),
    READ("referrals", "facility"),
    READ("observations", "facility"), CREATE("observations", "facility"),
    READ("handovers", "facility"), APPROVE("handovers", "facility"),
    READ("residents", "facility"),
    READ("notifications"), UPDATE("notifications"),
    READ("integrations", "facility"),
    READ("voice", "facility"), CREATE("voice", "facility"),
  ],
  "Care Staff": [
    READ("organizations"),
    READ("facilities", "facility"),
    READ("locations", "facility"),
    READ("departments", "facility"),
    READ("tasks", "facility"), CREATE("tasks", "facility"), UPDATE("tasks", "facility"),
    READ("documents", "facility"),
    READ("workflows"),
    READ("referrals", "facility"),
    READ("observations", "facility"), CREATE("observations", "facility"),
    READ("handovers", "facility"), APPROVE("handovers", "facility"),
    READ("residents", "facility"),
    READ("notifications"), UPDATE("notifications"),
    READ("integrations", "facility"),
    READ("voice", "facility"), CREATE("voice", "facility"),
  ],
  Reception: [
    READ("organizations"),
    READ("facilities", "facility"),
    READ("locations", "facility"),
    READ("departments", "facility"),
    READ("tasks", "facility"), CREATE("tasks", "facility"), UPDATE("tasks", "facility"),
    READ("documents", "facility"), CREATE("documents", "facility"),
    READ("workflows"),
    READ("referrals", "facility"),
    READ("observations", "facility"),
    READ("handovers", "facility"),
    READ("residents", "facility"),
    READ("notifications"), UPDATE("notifications"),
    READ("integrations", "facility"),
    READ("voice", "facility"),
  ],
  Auditor: [
    READ("organizations"),
    READ("facilities"),
    READ("locations"),
    READ("departments"),
    READ("users"),
    READ("roles"),
    READ("tasks"),
    READ("documents"),
    READ("workflows"),
    READ("referrals"),
    READ("observations"),
    READ("handovers"),
    READ("residents"),
    READ("audit"),
    EXPORT("audit"),
    READ("notifications"),
    READ("integrations"),
    READ("voice"),
  ],
};

export function hasPermission(
  roles: string[],
  resource: string,
  action: string,
  level?: RolePermission["level"],
): boolean {
  if (roles.includes("Organization Admin")) return true;
  for (const role of roles) {
    const perms = ROLE_PERMISSION_MATRIX[role as RoleName] || [];
    if (perms.some((p) => p.resource === resource && p.action === action && (!level || p.level === level))) {
      return true;
    }
  }
  return false;
}

export class PermissionDeniedError extends Error {
  constructor(
    public readonly action: string,
    public readonly reason: string = "Your role does not allow this. Ask your Organization Admin if you need access.",
  ) {
    super(`Permission denied: ${action} — ${reason}`);
    this.name = "PermissionDeniedError";
  }
}

/** Throw unless the caller's roles may perform the action. Use on every mutation path. */
export function requirePermission(roles: string[], resource: string, action: string): void {
  if (roles.some((r) => hasPermission([r], resource, action))) return;
  throw new PermissionDeniedError(`${resource}.${action}`);
}
