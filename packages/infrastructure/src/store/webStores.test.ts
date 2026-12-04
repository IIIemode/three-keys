import { chmod, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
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
    const path = join(await dir(), "visitors.json"); const store = new FileVisitorStore(path, `${path}.attempts`);
    await expect(store.accountFor("02aa")).resolves.toBeNull();
    await Promise.all([store.save("02aa", "0.0.11"), store.save("02bb", "0.0.12")]);
    const reopened = new FileVisitorStore(path, `${path}.attempts`);
    await expect(reopened.accountFor("02aa")).resolves.toBe("0.0.11"); await expect(reopened.accountFor("02bb")).resolves.toBe("0.0.12");
  });
  it("knows which accounts it created", async () => {
    const store = new FileVisitorStore(join(await dir(), "visitors.json"), join(await dir(), "attempts.json")); await store.save("02aa", "0.0.11");
    await expect(store.hasAccount("0.0.11")).resolves.toBe(true); await expect(store.hasAccount("0.0.99")).resolves.toBe(false);
  });
  const attempt = { publicKey: "02aa", transactionId: "0.0.5@100.000000001", startedAtMs: 1_000 };
  it("keeps an open creation attempt across a restart and drops it when the account is saved", async () => {
    const base = await dir(); const open = () => new FileVisitorStore(join(base, "visitors.json"), join(base, "attempts.json"));
    await expect(open().attemptFor("02aa")).resolves.toBeNull();
    await open().beginAttempt(attempt); await expect(open().attemptFor("02aa")).resolves.toEqual(attempt);
    const store = open(); await store.save("02aa", "0.0.11");
    await expect(store.attemptFor("02aa")).resolves.toBeNull(); await expect(open().attemptFor("02aa")).resolves.toBeNull(); await expect(open().accountFor("02aa")).resolves.toBe("0.0.11");
  });
  it("clears one key's attempt and leaves another's", async () => {
    const base = await dir(); const store = new FileVisitorStore(join(base, "visitors.json"), join(base, "attempts.json"));
    await store.beginAttempt(attempt); await store.beginAttempt({ ...attempt, publicKey: "02bb" }); await store.clearAttempt("02aa");
    await expect(store.attemptFor("02aa")).resolves.toBeNull(); await expect(store.attemptFor("02bb")).resolves.toMatchObject({ publicKey: "02bb" });
  });
  it("answers 503 for a corrupt attempts file and keeps the account file's shape free of attempts", async () => {
    const base = await dir(); await writeFile(join(base, "attempts.json"), JSON.stringify({ "02aa": { publicKey: "02zz", transactionId: "x", startedAtMs: 1 } }));
    await expect(new FileVisitorStore(join(base, "visitors.json"), join(base, "attempts.json")).attemptFor("02aa")).rejects.toMatchObject({ status: 503 });
    const clean = await dir(); const store = new FileVisitorStore(join(clean, "visitors.json"), join(clean, "attempts.json")); await store.beginAttempt(attempt);
    await expect(readFile(join(clean, "visitors.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("answers 503 for a corrupt visitor file", async () => {
    const path = join(await dir(), "visitors.json"); await writeFile(path, "[]");
    await expect(new FileVisitorStore(path, `${path}.attempts`).accountFor("02aa")).rejects.toMatchObject({ status: 503 });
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
