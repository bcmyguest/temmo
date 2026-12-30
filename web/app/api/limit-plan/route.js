import { limitPlan } from "../../../server/limit-plan-instance.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  return limitPlan(request);
}
