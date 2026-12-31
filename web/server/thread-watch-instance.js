// The thread-watch route and timer, checked in beside instance.js: the sign-in check first, then the API module
// compiled next to the UI server, loaded the same way instance.js loads the UI itself.
import { ui } from "./instance.js";

const sibling = name => process.env.TEMMO_UI_SERVER.replace(/ui\.(ts|js)$/, name + ".$1");

export async function threadWatch(request) {
  const instance = await ui();
  // With sign-in off "me" answers 200; with it on, an unsigned request gets its 401 back as-is.
  const signedIn = await instance.auth(request, "me");
  if (signedIn.status !== 200) return signedIn;
  const api = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ sibling("thread-watch-api"));
  return api.threadWatchApi(request);
}

/** Starts the timer once the UI instance exists; returns its stop function. */
export async function startThreadWatchFor(instance) {
  const boot = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ sibling("thread-watch-boot"));
  return boot.startThreadWatchBoot(instance);
}
