// Node loads the messaging server unbundled, so lib/*.mjs keeps its own module graph and optional imports.
import path from "node:path";

/**
 * `temmo phone` stores the tailnet origin in defaults.json; resolve it here, before the server module loads, so
 * the UI accepts the phone's POSTs without any unit file being edited. The module path is built from
 * TEMMO_UI_SERVER — the absolute path of web/server/ui.ts, or ui.js in the built package — and takes its
 * extension from it, because lib is compiled the same way. An environment value still wins; a stored origin
 * that cannot be read is logged, never silent.
 */
async function storedOrigin() {
  if (process.env.TEMMO_UI_ORIGIN || !process.env.TEMMO_UI_SERVER) return;
  const module = path.resolve(path.dirname(process.env.TEMMO_UI_SERVER), "..", "..", "lib", `ui-origin${path.extname(process.env.TEMMO_UI_SERVER)}`);
  try {
    const { uiOriginSetting } = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ module);
    const origin = uiOriginSetting();
    if (origin) process.env.TEMMO_UI_ORIGIN = origin;
  } catch (err) {
    console.error(`temmo UI: could not read the stored phone origin from ${module}: ${err.message}`);
  }
}

export async function ui() {
  await storedOrigin();
  const { ui: instance } = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ process.env.TEMMO_UI_SERVER);
  return instance();
}
