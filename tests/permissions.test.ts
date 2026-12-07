import { describe, expect, it } from "vitest";
import {
  hasPermission,
  requirePermission,
  ROLE_PERMISSION_MATRIX,
  PermissionDeniedError,
} from "../src/lib/permissions";

describe("capability matrix (HCM shape, server-enforced)", () => {
  it("Organization Admin holds every permission in the matrix", () => {
    for (const perm of ROLE_PERMISSION_MATRIX["Organization Admin"]) {
      expect(hasPermission(["Organization Admin"], perm.resource, perm.action)).toBe(true);
    }
    // Admin bypass: even a resource not listed is allowed.
    expect(hasPermission(["Organization Admin"], "anything", "delete")).toBe(true);
  });

  it("Auditor is read-only: reads + audit export, nothing else", () => {
    expect(hasPermission(["Auditor"], "audit", "read")).toBe(true);
    expect(hasPermission(["Auditor"], "audit", "export")).toBe(true);
    expect(hasPermission(["Auditor"], "tasks", "create")).toBe(false);
    expect(hasPermission(["Auditor"], "facilities", "update")).toBe(false);
    expect(hasPermission(["Auditor"], "users", "delete")).toBe(false);
  });

  it("Care Staff can work tasks but cannot manage facilities or export audit", () => {
    expect(hasPermission(["Care Staff"], "tasks", "create")).toBe(true);
    expect(hasPermission(["Care Staff"], "tasks", "update")).toBe(true);
    expect(hasPermission(["Care Staff"], "facilities", "create")).toBe(false);
    expect(hasPermission(["Care Staff"], "audit", "read")).toBe(false);
    expect(hasPermission(["Care Staff"], "audit", "export")).toBe(false);
  });

  it("Clinician can create tasks and documents but cannot delete or approve workflows", () => {
    expect(hasPermission(["Clinician"], "tasks", "create")).toBe(true);
    expect(hasPermission(["Clinician"], "documents", "create")).toBe(true);
    expect(hasPermission(["Clinician"], "tasks", "delete")).toBe(false);
    expect(hasPermission(["Clinician"], "workflows", "approve")).toBe(false);
  });

  it("Reception can create tasks and documents but cannot touch facilities", () => {
    expect(hasPermission(["Reception"], "tasks", "create")).toBe(true);
    expect(hasPermission(["Reception"], "facilities", "create")).toBe(false);
  });

  it("Facility Manager can update their facility and approve workflows but cannot create facilities or manage users", () => {
    expect(hasPermission(["Facility Manager"], "facilities", "read")).toBe(true);
    expect(hasPermission(["Facility Manager"], "facilities", "update")).toBe(true);
    // Creating a whole facility is an Organization Admin job.
    expect(hasPermission(["Facility Manager"], "facilities", "create")).toBe(false);
    expect(hasPermission(["Facility Manager"], "locations", "create")).toBe(true);
    expect(hasPermission(["Facility Manager"], "workflows", "approve")).toBe(true);
    expect(hasPermission(["Facility Manager"], "users", "create")).toBe(false);
    expect(hasPermission(["Facility Manager"], "audit", "export")).toBe(false);
  });

  it("deny by default: no role = no access; unknown role = no access", () => {
    expect(hasPermission([], "tasks", "read")).toBe(false);
    expect(hasPermission(["Nobody"], "tasks", "read")).toBe(false);
    expect(hasPermission([], "audit", "export")).toBe(false);
  });

  it("requirePermission throws PermissionDeniedError on denial", () => {
    expect(() => requirePermission(["Care Staff"], "facilities", "delete")).toThrow(PermissionDeniedError);
    expect(() => requirePermission(["Auditor"], "tasks", "create")).toThrow(PermissionDeniedError);
    expect(() => requirePermission(["Clinician"], "tasks", "create")).not.toThrow();
  });

  it("a caller with several roles may act if ANY role may", () => {
    expect(hasPermission(["Care Staff", "Auditor"], "audit", "read")).toBe(true);
    expect(hasPermission(["Care Staff", "Auditor"], "tasks", "create")).toBe(true);
    expect(hasPermission(["Care Staff", "Auditor"], "facilities", "delete")).toBe(false);
  });
});
