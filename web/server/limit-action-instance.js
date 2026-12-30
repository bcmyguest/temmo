// The limit-action endpoint's server side, checked in beside instance.js: the sign-in check first, then the API module
// compiled next to the UI server, loaded the same way instance.js loads the UI itself.
import { ui } from "./instance.js";

export async function limitAction(request) {
  const instance = await ui();
  // With sign-in off "me" answers 200; with it on, an unsigned request gets its 401 back as-is.
  const signedIn = await instance.auth(request, "me");
  if (signedIn.status !== 200) return signedIn;
  const api = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ process.env.TEMMO_UI_SERVER.replace(/ui\.(ts|js)$/, "limit-action-api.$1"));
  return api.limitActionApi(request);
}
