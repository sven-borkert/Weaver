import { createCredentialGate } from "@weaver/core/security/credentialGate";
import { processSingleton } from "@weaver/core/diagnostics/processState";

/** Counts only requests that failed authentication, so a valid key keeps working. */
export const projectApiCredentials = processSingleton(
  "project-api-credentials",
  () => createCredentialGate({ limit: 240, windowMs: 60_000 }),
);
