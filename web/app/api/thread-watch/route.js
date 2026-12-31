import { threadWatch } from "../../../server/thread-watch-instance.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET lists the project's watched threads; POST asks for one or cancels it.
export async function GET(request) {
  return threadWatch(request);
}

export async function POST(request) {
  return threadWatch(request);
}
