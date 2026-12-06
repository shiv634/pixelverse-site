/*
 * pixelverse-site Worker.
 *
 * The site is static files in ./site. This entry point exists only so the Volsplat API has somewhere to run:
 * a Worker that serves nothing but assets cannot have bindings, so /api/v1/event had nowhere to write and
 * every usage note was answered with a 404 and quietly dropped.
 *
 * handleVolsplat returns a Response for the handful of paths it owns and null for everything else, so the
 * site itself behaves exactly as it did before.
 */
import { handleVolsplat } from "./api-routes.js";

export default {
  async fetch(request, env, ctx) {
    let res = null;
    try {
      res = await handleVolsplat(request, env);
    } catch (err) {
      // A fault in the API must never take the website down with it.
      console.log(`volsplat api error: ${err && err.stack ? err.stack : err}`);
      res = null;
    }
    return res || env.ASSETS.fetch(request);
  },
};
