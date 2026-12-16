/**
 * Serves one of the generated sites (sites.ts) to the specs:
 * `node tests/e2e/serve-site.ts <directory> <port>`, as playwright.config.ts
 * starts it. A server of Node's, since the Playwright image has no Python
 * as of 1.66. It answers like the plain static hosts the site is made for:
 * the type by the extension, a date to revalidate by, no compression. Only a
 * directory named without its slash is not found, rather than redirected.
 */
import { createReadStream, type Stats, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream";

const TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html",
  ".ico": "image/vnd.microsoft.icon",
  ".js": "text/javascript",
  ".json": "application/json",
  ".map": "application/json",
  ".mjs": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".zip": "application/zip",
};

const [dir, port] = process.argv.slice(2);
if (!dir || !port) {
  throw new Error("usage: node tests/e2e/serve-site.ts <directory> <port>");
}
const root = resolve(dir);

/** The file of a path, null for none or one outside of the directory */
function fileOf(pathname: string): { path: string; stats: Stats } | null {
  let path: string;
  try {
    path = join(root, decodeURIComponent(pathname));
    if (path !== root && !path.startsWith(root + sep)) return null;
    if (path.endsWith(sep)) path = join(path, "index.html");
    const stats = statSync(path);
    return stats.isFile() ? { path, stats } : null;
  } catch {
    // Not there, or no path at all ("%zz", a null byte)
    return null;
  }
}

// A directory that is missing answers 404, see playwright.config.ts. Only
// on this machine: the site of data/ is nobody else's on the network
createServer((request, response) => {
  // Not by URL, which throws for a path such as "//" and takes the first
  // name of "//name/" for a host
  const file = fileOf((request.url ?? "/").split("?", 1)[0]!);
  if (!file) {
    response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    return;
  }
  const { mtime, size } = file.stats;
  // Whole seconds, as the header has them
  const modified = Math.floor(mtime.getTime() / 1000) * 1000;
  const since = Date.parse(request.headers["if-modified-since"] ?? "");
  if (since >= modified) {
    response.writeHead(304).end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": TYPES[extname(file.path)] ?? "application/octet-stream",
    "Content-Length": size,
    "Last-Modified": new Date(modified).toUTCString(),
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  // A page that closes halfway through is no error of the server's
  pipeline(createReadStream(file.path), response, () => undefined);
}).listen(Number(port), "127.0.0.1");
