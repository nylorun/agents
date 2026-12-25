/**
 * The pod's engine (`--service harness` in a sandbox pod, or `--service computer` in a computer), on its own: what `main()` does for that
 * service, without importing the rest of the Host. `scripts/bundle-harness.mjs` bundles this file
 * into one script, which the Runtime image ships as `/engine/harness.mjs` and the sandboxes service
 * copies into each pod instead of `/app` (12 files instead of about 30,000).
 */
import { baselineEnvironment } from "./environment.js";
import { parseStackConfig } from "./stack-config.js";
import { runHarness } from "../harness/main.js";
import { runComputer } from "../harness/computer.js";
import { hostTuning, useHostTuning } from "../tuning.js";
import { applyTlsProfile } from "../shared/tls-profile.js";
import { useHostIdentity } from "../shared/credentials/host-identity.js";
import { useWorkloadToken } from "../shared/credentials/workload-token.js";

async function start(): Promise<void> {
  const stack = parseStackConfig(process.env, process.argv.slice(2));
  if (stack.tuning) useHostTuning(stack.tuning.values, stack.tuning.overrides);
  // Before any connection: every client and server without TLS settings of its own takes these.
  applyTlsProfile(hostTuning().tls.profile);
  if (stack.computer) {
    await runComputer(stack.computer, baselineEnvironment(process.env));
    return;
  }
  if (!stack.services.has("harness")) throw new Error("This entry runs only --service harness or computer");
  useWorkloadToken(stack.workloadToken ?? {});
  useHostIdentity(stack.modelHostIdentity ?? []);
  await runHarness(stack, baselineEnvironment(process.env));
}

void start().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
