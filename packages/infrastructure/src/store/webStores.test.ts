import { chmod, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keyFileIsSafe } from "./keyFile.js";
import { FileIpLimitStore, FileVisitorStore } from "./webStores.js";

const dir = () => mkdtemp(join(tmpdir(), "three-keys-web-"));

describe("web file stores", () => {
  it("treats a missing IP counter file as empty", async () => { await expect(new FileIpLimitStore(join(await dir(), "ip.json")).read()).resolves.toEqual({}); });
  it("answers 503 for a corrupt IP counter file", async () => {
    const path = join(await dir(), "ip.json"); await writeFile(path, "{not json");
    await expect(new FileIpLimitStore(path).read()).rejects.toMatchObject({ status: 503 });
  });
  it("answers 503 for an IP counter file of the wrong shape", async () => {
    const path = join(await dir(), "ip.json"); await writeFile(path, JSON.stringify({ "1.2.3.4": "yesterday" }));
    await expect(new FileIpLimitStore(path).read()).rejects.toMatchObject({ status: 503 });
  });
  it("answers 503 when the IP counter path cannot be read as a file", async () => {
    await expect(new FileIpLimitStore(await dir()).read()).rejects.toMatchObject({ status: 503 });
  });
  it("round-trips IP counters", async () => {
    const store = new FileIpLimitStore(join(await dir(), "ip.json")); await store.save({ "1.2.3.4": [1, 2] }); await expect(store.read()).resolves.toEqual({ "1.2.3.4": [1, 2] });
  });
  it("starts the visitor store empty and keeps both of two concurrent saves", async () => {
    const path = join(await dir(), "visitors.json"); const store = new FileVisitorStore(path);
    await expect(store.accountFor("02aa")).resolves.toBeNull();
    await Promise.all([store.save("02aa", "0.0.11"), store.save("02bb", "0.0.12")]);
    const reopened = new FileVisitorStore(path);
    await expect(reopened.accountFor("02aa")).resolves.toBe("0.0.11"); await expect(reopened.accountFor("02bb")).resolves.toBe("0.0.12");
  });
  it("knows which accounts it created", async () => {
    const store = new FileVisitorStore(join(await dir(), "visitors.json")); await store.save("02aa", "0.0.11");
    await expect(store.hasAccount("0.0.11")).resolves.toBe(true); await expect(store.hasAccount("0.0.99")).resolves.toBe(false);
  });
  it("answers 503 for a corrupt visitor file", async () => {
    const path = join(await dir(), "visitors.json"); await writeFile(path, "[]");
    await expect(new FileVisitorStore(path).accountFor("02aa")).rejects.toMatchObject({ status: 503 });
  });
});

describe("keyFileIsSafe", () => {
  it("accepts an owner-only regular file", async () => { const path = join(await dir(), "k"); await writeFile(path, "x", { mode: 0o600 }); await expect(keyFileIsSafe(path)).resolves.toBe(true); });
  it("rejects a file readable by others", async () => { const path = join(await dir(), "k"); await writeFile(path, "x"); await chmod(path, 0o644); await expect(keyFileIsSafe(path)).resolves.toBe(false); });
  it("rejects a symlink and a missing file", async () => {
    const base = await dir(); await writeFile(join(base, "k"), "x", { mode: 0o600 }); await symlink(join(base, "k"), join(base, "link"));
    await expect(keyFileIsSafe(join(base, "link"))).resolves.toBe(false); await expect(keyFileIsSafe(join(base, "none"))).resolves.toBe(false);
  });
});
