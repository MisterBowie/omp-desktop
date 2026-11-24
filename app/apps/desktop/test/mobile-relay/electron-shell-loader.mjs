// The CLI exercises registered session handlers without starting an Electron renderer.
export async function resolve(specifier, context, next) {
  if (specifier === "electron") return { url: "data:text/javascript,export const shell = Object.freeze({});", shortCircuit: true };
  if (specifier === "../importers" && context.parentURL?.endsWith("/ipc/session-ipc.ts")) return next("../importers/index.ts", context);
  return next(specifier, context);
}
