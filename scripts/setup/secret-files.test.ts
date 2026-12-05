import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// Owner-side scripts that read a secret must refuse a file that is not a regular file of this user with mode 600,
// before the secret leaves the machine or is used. Each test runs the real script with a throwaway HOME.
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "tk-secrets-"));
  homes.push(home);
  return home;
}

function secret(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, text, { mode: 0o600 });
}

function run(file: string, args: string[], env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { cwd: ROOT, env: { ...process.env, ...env }, timeout: 25_000 }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout, stderr });
    });
    child.stdin?.end();
  });
}

// A HOME with every file push-keys.sh sends, and a fake `ssh` that records each call instead of connecting.
function pushKeysHome(): { home: string; path: string; calls: string } {
  const home = tempHome();
  const keys = join(home, ".config", "three-keys", "keys");
  for (const slot of ["a", "b", "c"]) { secret(join(keys, `agent-${slot}.key`), "k\n"); secret(join(keys, `agent-${slot}-sepolia.key`), "k\n"); }
  secret(join(keys, "web-sponsor.key"), "k\n");
  secret(join(home, ".config", "ethglobal", "hedera.env"), "HEDERA_ACCOUNT_ID=0.0.1\nHEDERA_PRIVATE_KEY=x\n");
  const bin = join(home, "bin");
  mkdirSync(bin);
  const calls = join(home, "ssh-calls");
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\ncat > /dev/null\necho "$@" >> "${calls}"\n`, { mode: 0o755 });
  return { home, path: `${bin}:${process.env.PATH ?? ""}`, calls };
}

describe("deploy/deve/push-keys.sh", () => {
  it("sends nothing when an agent key is readable by others", async () => {
    const { home, path, calls } = pushKeysHome();
    chmodSync(join(home, ".config", "three-keys", "keys", "agent-b-sepolia.key"), 0o644);
    const result = await run("bash", ["deploy/deve/push-keys.sh"], { HOME: home, PATH: path });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("agent-b-sepolia.key must be a regular file owned by this user with mode 600");
    expect(existsSync(calls)).toBe(false);
  });

  it("sends nothing when the proposer's hedera.env is readable by others", async () => {
    const { home, path, calls } = pushKeysHome();
    chmodSync(join(home, ".config", "ethglobal", "hedera.env"), 0o640);
    const result = await run("bash", ["deploy/deve/push-keys.sh"], { HOME: home, PATH: path });
    expect(result.code).not.toBe(0);
    expect(existsSync(calls)).toBe(false);
  });

  it("refuses a web sponsor key that is readable by others", async () => {
    const { home, path, calls } = pushKeysHome();
    chmodSync(join(home, ".config", "three-keys", "keys", "web-sponsor.key"), 0o604);
    const result = await run("bash", ["deploy/deve/push-keys.sh", "web"], { HOME: home, PATH: path });
    expect(result.code).not.toBe(0);
    expect(existsSync(calls)).toBe(false);
  });

  it("sends every file when all of them are safe", async () => {
    const { home, path, calls } = pushKeysHome();
    const result = await run("bash", ["deploy/deve/push-keys.sh"], { HOME: home, PATH: path });
    expect(result.code).toBe(0);
    expect(existsSync(calls)).toBe(true);
  });
});

describe("scripts/setup/ens.sh", () => {
  it("stops before any network call when the keystore password file is readable by others", async () => {
    const home = tempHome();
    const pass = join(home, ".config", "ethglobal", "keystore.pass");
    secret(pass, "x\n");
    chmodSync(pass, 0o644);
    const result = await run("bash", ["scripts/setup/ens.sh"], { HOME: home });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("keystore.pass must be a regular file owned by this user with mode 600");
    expect(result.stdout).not.toContain("owner Sepolia balance");
  });
});

describe("scripts/visitor.ts", () => {
  const visitor = (home: string) => run(process.execPath, ["--experimental-transform-types", "--import", "./scripts/setup/ts-resolve.mjs", "scripts/visitor.ts", "pitch", "demo", "USDC", "1", "a short thesis"], { HOME: home });

  it("refuses a visitor key file readable by others before reading it", async () => {
    const home = tempHome();
    const file = join(home, ".config", "three-keys", "visitors", "demo.key");
    secret(file, "0.0.1\nnot-a-key\n");
    chmodSync(file, 0o644);
    const result = await visitor(home);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("visitor key file must be a regular file owned by this user with mode 600");
  });

  it("reads a safe visitor key file (a malformed one then fails on its content)", async () => {
    const home = tempHome();
    secret(join(home, ".config", "three-keys", "visitors", "demo.key"), "not-an-account\n");
    const result = await visitor(home);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("visitor key file is malformed");
  });
});

describe("operator env file (scripts/setup/hedera.ts, visitor new)", () => {
  const unsafeEnvHome = (): string => {
    const home = tempHome();
    const env = join(home, ".config", "ethglobal", "hedera.env");
    secret(env, "HEDERA_ACCOUNT_ID=0.0.1\nHEDERA_PRIVATE_KEY=x\n");
    chmodSync(env, 0o644);
    return home;
  };

  it("hedera.ts stops before any network call when hedera.env is readable by others", async () => {
    const result = await run(process.execPath, ["scripts/setup/hedera.ts"], { HOME: unsafeEnvHome(), HEDERA_OPERATOR_ID: "0.0.1", HEDERA_OPERATOR_KEY: "x" });
    expect(result.code).not.toBe(0);
    expect(result.stderr + result.stdout).toContain("hedera.env must be a regular file owned by this user with mode 600");
  });

  // The documented hedera.env is safe here; the key actually comes from another --env-file that others can read.
  const strayEnvHome = (): { home: string; stray: string } => {
    const home = tempHome();
    secret(join(home, ".config", "ethglobal", "hedera.env"), "HEDERA_ACCOUNT_ID=0.0.1\n");
    const stray = join(home, "stray.env");
    secret(stray, "PERSONA_EVAL_UNUSED=1\n");
    chmodSync(stray, 0o644);
    return { home, stray };
  };

  it("hedera.ts checks the env file it was actually given, not only the documented one", async () => {
    const { home, stray } = strayEnvHome();
    const result = await run(process.execPath, [`--env-file=${stray}`, "scripts/setup/hedera.ts"], { HOME: home, HEDERA_OPERATOR_ID: "0.0.1", HEDERA_OPERATOR_KEY: "x" });
    expect(result.code).not.toBe(0);
    expect(result.stderr + result.stdout).toContain("stray.env must be a regular file owned by this user with mode 600");
  });

  it("visitor new checks the env file it was actually given, not only the documented one", async () => {
    const { home, stray } = strayEnvHome();
    const result = await run(process.execPath, [`--env-file=${stray}`, "--experimental-transform-types", "--import", "./scripts/setup/ts-resolve.mjs", "scripts/visitor.ts", "new", "demo"], { HOME: home, HEDERA_ACCOUNT_ID: "0.0.1", HEDERA_PRIVATE_KEY: "x" });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("stray.env must be a regular file owned by this user with mode 600");
  });

  it("visitor new refuses to use an operator env file readable by others", async () => {
    const result = await run(process.execPath, ["--experimental-transform-types", "--import", "./scripts/setup/ts-resolve.mjs", "scripts/visitor.ts", "new", "demo"], { HOME: unsafeEnvHome(), HEDERA_ACCOUNT_ID: "0.0.1", HEDERA_PRIVATE_KEY: "x" });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("operator env file must be a regular file owned by this user with mode 600");
  });
});

describe("spikes/s1/lib.mjs (armed spike)", () => {
  const AGENT_HEX = "11".repeat(32); // a valid secp256k1 scalar, so only the file check can stop the load
  const load = (home: string, envFile: string, code: string) => run(process.execPath, [`--env-file=${envFile}`, "--input-type=module", "-e", code], { HOME: home, SPIKE_ARM_SIGNING: "1" });
  const spikeHome = (): { home: string; env: string } => {
    const home = tempHome();
    const env = join(home, ".config", "ethglobal", "hedera.env");
    secret(env, "HEDERA_ACCOUNT_ID=0.0.1\n");
    for (const slot of ["a", "b", "c"]) secret(join(home, ".config", "three-keys", "keys", `agent-${slot}.key`), `${AGENT_HEX}\n`);
    return { home, env };
  };

  it("refuses to load when the operator env file is readable by others", async () => {
    const { home, env } = spikeHome();
    chmodSync(env, 0o644);
    const result = await load(home, env, "await import('./spikes/s1/lib.mjs')");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("hedera.env must be a regular file owned by this user with mode 600");
  });

  it("refuses an agent key file readable by others before reading it", async () => {
    const { home, env } = spikeHome();
    chmodSync(join(home, ".config", "three-keys", "keys", "agent-b.key"), 0o644);
    const result = await load(home, env, "const lib = await import('./spikes/s1/lib.mjs'); await lib.agentKeys()");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("agent-b.key must be a regular file owned by this user with mode 600");
  });

  it("never writes a new agent key through a link planted at its path", async () => {
    const { home, env } = spikeHome();
    const keys = join(home, ".config", "three-keys", "keys"); const target = join(home, "elsewhere.key");
    rmSync(join(keys, "agent-c.key")); symlinkSync(target, join(keys, "agent-c.key")); // dangling: existsSync reports no file
    const result = await load(home, env, "const lib = await import('./spikes/s1/lib.mjs'); await lib.agentKeys()");
    expect(result.code).not.toBe(0);
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a key directory that is a link or that others can enter", async () => {
    const { home, env } = spikeHome();
    const keys = join(home, ".config", "three-keys", "keys"); const real = join(home, "real-keys");
    renameSync(keys, real); symlinkSync(real, keys);
    const linked = await load(home, env, "const lib = await import('./spikes/s1/lib.mjs'); await lib.agentKeys()");
    expect(linked.code).not.toBe(0);
    expect(linked.stderr).toContain("key directory must be a directory owned by this user with mode 700");
    rmSync(keys); renameSync(real, keys); chmodSync(keys, 0o755);
    const shared = await load(home, env, "const lib = await import('./spikes/s1/lib.mjs'); await lib.agentKeys()");
    expect(shared.code).not.toBe(0);
    expect(shared.stderr).toContain("key directory must be a directory owned by this user with mode 700");
  });

  it("loads all three agent keys when every file is safe", async () => {
    const { home, env } = spikeHome();
    const result = await load(home, env, "const lib = await import('./spikes/s1/lib.mjs'); console.log(Object.keys(await lib.agentKeys()).join(''))");
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("ABC");
  });
});

describe("scripts/eval/persona.ts", () => {
  // The env file never holds the LLM key and the key is removed from the inherited env, so no run here reaches the network.
  const persona = (home: string, envFile: string) => run(process.execPath, ["--env-file", envFile, "--experimental-transform-types", "--import", "./scripts/setup/ts-resolve.mjs", "scripts/eval/persona.ts", "gemini", "--out", join(home, "out")], { HOME: home, FAL_KEY: "" });
  const envHome = (mode: number): { home: string; env: string } => {
    const home = tempHome();
    const env = join(home, "llm.env");
    secret(env, "PERSONA_EVAL_UNUSED=1\n");
    chmodSync(env, mode);
    return { home, env };
  };

  it("refuses an LLM env file readable by others before the key is used", async () => {
    const { home, env } = envHome(0o640);
    const result = await persona(home, env);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("llm.env must be a regular file owned by this user with mode 600");
  });

  it("passes a safe env file on to the key lookup", async () => {
    const { home, env } = envHome(0o600);
    const result = await persona(home, env);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("LLM key environment variable FAL_KEY is missing");
  });
});

describe("spikes/s4/env.sh (ENS spike sends)", () => {
  // A fake `cast` in the spike's own PATH entry records each call instead of sending.
  const s4 = (passMode: number): { home: string; calls: string } => {
    const home = tempHome();
    const pass = join(home, ".config", "ethglobal", "keystore.pass");
    secret(pass, "x\n");
    chmodSync(pass, passMode);
    const bin = join(home, ".foundry", "bin");
    mkdirSync(bin, { recursive: true });
    const calls = join(home, "cast-calls");
    writeFileSync(join(bin, "cast"), `#!/bin/sh\necho "$@" >> "${calls}"\n`, { mode: 0o755 });
    return { home, calls };
  };
  const send = (home: string, fn: "sendo" | "senda") => run("bash", ["-c", `source spikes/s4/env.sh && ${fn} 0x1 'f()'`], { HOME: home });

  it.each(["sendo", "senda"] as const)("%s sends nothing when the keystore password file is readable by others", async (fn) => {
    const { home, calls } = s4(0o644);
    const result = await send(home, fn);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("keystore.pass must be a regular file owned by this user with mode 600");
    expect(existsSync(calls)).toBe(false);
  });

  it("sends as owner and agent when the password file is safe", async () => {
    const { home, calls } = s4(0o600);
    expect((await send(home, "sendo")).code).toBe(0);
    expect((await send(home, "senda")).code).toBe(0);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([expect.stringContaining("--account ethglobal-test"), expect.stringContaining("--account ethglobal-agent")]);
  });
});
