import { ui } from "../../../server/instance.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  return (await ui()).hostStarts(request);
}

export async function PUT(request) {
  return (await ui()).hostStarts(request);
}
