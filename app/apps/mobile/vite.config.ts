import { builtinModules } from "node:module";
import { defineConfig } from "vite";

const builtins = new Set(builtinModules.map(name => name.replace(/^node:/, "")));
export default defineConfig({
  build: { target: "es2022" },
  plugins: [{
    name: "check-mobile-bundle",
    enforce: "pre",
    resolveId(id) {
      if (id.startsWith("node:") || builtins.has(id) || id.startsWith("@pi-desktop/agent-host")) {
        this.error("Server module imported by mobile WebView: " + id);
      }
    },
    generateBundle(_, bundle) {
      const modules = Object.values(bundle).flatMap(file => file.type === "chunk" ? Object.keys(file.modules) : []);
      if (modules.some(id => /browser-external|\/agent-host\/|\bnode:/.test(id))) this.error("Server code in mobile bundle");
      this.info("Audited " + modules.length + " bundled WebView modules");
    },
  }],
});
