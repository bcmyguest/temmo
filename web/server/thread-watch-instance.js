// The thread-watch route and timer, checked in beside instance.js: the sign-in check and the API module are
// compiled next to the UI server, loaded the same way instance.js loads the UI itself.
import { ui } from "./instance.js";

const sibling = name => process.env.TEMMO_UI_SERVER.replace(/ui\.(ts|js)$/, name + ".$1");

export async function threadWatch(request) {
  const instance = await ui();
  const api = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ sibling("thread-watch-api"));
  return await api.refusal(instance, request) ?? api.threadWatchApi(request, instance.env);
}

/** Starts the timer once the UI instance exists; returns its stop function. */
export async function startThreadWatchFor(instance) {
  const boot = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ sibling("thread-watch-boot"));
  return boot.startThreadWatchBoot(instance);
}
