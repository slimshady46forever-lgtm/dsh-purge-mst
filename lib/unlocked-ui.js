/**
 * Static shell for the owner-only Unlocked Mode control.
 *
 * Assets are fixed at module load and selected from an in-memory allow-list.
 * The host's protected plugin-route wrapper owns host/origin/owner admission.
 * Browser code talks only to the same-origin JSON route on /dsh-purge/unlocked.
 */
import fs from "node:fs";

const asset = (name, contentType) => {
  const body = fs.readFileSync(new URL(`./unlocked-ui/${name}`, import.meta.url));
  return Object.freeze({ body, contentType });
};

const ASSETS = Object.freeze({
  "/dsh-purge/unlocked/ui": asset("index.html", "text/html; charset=utf-8"),
  "/dsh-purge/unlocked/ui/app.js": asset("app.js", "text/javascript; charset=utf-8"),
  "/dsh-purge/unlocked/ui/app.css": asset("app.css", "text/css; charset=utf-8"),
});

export const UNLOCKED_UI_PATHS = Object.freeze(Object.keys(ASSETS));

export const UNLOCKED_UI_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const BASE_HEADERS = Object.freeze({
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
});

/**
 * Return a synchronous request handler for the three allow-listed UI assets.
 * The caller must mount each route behind registerPluginRoute; this function
 * deliberately performs no authentication of its own.
 */
export function createUnlockedUiHandler() {
  return function handleUnlockedUiRequest(request, response) {
    const method = typeof request.method === "string" ? request.method.toUpperCase() : "";
    if (method !== "GET") {
      response.writeHead(405, {
        ...BASE_HEADERS,
        "allow": "GET",
        "content-type": "application/json; charset=utf-8",
      });
      response.end('{"ok":false,"code":"method_not_allowed","error":"Use GET."}');
      return;
    }
    const pathname = String(request.url || "").split("?", 1)[0];
    const selected = Object.prototype.hasOwnProperty.call(ASSETS, pathname) ? ASSETS[pathname] : null;
    if (!selected) {
      response.writeHead(404, { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8" });
      response.end('{"ok":false,"code":"not_found"}');
      return;
    }
    const headers = {
      ...BASE_HEADERS,
      "content-type": selected.contentType,
      "content-length": String(selected.body.length),
    };
    if (selected.contentType.startsWith("text/html")) headers["content-security-policy"] = UNLOCKED_UI_CSP;
    response.writeHead(200, headers);
    response.end(selected.body);
  };
}
