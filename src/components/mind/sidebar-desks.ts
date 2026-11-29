import { lazy } from "react";

export { applySocialConnectionOwner } from "../../../scripts/sign-out-plan.mjs";
export const SocialWorkspace = lazy(() => import("./social-workspace"));
export const TradingWorkspace = lazy(() => import("./trading-workspace"));
