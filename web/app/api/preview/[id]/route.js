import { ui } from "../../../../server/instance.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
  return (await ui()).preview(request, (await params).id);
}

export async function POST(request, { params }) {
  return (await ui()).preview(request, (await params).id);
}

export async function DELETE(request, { params }) {
  return (await ui()).preview(request, (await params).id);
}
