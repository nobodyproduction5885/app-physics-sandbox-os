import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  canonicalizeMissionControlAssetGraphSource,
  createMissionControlAssetGraphVersion,
  injectMissionControlAssetVersionMeta,
  injectMissionControlServiceWorkerAssetVersion,
  MISSION_CONTROL_BUILD_DESCRIPTOR_PATH,
  serializeMissionControlBuildDescriptor,
  type MissionControlAssetGraphEntry,
} from "./src/pwa/assetGraphVersion";

const missionControlPublicGraphEntries = [
  ["/mission-control-sw.js", new URL("./public/mission-control-sw.js", import.meta.url)],
  ["/manifest.webmanifest", new URL("./public/manifest.webmanifest", import.meta.url)],
  ["/mission-control-icon.svg", new URL("./public/mission-control-icon.svg", import.meta.url)],
] as const;

export function missionControlAssetGraphPlugin(): Plugin {
  let outputDirectory: string | null = null;
  let assetVersion: string | null = null;
  return {
    name: "mission-control-complete-asset-graph",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        // Vite's core HTML transform can preserve checkout-specific structural
        // whitespace even after CRLF bytes are normalized in generateBundle.
        // Canonicalize the source before Vite processes module/script tags so
        // identical Git content enters the HTML pipeline identically.
        const canonical = canonicalizeMissionControlAssetGraphSource("/index.html", html);
        if (typeof canonical !== "string") {
          throw new Error("Mission Control index source did not remain text.");
        }
        return canonical;
      },
    },
    generateBundle(_options, bundle) {
      const graph = new Map<string, MissionControlAssetGraphEntry>();
      for (const output of Object.values(bundle)) {
        const path = `/${output.fileName}`;
        if (output.type === "chunk") {
          const canonical = canonicalizeMissionControlAssetGraphSource(path, output.code);
          if (typeof canonical !== "string") {
            throw new Error(`Mission Control generated chunk '${path}' did not remain text.`);
          }
          output.code = canonical;
        } else {
          output.source = canonicalizeMissionControlAssetGraphSource(path, output.source);
        }
        graph.set(path, {
          path,
          source: output.type === "chunk" ? output.code : output.source,
        });
      }
      for (const [path, url] of missionControlPublicGraphEntries) {
        graph.set(path, {
          path,
          source: canonicalizeMissionControlAssetGraphSource(path, readFileSync(url)),
        });
      }
      // Hash the complete executable graph after every emitted text asset has
      // been canonicalized to LF. The same canonical bytes are written below,
      // so the graph continues to identify the actual output rather than a
      // checkout-specific abstraction. The two version carriers remain
      // canonical: index.html has no injected graph meta yet, and the Worker
      // still contains its one fixed placeholder. The generated descriptor is
      // intentionally excluded to avoid a self-referential digest.
      assetVersion = createMissionControlAssetGraphVersion([...graph.values()]);
      const index = bundle["index.html"];
      if (!index || index.type !== "asset" || typeof index.source !== "string") {
        throw new Error("Mission Control production build did not emit a text index.html asset.");
      }
      index.source = injectMissionControlAssetVersionMeta(index.source, assetVersion);
      this.emitFile({
        type: "asset",
        fileName: MISSION_CONTROL_BUILD_DESCRIPTOR_PATH.slice(1),
        source: serializeMissionControlBuildDescriptor(assetVersion),
      });
    },
    writeBundle() {
      if (!outputDirectory || !assetVersion) {
        throw new Error("Mission Control asset graph version was not prepared before bundle write.");
      }
      for (const [path, url] of missionControlPublicGraphEntries) {
        const targetPath = resolve(outputDirectory, path.slice(1));
        const canonical = canonicalizeMissionControlAssetGraphSource(path, readFileSync(url));
        if (typeof canonical === "string") writeFileSync(targetPath, canonical, "utf8");
        else writeFileSync(targetPath, canonical);
      }
      const workerPath = resolve(outputDirectory, "mission-control-sw.js");
      const workerSource = readFileSync(workerPath, "utf8");
      writeFileSync(
        workerPath,
        injectMissionControlServiceWorkerAssetVersion(workerSource, assetVersion),
        "utf8",
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), missionControlAssetGraphPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const normalized = id.replaceAll("\\", "/");
          if (normalized.includes("/node_modules/")) return "vendor";
          if (normalized.includes("/src/labscript/") || normalized.includes("/src/extensions/")) {
            return "mission-os-tools";
          }
          if ([
            "/src/labpacks/", "/src/labbooks/", "/src/library/", "/src/reports/", "/src/pwa/",
            "/src/commands/", "/src/workspaces/",
          ].some((segment) => normalized.includes(segment))) {
            return "mission-os-tools";
          }
          if ([
            "/src/missions/", "/src/maneuvers/", "/src/spacecraft/", "/src/mathematics/transfer/",
            "/src/units/", "/src/reference/",
          ].some((segment) => normalized.includes(segment))) {
            return "mission-science";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173
  }
});