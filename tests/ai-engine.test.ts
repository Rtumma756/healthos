// Local AI engine — pure unit tests (no DB). The engine is rule-based
// and deterministic: classification by keyword, extraction by regex.
// Low-confidence input must go to human review, never auto-file.
import { describe, expect, it } from "vitest";
import { classifyDocumentText, extractFields, REVIEW_THRESHOLD, LOCAL_ENGINE } from "../src/lib/ai/local-engine";

describe("local document engine", () => {
  it("classifies a cardiology referral letter with high confidence", () => {
    const r = classifyDocumentText(
      "Referral letter — Cardiology. Patient: Margaret Ellis. Referred to Dr. R. Patel — Cardiology. Reason: chest pain on exertion, please see within 2 weeks.",
    );
    expect(r.classification).toBe("referral");
    expect(r.confidence).toBeGreaterThanOrEqual(REVIEW_THRESHOLD);
    expect(r.signals).toContain("referral");
  });

  it("classifies a lab summary as lab", () => {
    const r = classifyDocumentText(
      "Maple Grove Laboratory — Results. Patient: Harold Bennett. Test: Complete blood count (CBC). Hemoglobin 118 g/L. Date collected: Dec 5, 2026.",
    );
    expect(r.classification).toBe("lab");
    expect(r.confidence).toBeGreaterThanOrEqual(REVIEW_THRESHOLD);
  });

  it("a vague note is low-confidence and goes below the review threshold", () => {
    const r = classifyDocumentText("Note — someone called about a resident. Follow up sometime. No details were written down.");
    expect(r.classification).toBe("note");
    expect(r.confidence).toBeLessThan(REVIEW_THRESHOLD);
  });

  it("extracts patient, date, reference and physician only when present", () => {
    const e = extractFields(
      "Referral letter. Patient: Margaret Ellis. Referred to Dr. R. Patel — Cardiology. Date: Dec 5, 2026. Reference: REF-1042.",
    );
    const byKey = Object.fromEntries(e.fields.map((f) => [f.key, f.value]));
    expect(byKey.patient).toBe("Margaret Ellis");
    expect(byKey.date).toBe("Dec 5, 2026");
    expect(byKey.reference).toBe("REF-1042");
    expect(byKey.physician).toMatch(/Dr\. .*Patel/);
    expect(e.fields.every((f) => f.verified === false)).toBe(true);
    expect(e.confidence).toBeGreaterThanOrEqual(REVIEW_THRESHOLD);
  });

  it("extracts nothing from a vague note and scores below threshold", () => {
    const e = extractFields("Note — someone called. Follow up sometime.");
    expect(e.fields).toHaveLength(0);
    expect(e.confidence).toBeLessThan(REVIEW_THRESHOLD);
  });

  it("never invents fields: no patient label, no patient field", () => {
    const e = extractFields("Laboratory results. Hemoglobin 118 g/L. Date: Dec 5, 2026.");
    expect(e.fields.map((f) => f.key)).not.toContain("patient");
  });

  it("records the local engine identity — never a cloud provider", () => {
    expect(LOCAL_ENGINE.provider).toBe("local");
    expect(LOCAL_ENGINE.modelId).toBe("healthos-local-doc-1");
  });
});
