// HealthOS residents service — the dedicated patient/resident screen.
//
// A resident/patient reference is NAME + ROOM + AGE ONLY (Phase 3
// §9.7, Phase 4 §4): no date of birth, no health-card number, no
// chart number, no clinical fields are stored on these models and
// none are ever selected or returned here. HealthOS integrates with
// existing systems and is NOT the authoritative clinical record —
// the clinic or care home's own system holds the clinical record.
// This screen is a reference index: one unified list of the existing
// ClinicPatientReference + LtcResidentReference rows, and a detail
// page that links out (read-only) to the resident's existing
// referrals, observations and handovers. No new tables, no clinical
// record features, no scheduling.
//
// Tenant isolation: every read is organisation-scoped and
// facility-scoped like every other record (facilityIdsFor). A
// cross-organisation id is refused (TenantAccessError), never
// silently shown; a no-role user sees nothing.
import type { PrismaClient } from "@prisma/client";
import type { SessionContext } from "../auth";
import { hasPermission, PermissionDeniedError } from "../permissions";
import { facilityIdsFor, requireFacilityAccess, requireOrgAccess } from "../access";


export type ResidentKind = "clinic" | "ltc";

/** The boundary wording shown on both residents screens (Phase 3
 *  §9.7, Phase 4 §4). One shared constant so the two pages can
 *  never drift apart. */
export const RESIDENTS_BOUNDARY_NOTE =
  "HealthOS is not the clinical record. These are name, room and age references only — the clinic or care home's own system holds the clinical record. No date of birth, health-card number or chart number is stored or shown here.";

export interface ResidentListFilters {
  q?: string;
  /** "clinic" = clinic patients, "ltc" = LTC residents, "" = both. */
  type?: string;
  facilityId?: string;
}

export interface ResidentListRow {
  id: string;
  kind: ResidentKind;
  displayName: string;
  ageYears: number | null;
  /** Room label (LTC residents only; clinic patients have none). */
  roomLabel: string | null;
  facilityId: string | null;
  facilityName: string;
  referralsCount: number;
  observationsCount: number;
  handoversCount: number;
}

export interface ResidentReferralLink {
  id: string;
  referenceNo: string;
  referredTo: string;
  referringPhysician: string;
  reason: string;
  urgency: string;
  status: string;
  referralDate: Date;
  followUpsCount: number;
}

export interface ResidentAppointmentLink {
  id: string;
  referralId: string;
  referralReferenceNo: string;
  specialistName: string;
  scheduledAt: Date;
  location: string | null;
  status: string;
}

export interface ResidentObservationLink {
  id: string;
  topics: string[];
  flags: string[];
  attentionLevel: string;
  status: string;
  recordedAt: Date;
}

export interface ResidentHandoverLink {
  id: string;
  shiftDate: Date;
  outgoingShift: string;
  incomingShift: string;
  status: string;
  boundaryAt: Date;
}

export type ResidentDetail =
  | {
      kind: "clinic";
      id: string;
      displayName: string;
      ageYears: number | null;
      roomLabel: null;
      facilityId: string | null;
      facilityName: string;
      sourceSystem: string | null;
      createdAt: Date;
      referrals: ResidentReferralLink[];
      appointments: ResidentAppointmentLink[];
    }
  | {
      kind: "ltc";
      id: string;
      displayName: string;
      ageYears: number | null;
      roomLabel: string | null;
      facilityId: string;
      facilityName: string;
      sourceSystem: string | null;
      createdAt: Date;
      observations: ResidentObservationLink[];
      handovers: ResidentHandoverLink[];
    };

/** The source system a reference came from, for display only. The
 *  source-system id (externalId) is deliberately NOT exposed: it
 *  reads like a chart number, and this screen shows name + room +
 *  age only. */
export function provenanceSourceSystem(provenance: unknown): string | null {
  if (!provenance || typeof provenance !== "object") return null;
  const sourceSystem = (provenance as { sourceSystem?: unknown }).sourceSystem;
  return typeof sourceSystem === "string" && sourceSystem.trim() ? sourceSystem : null;
}

/**
 * One unified list: clinic patients + LTC residents the caller may
 * see, filterable by facility and by type. Read-only; returns [] for
 * a caller without residents.read (same shape as listObservations).
 */
export async function listResidents(
  db: PrismaClient,
  ctx: SessionContext,
  filters: ResidentListFilters = {},
): Promise<ResidentListRow[]> {
  if (!hasPermission(ctx.user.roles, "residents", "read")) return [];
  const allowed = await facilityIdsFor(db, ctx);
  const type = filters.type === "clinic" || filters.type === "ltc" ? filters.type : "";
  const facilityFilter = filters.facilityId && allowed.includes(filters.facilityId) ? filters.facilityId : "";

  const [patients, residents] = await Promise.all([
    type === "ltc"
      ? []
      : db.clinicPatientReference.findMany({
          // Clinic patients may be org-level (facilityId NULL) until
          // assigned — same OR shape as taskScope, so an org-wide
          // patient is not dropped by SQL IN never matching NULL.
          where: {
            organizationId: ctx.user.organizationId,
            OR: [{ facilityId: { in: allowed } }, { facilityId: null }],
            ...(facilityFilter ? { facilityId: facilityFilter } : {}),
          },
          orderBy: { displayName: "asc" },
          include: {
            facility: { select: { name: true } },
            _count: { select: { referrals: true } },
          },
        }),
    type === "clinic"
      ? []
      : db.ltcResidentReference.findMany({
          where: {
            organizationId: ctx.user.organizationId,
            facilityId: { in: allowed },
            ...(facilityFilter ? { facilityId: facilityFilter } : {}),
          },
          orderBy: { displayName: "asc" },
          include: {
            facility: { select: { name: true } },
            _count: { select: { observations: true } },
          },
        }),
  ]);

  // Handovers per LTC resident: a handover is linked to a resident
  // when any of its compiled items names one of the resident's
  // observations. Distinct handovers per resident, counted live.
  const residentIds = residents.map((r) => r.id);
  const handoversByResident = new Map<string, number>();
  if (residentIds.length > 0) {
    const observationRows = await db.ltcObservation.findMany({
      where: { organizationId: ctx.user.organizationId, residentReferenceId: { in: residentIds } },
      select: { id: true, residentReferenceId: true },
    });
    const obsIdsByResident = new Map<string, string[]>();
    for (const o of observationRows) {
      const list = obsIdsByResident.get(o.residentReferenceId) ?? [];
      list.push(o.id);
      obsIdsByResident.set(o.residentReferenceId, list);
    }
    const allObsIds = observationRows.map((o) => o.id);
    if (allObsIds.length > 0) {
      const items = await db.ltcHandoverItem.findMany({
        where: { organizationId: ctx.user.organizationId, linkedObservationIds: { hasSome: allObsIds } },
        select: { handoverId: true, linkedObservationIds: true },
      });
      const handoverIdsByResident = new Map<string, Set<string>>();
      for (const item of items) {
        for (const [residentId, obsIds] of obsIdsByResident) {
          if (item.linkedObservationIds.some((id) => obsIds.includes(id))) {
            const set = handoverIdsByResident.get(residentId) ?? new Set<string>();
            set.add(item.handoverId);
            handoverIdsByResident.set(residentId, set);
          }
        }
      }
      for (const [residentId, set] of handoverIdsByResident) {
        handoversByResident.set(residentId, set.size);
      }
    }
  }

  const q = (filters.q ?? "").trim().toLowerCase();
  const rows: ResidentListRow[] = [
    ...patients.map((p) => ({
      id: p.id,
      kind: "clinic" as const,
      displayName: p.displayName,
      ageYears: p.ageYears,
      roomLabel: null,
      facilityId: p.facilityId,
      facilityName: p.facility?.name ?? "—",
      referralsCount: p._count.referrals,
      observationsCount: 0,
      handoversCount: 0,
    })),
    ...residents.map((r) => ({
      id: r.id,
      kind: "ltc" as const,
      displayName: r.displayName,
      ageYears: r.ageYears,
      roomLabel: r.roomLabel,
      facilityId: r.facilityId,
      facilityName: r.facility?.name ?? "—",
      referralsCount: 0,
      observationsCount: r._count.observations,
      handoversCount: handoversByResident.get(r.id) ?? 0,
    })),
  ];
  return rows
    .filter((r) =>
      q ? `${r.displayName} ${r.roomLabel ?? ""} ${r.facilityName}`.toLowerCase().includes(q) : true,
    )
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Load one resident by id (either kind). Cross-organisation ids
 *  are refused, never returned; unknown ids return null. */
export async function getResidentDetail(
  db: PrismaClient,
  ctx: SessionContext,
  residentId: string,
): Promise<ResidentDetail | null> {
  if (!hasPermission(ctx.user.roles, "residents", "read")) {
    throw new PermissionDeniedError("residents.read", "Your role does not allow reading residents.");
  }
  // Look up without the org filter first, so a cross-organisation id
  // is a refusal (TenantAccessError) rather than a silent 404 — the
  // same shape as loadObservation / loadReferral.
  const patient = await db.clinicPatientReference.findUnique({
    where: { id: residentId },
    include: { facility: { select: { name: true } } },
  });
  if (patient) {
    requireOrgAccess(ctx, patient.organizationId);
    const allowed = await facilityIdsFor(db, ctx);
    requireFacilityAccess(ctx, allowed, patient.facilityId);
    const referrals = await db.clinicReferral.findMany({
      where: { organizationId: ctx.user.organizationId, patientReferenceId: patient.id },
      orderBy: { referralDate: "desc" },
      include: { _count: { select: { followUps: true } } },
    });
    const referralIds = referrals.map((r) => r.id);
    const appointments = referralIds.length
      ? await db.clinicAppointmentReference.findMany({
          where: { organizationId: ctx.user.organizationId, referralId: { in: referralIds } },
          orderBy: { scheduledAt: "desc" },
          include: { referral: { select: { referenceNo: true } } },
        })
      : [];
    return {
      kind: "clinic",
      id: patient.id,
      displayName: patient.displayName,
      ageYears: patient.ageYears,
      roomLabel: null,
      facilityId: patient.facilityId,
      facilityName: patient.facility?.name ?? "—",
      sourceSystem: provenanceSourceSystem(patient.provenance),
      createdAt: patient.createdAt,
      referrals: referrals.map((r) => ({
        id: r.id,
        referenceNo: r.referenceNo,
        referredTo: r.referredTo,
        referringPhysician: r.referringPhysician,
        reason: r.reason,
        urgency: r.urgency,
        status: r.status,
        referralDate: r.referralDate,
        followUpsCount: r._count.followUps,
      })),
      appointments: appointments.map((a) => ({
        id: a.id,
        referralId: a.referralId,
        referralReferenceNo: a.referral.referenceNo,
        specialistName: a.specialistName,
        scheduledAt: a.scheduledAt,
        location: a.location,
        status: a.status,
      })),
    };
  }

  const resident = await db.ltcResidentReference.findUnique({
    where: { id: residentId },
    include: { facility: { select: { name: true } } },
  });
  if (!resident) return null;
  requireOrgAccess(ctx, resident.organizationId);
  const allowed = await facilityIdsFor(db, ctx);
  requireFacilityAccess(ctx, allowed, resident.facilityId);
  const observations = await db.ltcObservation.findMany({
    where: { organizationId: ctx.user.organizationId, residentReferenceId: resident.id },
    orderBy: { recordedAt: "desc" },
  });
  const obsIds = observations.map((o) => o.id);
  const items = obsIds.length
    ? await db.ltcHandoverItem.findMany({
        where: { organizationId: ctx.user.organizationId, linkedObservationIds: { hasSome: obsIds } },
        include: { handover: true },
      })
    : [];
  const handoverById = new Map(items.map((i) => [i.handover.id, i.handover]));
  const handovers = [...handoverById.values()].sort((a, b) => b.boundaryAt.getTime() - a.boundaryAt.getTime());
  return {
    kind: "ltc",
    id: resident.id,
    displayName: resident.displayName,
    ageYears: resident.ageYears,
    roomLabel: resident.roomLabel,
    facilityId: resident.facilityId,
    facilityName: resident.facility?.name ?? "—",
    sourceSystem: provenanceSourceSystem(resident.provenance),
    createdAt: resident.createdAt,
    observations: observations.map((o) => ({
      id: o.id,
      topics: o.topics,
      flags: o.flags,
      attentionLevel: o.attentionLevel,
      status: o.status,
      recordedAt: o.recordedAt,
    })),
    handovers: handovers.map((h) => ({
      id: h.id,
      shiftDate: h.shiftDate,
      outgoingShift: h.outgoingShift,
      incomingShift: h.incomingShift,
      status: h.status,
      boundaryAt: h.boundaryAt,
    })),
  };
}