import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  canonicalizeMissionControlAssetGraphSource,
  createMissionControlAssetGraphVersion,
  injectMissionControlAssetVersionMeta,
  injectMissionControlServiceWorkerAssetVersion,
  MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER,
  serializeMissionControlBuildDescriptor,
  type MissionControlAssetGraphEntry,
} from "./assetGraphVersion";

describe("Mission Control emitted asset graph version", () => {
  it("changes for root JavaScript, root CSS, lazy, Worker, manifest, icon, and service-Worker changes", () => {
    const baseline = completeGraph();
    const baselineVersion = createMissionControlAssetGraphVersion(baseline);
    for (const path of [
      "/assets/index-A.js",
      "/assets/index-A.css",
      "/assets/LazyWorkspace-A.js",
      "/assets/dedicatedMissionWorker-A.js",
      "/manifest.webmanifest",
      "/mission-control-icon.svg",
      "/mission-control-sw.js",
    ]) {
      const changed = baseline.map((entry) => entry.path === path
        ? { ...entry, source: `${String(entry.source)}\nchanged:${path}` }
        : entry);
      expect(createMissionControlAssetGraphVersion(changed), path).not.toBe(baselineVersion);
    }
  });

  it("is canonical across enumeration order and rejects an incomplete executable graph", () => {
    const graph = completeGraph();
    expect(createMissionControlAssetGraphVersion([...graph].reverse())).toBe(createMissionControlAssetGraphVersion(graph));
    expect(() => createMissionControlAssetGraphVersion(
      graph.filter((entry) => !entry.path.toLowerCase().includes("worker")),
    )).toThrow(/Worker/u);
  });

  it("canonicalizes LF, CRLF, and lone-CR text without changing binary asset bytes", () => {
    const lf = graphWithLineEnding("\n");
    const crlf = graphWithLineEnding("\r\n");
    const cr = graphWithLineEnding("\r");
    expect(createMissionControlAssetGraphVersion(crlf)).toBe(createMissionControlAssetGraphVersion(lf));
    expect(createMissionControlAssetGraphVersion(cr)).toBe(createMissionControlAssetGraphVersion(lf));
    expect(canonicalizeMissionControlAssetGraphSource(
      "/index.html",
      "<html>\r\n<head></head>\r<body></body>\n</html>",
    )).toBe("<html>\n<head></head>\n<body></body>\n</html>");

    const binary = new Uint8Array([0, 13, 10, 255]);
    const canonicalBinary = canonicalizeMissionControlAssetGraphSource("/assets/reference.bin", binary);
    expect(canonicalBinary).toBeInstanceOf(Uint8Array);
    expect([...(canonicalBinary as Uint8Array)]).toEqual([...binary]);

    const binaryChanged = lf.map((entry) => entry.path === "/assets/reference.bin"
      ? { ...entry, source: new Uint8Array([0, 13, 10, 254]) }
      : entry);
    expect(createMissionControlAssetGraphVersion(binaryChanged)).not.toBe(
      createMissionControlAssetGraphVersion(lf),
    );
  });

  it("canonicalizes index source before Vite performs its core HTML transform", async () => {
    const config = await readFile("vite.config.ts", "utf8");
    const hookStart = config.indexOf("    transformIndexHtml: {");
    const bundleStart = config.indexOf("    generateBundle(", hookStart);
    expect(hookStart).toBeGreaterThanOrEqual(0);
    expect(bundleStart).toBeGreaterThan(hookStart);
    const hook = config.slice(hookStart, bundleStart);
    expect(hook).toContain('order: "pre"');
    expect(hook).toContain('canonicalizeMissionControlAssetGraphSource("/index.html", html)');
  });

  it("injects one shared graph version into the intentionally post-digest meta, Worker, and descriptor carriers", () => {
    const version = createMissionControlAssetGraphVersion(completeGraph());
    const html = injectMissionControlAssetVersionMeta("<!doctype html><html><head></head><body></body></html>", version);
    const worker = injectMissionControlServiceWorkerAssetVersion(
      `const ASSET_VERSION = "${MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER}";`,
      version,
    );
    expect(html).toContain(`content="${version}"`);
    expect(worker).toContain(`"${version}"`);
    expect(worker).not.toContain(MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER);
    expect(JSON.parse(serializeMissionControlBuildDescriptor(version))).toEqual({ schemaVersion: 1, assetVersion: version });
  });
});

function graphWithLineEnding(lineEnding: "\n" | "\r\n" | "\r"): readonly MissionControlAssetGraphEntry[] {
  return completeGraph().map((entry) => typeof entry.source === "string"
    ? { ...entry, source: `${entry.source}${lineEnding}second-line${lineEnding}` }
    : entry);
}

function completeGraph(): readonly MissionControlAssetGraphEntry[] {
  return [
    { path: "/index.html", source: '<script src="/assets/index-A.js"></script>' },
    { path: "/assets/index-A.js", source: 'import("./LazyWorkspace-A.js")' },
    { path: "/assets/index-A.css", source: ":root{color:black}" },
    { path: "/assets/LazyWorkspace-A.js", source: "export const lazy = true" },
    { path: "/assets/dedicatedMissionWorker-A.js", source: "self.onmessage = () => undefined" },
    { path: "/manifest.webmanifest", source: '{"name":"Mission Control"}' },
    { path: "/mission-control-icon.svg", source: "<svg></svg>" },
    { path: "/mission-control-sw.js", source: `const ASSET_VERSION = "${MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER}";` },
    { path: "/assets/reference.bin", source: new Uint8Array([0, 13, 10, 255]) },
  ];
}