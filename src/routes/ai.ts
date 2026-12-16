import { Hono } from "hono";
import type { AppEnv } from "../auth/types";
import { aiAdmin } from "../ai/admin";
import { aiAccounts, aiOAuthCallback } from "../ai/oauth";
import { safeAPIError } from "../ai/http";

const ai = new Hono<AppEnv>();
ai.onError(safeAPIError);
ai.route("/admin", aiAdmin);
ai.route("/oauth", aiOAuthCallback);
ai.route("/", aiAccounts);
export default ai;
