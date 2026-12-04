import { describe, expect, it } from "vitest";
import {
  HOST_PROTOCOL,
  SCOPES_HEADER,
  SUBJECT_HEADER,
} from "../src/compatibility.js";
import { SUBJECT_SCOPES, SUBJECT_SCOPES_19, parseSubjectHeaders } from "../src/contracts.js";

describe("parseSubjectHeaders", () => {
  it("returns the subject and its scopes, collapsing duplicates", () => {
    const parsed = parseSubjectHeaders("app:42", "sessions:own  agents:read sessions:own");
    expect(parsed).toEqual({
      ok: true,
      subject: "app:42",
      scopes: new Set(["sessions:own", "agents:read"]),
    });
  });

  it("accepts the retired vaults:own and grants nothing for it (protocol 6 clients send it)", () => {
    expect(SUBJECT_SCOPES).not.toContain("vaults:own");
    expect(parseSubjectHeaders("app:42", "sessions:own vaults:own")).toEqual({
      ok: true,
      subject: "app:42",
      scopes: new Set(["sessions:own"]),
    });
  });

  it("names agents:write in place of the renamed environments:write (protocol 16) and sandboxes:write", () => {
    expect(SUBJECT_SCOPES).toContain("agents:write");
    expect(SUBJECT_SCOPES).toContain("agent-manifests:write");
    expect(SUBJECT_SCOPES).not.toContain("environments:write");
    for (const old of ["sandboxes:write", "environments:write"]) {
      const parsed = parseSubjectHeaders("app:42", `sessions:own ${old}`, 18);
      expect(parsed).toMatchObject({ ok: false });
      expect(!parsed.ok && parsed.message).toMatch(/agents:write/);
    }
  });

  it("requires scopes and knows only the listed ones", () => {
    expect(parseSubjectHeaders("app:42", undefined).ok).toBe(false);
    expect(parseSubjectHeaders("app:42", " ").ok).toBe(false);
    expect(parseSubjectHeaders("app:42", "sessions:all").ok).toBe(false);
    for (const scope of SUBJECT_SCOPES_19)
      expect(parseSubjectHeaders("app:42", scope).ok).toBe(true);
    for (const scope of SUBJECT_SCOPES)
      expect(parseSubjectHeaders("app:42", scope, 18).ok).toBe(true);
  });

  it("reads protocol 19 scopes by default and names the renamed ones", () => {
    for (const [old, renamed] of [
      ["agents:write", "workspaces:write"],
      ["agent-manifests:write", "agents:publish"],
    ]) {
      const parsed = parseSubjectHeaders("app:42", `sessions:own ${old}`);
      expect(parsed).toMatchObject({ ok: false });
      expect(!parsed.ok && parsed.message).toContain(renamed);
    }
  });

  it("accepts 1-200 visible ASCII characters and reserves host and installation", () => {
    expect(parseSubjectHeaders("a", "agents:read").ok).toBe(true);
    expect(parseSubjectHeaders("Ada Lovelace", "agents:read").ok).toBe(true);
    expect(parseSubjectHeaders("x".repeat(200), "agents:read").ok).toBe(true);
    for (const subject of ["", " ada", "ada ", "x".repeat(201), "ada\tl", "ünï", "host", "installation"])
      expect(parseSubjectHeaders(subject, "agents:read").ok, JSON.stringify(subject)).toBe(false);
  });

  it("names the headers and the Host feature", () => {
    expect(SUBJECT_HEADER).toBe("Nylorun-Subject");
    expect(SCOPES_HEADER).toBe("Nylorun-Scopes");
    expect(HOST_PROTOCOL.features).toContain("subject-headers");
  });
});
