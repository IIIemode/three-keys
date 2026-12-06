import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readStatic, staticFile } from "./static.js";

async function site() {
  const base = await mkdtemp(join(tmpdir(), "three-keys-static-")); const publicDir = join(base, "public");
  await mkdir(join(publicDir, "dist", "assets"), { recursive: true });
  await writeFile(join(publicDir, "index.html"), "x"); await writeFile(join(publicDir, "app.css"), "x"); await writeFile(join(publicDir, "dist", "client.js"), "x"); await writeFile(join(publicDir, "dist", "assets", "a-1.js"), "x"); await writeFile(join(publicDir, "secret.js"), "SECRET"); await writeFile(join(base, "outside.js"), "OUTSIDE");
  return publicDir;
}

describe("staticFile", () => {
  it("maps only the page, the stylesheet and the built client, with explicit content types", async () => {
    const dir = await site();
    expect(staticFile(dir, "/")?.type).toBe("text/html; charset=utf-8"); expect(staticFile(dir, "/app.css")?.type).toBe("text/css; charset=utf-8"); expect(staticFile(dir, "/dist/client.js")?.type).toBe("text/javascript; charset=utf-8"); expect(staticFile(dir, "/dist/assets/a-1.js")).not.toBeNull();
  });
  it("serves the icons and the link preview image by exact name, and no other file at the root", async () => {
    const dir = await site();
    for (const name of ["favicon.svg", "apple-touch-icon.png", "og.png"]) await writeFile(join(dir, name), "x");
    expect(staticFile(dir, "/favicon.svg")?.type).toBe("image/svg+xml"); expect(staticFile(dir, "/apple-touch-icon.png")?.type).toBe("image/png"); expect(staticFile(dir, "/og.png")?.type).toBe("image/png");
    expect(await readStatic(dir, "/og.png")).not.toBeNull();
    for (const path of ["/secret.js", "/index.html", "/favicon.ico", "/og.png/", "/dist/../og.png", "/OG.png", "/og.png%00"]) expect(staticFile(dir, path), path).toBeNull();
  });
  it("refuses a dot-dot segment even when it would stay inside the public directory", async () => {
    const dir = await site(); expect(staticFile(dir, "/dist/../secret.js")).toBeNull(); expect(staticFile(dir, "/dist/assets/../client.js")).toBeNull();
  });
  it("refuses a path that resolves outside the public directory", async () => {
    const dir = await site(); expect(staticFile(dir, "/dist/../../outside.js")).toBeNull(); expect(await readStatic(dir, "/dist/../../outside.js")).toBeNull();
  });
  it("refuses encoded separators, null bytes, unknown extensions and files that do not exist", async () => {
    const dir = await site();
    for (const path of ["/dist/%2e%2e/secret.js", "/dist/..%2fsecret.js", "/dist/client.js%00.png", "/dist/client.txt", "/dist/nope.js", "/secret.js", "/dist/", "/dist"]) expect(await readStatic(dir, path), path).toBeNull();
  });
});
