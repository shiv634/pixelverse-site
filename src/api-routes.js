/*
 * VolSplat API routes for the pixelverse-site Worker.
 *
 *   POST /api/v1/event        anonymous usage note from the app
 *   GET  /api/v1/update       signed update manifest  (the app tries this first)
 *   GET  /api/v1/update.json  the same, for hosts that will not serve an extensionless file
 *   GET  /dl/<file>           the installer, counted on the way past
 *   GET  /api/v1/stats?key=   what you look at
 *
 * Add to wrangler.toml:
 *
 *   [[d1_databases]]
 *   binding = "DB"
 *   database_name = "volsplat-telemetry"
 *   database_id = "44c7ade0-156f-4c3d-a5e6-af739e49dfbd"
 *
 *   [[r2_buckets]]
 *   binding = "DOWNLOADS"
 *   bucket_name = "volsplat-downloads"
 *
 *   [vars]
 *   STATS_KEY = "pick-a-long-random-string"
 *
 * Call handleVolsplat(request, env) at the top of your existing fetch handler. It returns a Response for
 * the paths above and null for everything else, so your site carries on unchanged.
 */

// Exactly the fields the app may send. Anything else is discarded here as well as in the app, so a future
// client cannot start storing something the privacy notice does not mention.
const ALLOWED = ["event", "install", "version", "channel", "os", "arch", "gpu",
                 "cpu_cores", "ram_gb", "lang", "tz_offset", "days_installed", "detail"];

const MAX_BODY = 2048;          // a report is a few hundred bytes; anything larger is not one

function str(v, max = 80) {
  if (v === null || v === undefined) return null;
  return String(v).slice(0, max);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export async function handleVolsplat(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  // ---------------------------------------------------------------- usage note
  if (path === "/api/v1/event" && request.method === "POST") {
    let body;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY) return new Response(null, { status: 413 });
      body = JSON.parse(text);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (!body || typeof body !== "object") return new Response(null, { status: 400 });

    const row = {};
    for (const k of ALLOWED) row[k] = k in body ? body[k] : null;
    if (!row.event || !row.install) return new Response(null, { status: 400 });

    // Country and first-level region (state/province) are worked out at the edge from the connection.
    // The IP address itself is never read into a variable and never written down. Cloudflare also offers
    // city, postcode and latitude/longitude here; those are deliberately not taken - they say far more about
    // a person than they would ever tell us about the software.
    const country = request.headers.get("CF-IPCountry") || null;
    const region = (request.cf && request.cf.region) || null;

    try {
      await env.DB.prepare(
        `INSERT INTO events (at, event, install, version, channel, os, arch, gpu,
                             cpu_cores, ram_gb, lang, tz_offset, days_installed, country, region, detail)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(
        Math.floor(Date.now() / 1000), str(row.event, 32), str(row.install, 32), str(row.version, 20),
        str(row.channel, 16), str(row.os, 40), str(row.arch, 20), str(row.gpu, 80),
        num(row.cpu_cores), num(row.ram_gb), str(row.lang, 2), num(row.tz_offset),
        num(row.days_installed), str(country, 2), str(region, 60), str(row.detail, 80)
      ).run();
    } catch {
      // Losing a usage note is not worth a 500 that makes the app retry.
    }
    return new Response(null, { status: 204 });
  }

  // ---------------------------------------------------------------- update manifest
  if (path === "/api/v1/update" || path === "/api/v1/update.json") {
    // update.json is served from the site's own assets; this just gives it the right content type and
    // answers both spellings the app tries.
    const asset = await env.ASSETS.fetch(new Request(url.origin + "/api/v1/update.json", request));
    if (!asset.ok) return new Response(JSON.stringify({ error: "no release published yet" }),
                                       { status: 404, headers: { "Content-Type": "application/json" } });
    return new Response(asset.body, {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" }
    });
  }

  // ---------------------------------------------------------------- installer downloads
  // The file itself lives in R2 and is served from dl.pixelversefx.com, because a Worker static asset may be
  // at most 25 MiB and the installer is ten times that. This route exists only so a download from the website
  // is counted: it records the hit and then sends the browser on. The app's own updater fetches the R2 address
  // straight from the signed manifest and never comes through here.
  if (path.startsWith("/dl/") && (request.method === "GET" || request.method === "HEAD")) {
    const key = decodeURIComponent(path.slice(4));
    if (!key || key.includes("..") || key.includes("/")) return new Response("No such file.", { status: 404 });
    if (request.method === "GET") {
      try {
        await env.DB.prepare(`INSERT INTO downloads (at, file, country, region, referer) VALUES (?,?,?,?,?)`)
          .bind(Math.floor(Date.now() / 1000), str(key, 120),
                str(request.headers.get("CF-IPCountry"), 2),
                str((request.cf && request.cf.region) || null, 60),
                str(request.headers.get("Referer"), 120))
          .run();
      } catch {
        // never block a download over a counter
      }
    }
    // Carry a short ?v= tag through to R2. Cloudflare caches by full URL, so a new build served under
    // the same filename needs a new URL or the edge keeps handing out the previous one for hours.
    const v = url.searchParams.get("v");
    const tag = v && /^[A-Za-z0-9._-]{1,32}$/.test(v) ? `?v=${v}` : "";
    return Response.redirect(`https://dl.pixelversefx.com/${encodeURIComponent(key)}${tag}`, 302);
  }

  // ---------------------------------------------------------------- the numbers
  if (path === "/api/v1/stats") {
    if (!env.STATS_KEY || url.searchParams.get("key") !== env.STATS_KEY) {
      return new Response("nope", { status: 401 });
    }
    const q = async (sql) => (await env.DB.prepare(sql).all()).results;
    const data = {
      installs: await q(`SELECT COUNT(DISTINCT install) AS n FROM events`),
      active_7d: await q(`SELECT COUNT(DISTINCT install) AS n FROM events
                          WHERE at > strftime('%s','now') - 7*86400`),
      by_country: await q(`SELECT country, COUNT(DISTINCT install) AS installs FROM events
                           GROUP BY country ORDER BY installs DESC LIMIT 40`),
      by_region: await q(`SELECT country, region, COUNT(DISTINCT install) AS installs FROM events
                           WHERE region IS NOT NULL AND region <> ''
                           GROUP BY country, region ORDER BY installs DESC LIMIT 60`),
      // How much the software is actually used, not just installed: a copy that never finishes a scan is
      // the single most useful thing to know about a beta.
      scans_total: await q(`SELECT COUNT(*) AS n FROM events WHERE event = 'scan_finished'`),
      scans_per_install: await q(`SELECT install, COUNT(*) AS scans FROM events
                                  WHERE event = 'scan_finished'
                                  GROUP BY install ORDER BY scans DESC LIMIT 60`),
      installs_that_never_scanned: await q(`SELECT COUNT(*) AS n FROM (
                                              SELECT install FROM events GROUP BY install
                                              HAVING SUM(event = 'scan_finished') = 0)`),
      by_ram: await q(`SELECT ram_gb, COUNT(DISTINCT install) AS installs FROM events
                       WHERE ram_gb > 0 GROUP BY ram_gb ORDER BY ram_gb`),
      by_cores: await q(`SELECT cpu_cores, COUNT(DISTINCT install) AS installs FROM events
                         WHERE cpu_cores > 0 GROUP BY cpu_cores ORDER BY cpu_cores`),
      by_os: await q(`SELECT os, COUNT(DISTINCT install) AS installs FROM events
                      GROUP BY os ORDER BY installs DESC LIMIT 20`),
      by_gpu: await q(`SELECT gpu, COUNT(DISTINCT install) AS installs FROM events
                       WHERE gpu <> '' GROUP BY gpu ORDER BY installs DESC LIMIT 20`),
      by_version: await q(`SELECT version, COUNT(DISTINCT install) AS installs FROM events
                           GROUP BY version ORDER BY version DESC LIMIT 20`),
      daily: await q(`SELECT date(at,'unixepoch') AS day,
                             COUNT(DISTINCT install) AS active,
                             SUM(CASE WHEN event='install' THEN 1 ELSE 0 END) AS new_installs
                      FROM events WHERE at > strftime('%s','now') - 60*86400
                      GROUP BY day ORDER BY day DESC`),
      downloads: await q(`SELECT date(at,'unixepoch') AS day, COUNT(*) AS n FROM downloads
                          WHERE at > strftime('%s','now') - 60*86400 GROUP BY day ORDER BY day DESC`),
      downloads_total: await q(`SELECT COUNT(*) AS n FROM downloads`),
      events: await q(`SELECT event, COUNT(*) AS n FROM events GROUP BY event ORDER BY n DESC`),
    };
    return new Response(JSON.stringify(data, null, 1), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    });
  }

  return null;          // not ours
}
