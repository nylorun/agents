/**
 * The keyed hosts core sends with a pod's spec (`sandbox/pods/keys.ts`): the vault's
 * secrets and slots (no value read) win, then the hosts the outside source lists for the owner,
 * inside the Tenant's ceiling; an embedder's provider without `keyedHosts` puts keys in
 * Authorization. With a provider that answers sessions, the exact hosts of the workspace's session
 * variables, and those only a variable it can't use lists, whatever the network allows.
 */
import { describe, expect, it } from "vitest";
import { keyHeadersFor } from "@nylorun/core/contracts";
import { podKeysOf } from "../../src/sandbox/pods/keys.js";
import type { CredentialProvider, SessionVariables } from "../../src/gates/credential-provider.js";

function store(rows: { type: string; name: string; bindingJson: string }[], slots?: Record<string, unknown>) {
  const t = {
    environment: async () => ({ applied: { secrets: slots } }),
    vaultOfEnvironment: async () => ({ id: "vault_1" }),
    credentialsForVault: async () => rows,
  };
  return { tx: async <T>(fn: (tx: never) => Promise<T>) => fn(t as never) } as never;
}

const secret = (name: string, hosts: string[], header?: string) => ({
  type: "environment_secret",
  name,
  bindingJson: JSON.stringify({ secretName: name, allowedHosts: hosts, ...(header ? { inject: { header, format: "Bearer {value}" } } : {}) }),
});

/** A vault secret's or a session variable's keyed host: its own header and the common key headers. */
const vaulted = (host: string, header: string) => ({ host, header, headers: keyHeadersFor(header) });

function provider(entries: { host: string; header: string }[], v1 = false): CredentialProvider {
  return {
    url: "http://source",
    environment: async () => [],
    hosts: async () => entries.map((e) => e.host),
    ...(v1 ? {} : { keyedHosts: async () => entries }),
    forwardUrl: (path) => new URL(path, "http://source"),
    forwardHeaders: () => ({}),
  };
}

describe("podKeysOf", () => {
  it("lists the vault's hosts with their headers, then the owner's, inside the ceiling", async () => {
    const keys = await podKeysOf(
      {
        store: store([secret("OPENAI_API_KEY", ["api.openai.com"]), secret("STRIPE", ["api.stripe.com"], "X-Stripe")]),
        credentialProvider: provider([
          { host: "api.github.com", header: "Authorization" },
          { host: "api.openai.com", header: "X-Wrong" },
          { host: "api.outside.test", header: "Authorization" },
        ]),
      },
      { sandboxId: "local/probe", owner: "u:acme:ana", ceiling: ["*.github.com", "api.openai.com"] },
    );
    expect(keys).toEqual({
      sandbox: "local/probe",
      hosts: [
        { host: "api.github.com", header: "Authorization" },
        vaulted("api.openai.com", "Authorization"),
        vaulted("api.stripe.com", "X-Stripe"),
      ],
    });
  });

  it("keeps a declared slot's hosts with no value in it, so its rule fails closed", async () => {
    const keys = await podKeysOf(
      {
        store: store([secret("UNDECLARED", ["api.undeclared.test"])], {
          GH_TOKEN: { type: "environment_secret", allowedHosts: ["uploads.github.com"], inject: { header: "X-Gh", format: "{value}" } },
        }),
      },
      { sandboxId: "a" },
    );
    expect(keys.hosts).toEqual([vaulted("uploads.github.com", "X-Gh")]);
  });

  it("asks no source for an Agent with no owner, and reads a v1 provider as Authorization", async () => {
    const none = await podKeysOf(
      { store: store([]), credentialProvider: provider([{ host: "api.github.com", header: "X" }]) },
      { sandboxId: "a" },
    );
    expect(none.hosts).toEqual([]);
    const v1 = await podKeysOf(
      { store: store([]), credentialProvider: provider([{ host: "api.github.com", header: "X" }], true) },
      { sandboxId: "a", owner: "u:o:p" },
    );
    expect(v1.hosts).toEqual([{ host: "api.github.com", header: "Authorization" }]);
  });

  describe("a workspace's session variables", () => {
    function sessionStore(rows: { type: string; name: string; bindingJson: string }[], sessions: { id: string; activeTurnId: string | null }[]) {
      const t = {
        environment: async () => ({ applied: {} }),
        vaultOfEnvironment: async () => ({ id: "vault_1" }),
        credentialsForVault: async () => rows,
        sessionsOnEnvironment: async () => sessions,
      };
      return { tenantId: "tn_1", tx: async <T>(fn: (tx: never) => Promise<T>) => fn(t as never) } as never;
    }
    function sessionProvider(answers: Record<string, SessionVariables>, asked: string[] = []): CredentialProvider {
      return {
        url: "http://ma",
        environment: async () => [],
        hosts: async () => [],
        forwardUrl: (path) => new URL(path, "http://ma"),
        forwardHeaders: () => ({}),
        sessionVariables: async (tenantId, sessionId) => {
          asked.push(`${tenantId}/${sessionId}`);
          return answers[sessionId] ?? { variables: [], unavailable: [] };
        },
        sessionCredential: async () => ({ status: "none" }),
      };
    }

    it("keys the exact hosts its sessions' variables may be set on, with their headers", async () => {
      const asked: string[] = [];
      const keys = await podKeysOf(
        {
          store: sessionStore([secret("STRIPE", ["api.stripe.com"], "X-Stripe")], [
            { id: "ses_b", activeTurnId: null },
            { id: "ses_a", activeTurnId: "turn_1" },
          ]),
          credentialProvider: sessionProvider(
            {
              ses_a: {
                variables: [
                  { name: "VERCEL_TOKEN", hosts: ["api.vercel.com"], header: "Authorization" },
                  // The vault's own binding wins; a pattern can't be keyed host by host.
                  { name: "STRIPE_KEY", hosts: ["api.stripe.com", "*.stripe.com"], header: "Authorization" },
                  { name: "OUTSIDE", hosts: ["api.outside.test"], header: "Authorization" },
                ],
                unavailable: [],
              },
              ses_b: { variables: [{ name: "VERCEL_TOKEN", hosts: ["api.vercel.com"], header: "X-Later" }], unavailable: [] },
            },
            asked,
          ),
        },
        { sandboxId: "ws_1", ceiling: ["api.vercel.com", "api.stripe.com", "*.stripe.com"] },
      );
      expect(keys.hosts).toEqual([
        vaulted("api.stripe.com", "X-Stripe"),
        // The first session's header wins; ses_b's own is replaced too.
        { ...vaulted("api.vercel.com", "Authorization"), headers: [...keyHeadersFor("Authorization"), "x-later"] },
      ]);
      // The session with a running turn first.
      expect(asked).toEqual(["tn_1/ses_a", "tn_1/ses_b"]);
    });

    it("keys a host only a variable it can't use lists, whatever the network allows", async () => {
      const unavailable = {
        variables: [{ name: "GH_TOKEN", hosts: ["api.github.com"], header: "Authorization" }],
        unavailable: [
          { name: "VERCEL_TOKEN", hosts: ["api.vercel.com"], header: "Authorization", reason: "none" as const },
          { name: "NPM_TOKEN", hosts: ["registry.npmjs.org"], header: "Authorization", reason: "needs_value" as const, vault: "team" },
          { name: "HTTPBIN_TOKEN", hosts: ["httpbin.org"], header: "X-Dx-Test-Key", reason: "none" as const },
          // A host a usable variable keys stays that variable's, with GH_OTHER's header added.
          { name: "GH_OTHER", hosts: ["api.github.com"], header: "X-Other", reason: "none" as const },
        ],
      };
      const expected = [
        // GH_OTHER's header is replaced there too, so its stand-in in X-Other is refused.
        { ...vaulted("api.github.com", "Authorization"), headers: [...keyHeadersFor("Authorization"), "x-other"] },
        vaulted("api.vercel.com", "Authorization"),
        vaulted("httpbin.org", "X-Dx-Test-Key"),
        vaulted("registry.npmjs.org", "Authorization"),
      ];
      // An allowed host is keyed too: a request that sends a key header there is refused and the
      // variable named, while one without a key header passes untouched.
      const keysWith = (network: { preset: "none" | "open"; hosts: string[]; suffixes: string[] }) =>
        podKeysOf(
          { store: sessionStore([], [{ id: "ses_a", activeTurnId: "turn_1" }]), credentialProvider: sessionProvider({ ses_a: unavailable }) },
          { sandboxId: "ws_1", network } as never,
        );
      expect((await keysWith({ preset: "none", hosts: ["httpbin.org", "registry.npmjs.org"], suffixes: [] })).hosts).toEqual(expected);
      expect((await keysWith({ preset: "open", hosts: [], suffixes: [] })).hosts).toEqual(expected);
    });

    it("keys a host two variables name with both their headers, whichever comes first", async () => {
      // The sandbox report: QA_SECRET (Authorization) sorts before REPRO_TOKEN (X-Dx-Test-Key), both
      // on httpbin.org and neither usable. Keyed with QA_SECRET's headers alone, REPRO_TOKEN's
      // stand-in in X-Dx-Test-Key was never replaced and left the sandbox.
      const both = {
        variables: [],
        unavailable: [
          { name: "QA_SECRET", hosts: ["httpbin.org"], header: "Authorization", reason: "none" as const },
          { name: "REPRO_TOKEN", hosts: ["httpbin.org"], header: "X-Dx-Test-Key", reason: "none" as const },
        ],
      };
      const keys = await podKeysOf(
        { store: sessionStore([], [{ id: "ses_a", activeTurnId: "turn_1" }]), credentialProvider: sessionProvider({ ses_a: both }) },
        { sandboxId: "ws_1" },
      );
      expect(keys.hosts).toEqual([{ host: "httpbin.org", header: "Authorization", headers: [...keyHeadersFor("Authorization"), "x-dx-test-key"] }]);
      // Once REPRO_TOKEN is usable it keys the host first, and QA_SECRET's header is still replaced.
      const attached = {
        variables: [{ name: "REPRO_TOKEN", hosts: ["httpbin.org"], header: "X-Dx-Test-Key" }],
        unavailable: [{ name: "QA_SECRET", hosts: ["httpbin.org"], header: "X-Qa", reason: "none" as const }],
      };
      const after = await podKeysOf(
        { store: sessionStore([], [{ id: "ses_a", activeTurnId: "turn_1" }]), credentialProvider: sessionProvider({ ses_a: attached }) },
        { sandboxId: "ws_1" },
      );
      expect(after.hosts).toEqual([{ host: "httpbin.org", header: "X-Dx-Test-Key", headers: [...keyHeadersFor("X-Dx-Test-Key"), "x-qa"] }]);
    });

    it("asks nothing of a provider that doesn't answer sessions", async () => {
      const keys = await podKeysOf(
        { store: sessionStore([], [{ id: "ses_a", activeTurnId: "turn_1" }]), credentialProvider: provider([]) },
        { sandboxId: "ws_1" },
      );
      expect(keys.hosts).toEqual([]);
    });
  });
});
