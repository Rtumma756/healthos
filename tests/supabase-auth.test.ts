// Supabase Auth adapter — unit tests against a stub client (no live
// Supabase project exists yet). Verifies the adapter calls the right
// supabase.auth.mfa operations in the right order and shapes the
// results; the live-project verification is a HOSTED-DB-WIRING.md step.
import { describe, expect, it, vi } from "vitest";
import {
  getSupabaseClient,
  isSupabaseConfigured,
  supabaseEnrolTotp,
  supabaseSignIn,
  supabaseVerifyMfa,
  SupabaseNotConfiguredError,
} from "../src/lib/supabase-auth";

function stubClient() {
  const mfa = {
    enroll: vi.fn(async (): Promise<any> => ({
      data: {
        id: "factor-1",
        totp: { secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/HealthOS:test@example.com?secret=JBSWY3DPEHPK3PXP", qr_code: "data:image/png;base64,xxx" },
      },
      error: null,
    })),
    challenge: vi.fn(async (): Promise<any> => ({ data: { id: "challenge-1" }, error: null })),
    verify: vi.fn(async (): Promise<any> => ({ data: {}, error: null })),
    listFactors: vi.fn(async (): Promise<any> => ({ data: { totp: [{ id: "factor-1", friendly_name: "HealthOS Authenticator", status: "verified" }] }, error: null })),
    getAuthenticatorAssuranceLevel: vi.fn(async (): Promise<any> => ({ data: { currentLevel: "aal1", nextLevel: "aal2" }, error: null })),
  };
  const auth = {
    signUp: vi.fn(async (): Promise<any> => ({ data: { user: { id: "u-1", email: "test@example.com" } }, error: null })),
    signInWithPassword: vi.fn(async (): Promise<any> => ({ data: { user: { id: "u-1", email: "test@example.com" } }, error: null })),
    signOut: vi.fn(async (): Promise<any> => ({ error: null })),
    mfa,
  };
  return { client: { auth } as never, mfa, auth };
}

describe("supabase-auth adapter (stubbed)", () => {
  it("throws a clear error when Supabase is not configured", () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    expect(isSupabaseConfigured()).toBe(false);
    expect(() => getSupabaseClient()).toThrow(SupabaseNotConfiguredError);
  });

  it("enrols TOTP: enroll returns factor id + secret + otpauth URI + QR", async () => {
    const { client, mfa } = stubClient();
    const res = await supabaseEnrolTotp(client);
    expect(res.ok).toBe(true);
    expect(res.enrolment?.factorId).toBe("factor-1");
    expect(res.enrolment?.secret).toBe("JBSWY3DPEHPK3PXP");
    expect(res.enrolment?.otpauthUrl).toContain("otpauth://totp/");
    expect(mfa.enroll).toHaveBeenCalledWith({ factorType: "totp", friendlyName: "HealthOS Authenticator" });
  });

  it("verify challenges then verifies with the stripped code", async () => {
    const { client, mfa } = stubClient();
    const res = await supabaseVerifyMfa(client, "factor-1", "123 456");
    expect(res.ok).toBe(true);
    expect(mfa.challenge).toHaveBeenCalledWith({ factorId: "factor-1" });
    expect(mfa.verify).toHaveBeenCalledWith({ factorId: "factor-1", challengeId: "challenge-1", code: "123456" });
  });

  it("sign-in reports needsMfa when AAL is aal1 with aal2 next", async () => {
    const { client } = stubClient();
    const res = await supabaseSignIn(client, "test@example.com", "pw");
    expect(res.ok).toBe(true);
    expect(res.needsMfa).toBe(true);
    expect(res.userId).toBe("u-1");
  });

  it("surfaces Supabase errors instead of throwing", async () => {
    const { client, mfa } = stubClient();
    mfa.enroll.mockResolvedValueOnce({ data: null, error: { message: "MFA already enrolled" } });
    const res = await supabaseEnrolTotp(client);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("MFA already enrolled");
  });
});
