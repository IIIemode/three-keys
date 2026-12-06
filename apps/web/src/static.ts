import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

const rootAssets = new Set(["favicon.svg", "apple-touch-icon.png", "og.png"]);

/** The file a URL path may serve (directory segments cannot contain a dot, so no dot-dot can pass): the page, the stylesheet, the icons and link preview image listed by exact name, and the built client under /dist. Anything else, including traversal, is null. */
export function staticFile(publicDir: string, pathname: string): { file: string; type: string } | null {
  let relative: string;
  if (pathname === "/") relative = "index.html";
  else if (pathname === "/app.css") relative = "app.css";
  else if (rootAssets.has(pathname.slice(1))) relative = pathname.slice(1);
  else if (/^\/dist\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9._-]+$/.test(pathname)) relative = pathname.slice(1);
  else return null;
  const base = resolve(publicDir); const file = resolve(join(base, relative));
  const type = types[extname(file)];
  if (type === undefined || !file.startsWith(base + sep)) return null;
  return { file, type };
}

export async function readStatic(publicDir: string, pathname: string): Promise<{ body: Buffer; type: string } | null> {
  const hit = staticFile(publicDir, pathname);
  if (hit === null) return null;
  try { return { body: await readFile(hit.file), type: hit.type }; } catch { return null; }
}
