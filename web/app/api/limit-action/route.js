import { limitAction } from "../../../server/limit-action-instance.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  return limitAction(request);
}

export async function PUT(request) {
  return limitAction(request);
}
