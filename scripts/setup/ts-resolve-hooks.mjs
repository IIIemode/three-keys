// Node resolve hook: the workspace sources import "./x.js" for files that are "./x.ts" on disk (tsc convention).
// Plain Node does not map that, so on a failed relative ".js" import we retry with ".ts".
// Lets a setup script import the real app code (apps/agent/src/main.ts) without a build step or a bundler.
export async function resolve(specifier, context, nextResolve) {
  const workspace = {
    "@three-keys/domain": new URL("../../packages/domain/src/index.ts", import.meta.url).href,
    "@three-keys/application": new URL("../../packages/application/src/index.ts", import.meta.url).href,
    "@three-keys/infrastructure": new URL("../../packages/infrastructure/src/index.ts", import.meta.url).href,
  };
  if (workspace[specifier] !== undefined) return { url: workspace[specifier], shortCircuit: true };
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" && /^\.{1,2}\/.*\.js$/.test(specifier)) {
      return nextResolve(specifier.replace(/\.js$/, ".ts"), context);
    }
    throw error;
  }
}
