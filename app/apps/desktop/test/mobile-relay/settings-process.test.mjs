import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";

test("only the desktop main frame can issue an offer through the production preload", async t => {
  const dir = await mkdtemp(join(tmpdir(), "omp-mobile-settings-ipc-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const main = join(dir, "main.cjs");
  await build({ entryPoints: [fileURLToPath(new URL("./settings-process.cjs", import.meta.url))], bundle: true,
    platform: "node", format: "cjs", outfile: main, external: ["electron"] });
  await writeFile(join(dir, "child.html"), "<!doctype html><title>Secondary frame</title>");
  await writeFile(join(dir, "settings.html"), '<!doctype html><title>Local settings</title><iframe src="child.html"></iframe>');
  const executable = process.env.OMP_E2E_ELECTRON ?? (await import("electron")).default;
  await promisify(execFile)(executable, [main, "--user-data-dir=" + dir, "--use-mock-keychain", "--disable-gpu"], {
    timeout: 30000,
    env: { ...process.env, OMP_MOBILE_IPC_PROFILE: dir,
      OMP_MOBILE_IPC_PRELOAD: fileURLToPath(new URL("../../out/preload/index.cjs", import.meta.url)) },
  });
});
