import { z } from "zod";
import { zUuid } from "@weaver/core/security/uuid";

export const oauthConsentIdInput = z.object({ consentId: zUuid() });
