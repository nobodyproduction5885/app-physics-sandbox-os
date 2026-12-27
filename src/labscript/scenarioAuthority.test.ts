import { describe, expect, it } from "vitest";
import { unitContextHash } from "../units";
import { createBoundedEscapeCaptureScenario, createCustomOrbitalTransferScenario } from "../scenarios/fixtures";
import { createScenarioRepository } from "../scenarios/persistence";
import { createMountedScenarioLabScriptSource } from "../orchestration/scenario/scenarioFoundryController";
import {
  compileLabScript,
  createDeclarativeLabScriptAdapters,
  dryRunLabScript,
} from "./compiler";
import { executeLabScriptTransaction } from "./executor";
import { parseLabScript } from "./parser";
import { createScenarioLabScriptTransactionAdapter, type ScenarioLabScriptAuthority } from "./scenarioAuthority";
import { serializeLabScriptDocument } from "./serialization";

describe("Scenario Foundry LabScript authority", () => {
  it("parses, round-trips, dry-runs, and atomically composes both scenarios through the same declarative contract", async () => {
    for (const [index, scenario] of [createCustomOrbitalTransferScenario(), createBoundedEscapeCaptureScenario()].entries()) {
      const contextHash = unitContextHash(scenario.missionPlan.unitContext);
      const source = [
        "labscript 1;",
        `units ${JSON.stringify({ action: "use", contextId: scenario.missionPlan.unitContext.id, contextHash })};`,
        `scenario ${JSON.stringify({ action: "create", id: scenario.id, contentHash: scenario.contentHash })};`,
        "",
      ].join("\n");
      const parsed = parseLabScript(source);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
      const canonical = serializeLabScriptDocument(parsed.document);
      expect(parseLabScript(canonical)).toMatchObject({ ok: true });
      const analysisContext = {
        unitContexts: [{ id: scenario.missionPlan.unitContext.id, hash: contextHash }],
        bodyIds: [],
        spacecraft: [],
        maneuvers: [],
        extensionIds: [],
      };
      const adapters = createDeclarativeLabScriptAdapters();
      const dryRun = dryRunLabScript(parsed.document, analysisContext, adapters);
      const compiled = compileLabScript(parsed.document, analysisContext, adapters);
      expect(dryRun.compiledHash).toBe(compiled.compiledHash);
      expect(compiled.operations.map((operation) => operation.sourceSpan)).toEqual(parsed.document.statements.map((statement) => statement.span));
      const repository = createScenarioRepository({ repositoryId: `scenario-repository:labscript-${index}` });
      const currentAuthority: ScenarioLabScriptAuthority = {
        profileId: `profile:labscript-${index}`,
        repositoryId: repository.repositoryId,
        storageId: `storage:labscript-${index}`,
        workspaceId: `workspace:labscript-${index}`,
        workspaceGeneration: 1,
        registryHash: "fnv1a32:12345678",
        outputGeneration: 0,
      };
      const adapter = createScenarioLabScriptTransactionAdapter({
        repository,
        expectedAuthority: currentAuthority,
        currentAuthority: () => currentAuthority,
        resolveScenario: (id, contentHash) => id === scenario.id && contentHash === scenario.contentHash ? scenario : null,
      });
      const evidence = await executeLabScriptTransaction(compiled, { revision: 0, scenario: null }, 0, adapter);
      expect(evidence.status).toBe("completed");
      expect((await repository.get(scenario.id))?.contentHash).toBe(scenario.contentHash);

      const staleRepository = createScenarioRepository({ repositoryId: `scenario-repository:stale-${index}` });
      const staleAdapter = createScenarioLabScriptTransactionAdapter({
        repository: staleRepository,
        expectedAuthority: { ...currentAuthority, repositoryId: staleRepository.repositoryId },
        currentAuthority: () => ({ ...currentAuthority, repositoryId: staleRepository.repositoryId, outputGeneration: 2 }),
        resolveScenario: (id, contentHash) => id === scenario.id && contentHash === scenario.contentHash ? scenario : null,
      });
      const stale = await executeLabScriptTransaction(compiled, { revision: 0, scenario: null }, 0, staleAdapter);
      expect(stale.status).toBe("commit-failed");
      expect(await staleRepository.get(scenario.id)).toBeNull();
    }
  });

  it("supports the new bounded statement families and rejects arbitrary executable syntax", () => {
    const source = `labscript 1;\nunits {action:"use",contextId:"u",contextHash:"fnv1a32:12345678"};\n` +
      `reference {action:"create",id:"r",definition:{kind:"offline"}};\n` +
      `engine {action:"create",id:"e",definition:{kind:"bounded"}};\n` +
      `objective {action:"create",id:"o",definition:{metric:"final-mass"}};\n` +
      `constraint {action:"create",id:"c",definition:{metric:"duration"}};\n` +
      `template {action:"create",id:"t",definition:{version:1}};\n` +
      `study {id:"s",family:"uncertainty",seed:7,definition:{samples:8}};\n` +
      `reportlayout {id:"l",definition:{rows:[]}};\n` +
      `book {action:"draft",id:"b",definition:{steps:[]}};\n` +
      `package {id:"p",format:"pslab",definition:{documents:[]}};\n`;
    expect(parseLabScript(source)).toMatchObject({ ok: true });
    expect(parseLabScript("labscript 1; eval {code:\"process.exit()\"};")).toMatchObject({ ok: false });
    expect(parseLabScript("labscript 1; import {module:\"https://example.invalid\"};")).toMatchObject({ ok: false });
  });

  it("composes both required Scenarios from individual bounded authoring statements without fixture resolution", async () => {
    for (const [index, target] of [createCustomOrbitalTransferScenario(), createBoundedEscapeCaptureScenario()].entries()) {
      const source = createMountedScenarioLabScriptSource(target, target.id);
      const parsed = parseLabScript(source);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
      const context = {
        unitContexts: [{ id: target.missionPlan.unitContext.id, hash: target.missionPlan.unitContextHash }],
        bodyIds: [],
        spacecraft: [],
        maneuvers: [],
        extensionIds: [],
      };
      const adapters = createDeclarativeLabScriptAdapters();
      const compiled = compileLabScript(parsed.document, context, adapters);
      expect(dryRunLabScript(parsed.document, context, adapters).compiledHash).toBe(compiled.compiledHash);
      const repository = createScenarioRepository({ repositoryId: `scenario-repository:composition-${index}` });
      const authority: ScenarioLabScriptAuthority = {
        profileId: `profile:composition-${index}`,
        repositoryId: repository.repositoryId,
        storageId: `storage:composition-${index}`,
        workspaceId: `workspace:composition-${index}`,
        workspaceGeneration: 1,
        registryHash: "fnv1a32:12345678",
        outputGeneration: 0,
      };
      const adapter = createScenarioLabScriptTransactionAdapter({
        repository,
        expectedAuthority: authority,
        currentAuthority: () => authority,
        resolveScenario: () => { throw new Error("Whole-Scenario resolution must not run during composition."); },
      });
      const evidence = await executeLabScriptTransaction(compiled, { revision: 0, scenario: null }, 0, adapter);
      if (evidence.status !== "completed") throw new Error(evidence.error ?? evidence.status);
      expect(evidence).toMatchObject({ status: "completed", operationsApplied: compiled.operations.length, resultingRevision: 0 });
      const composed = await repository.get(target.id);
      expect(composed).toMatchObject({
        id: target.id,
        revision: 0,
        model: { helperRegime: "manual" },
        missionPlan: {
          engines: [{ label: target.missionPlan.engines[0].label }],
          spacecraft: [{ label: target.missionPlan.spacecraft[0].label }],
        },
        templateRefs: target.templateRefs,
      });
      expect(composed?.missionPlan.baseline.snapshot.bodies[0].label).toBe(target.missionPlan.baseline.snapshot.bodies[0].label);
    }
  });

  it("fails closed on duplicate create, missing replace, and dependent removal without repository mutation", async () => {
    const target = createCustomOrbitalTransferScenario();
    const body = target.missionPlan.baseline.snapshot.bodies[0];
    const bodyCreate = `body ${JSON.stringify({ action: "create", id: body.id, definition: body })};`;
    const canonical = createMountedScenarioLabScriptSource(target, "scenario:lifecycle-strict");
    const invalidSources = [
      canonical.replace(bodyCreate, `${bodyCreate}\n${bodyCreate}`),
      canonical.replace(bodyCreate, `body ${JSON.stringify({ action: "replace", id: body.id, definition: body })};`),
      `${canonical}body ${JSON.stringify({ action: "delete", id: body.id })};\n`,
    ];
    for (const [index, source] of invalidSources.entries()) {
      const repository = createScenarioRepository({ repositoryId: `scenario-repository:lifecycle-${index}` });
      const authority: ScenarioLabScriptAuthority = {
        profileId: `profile:lifecycle-${index}`,
        repositoryId: repository.repositoryId,
        storageId: `storage:lifecycle-${index}`,
        workspaceId: `workspace:lifecycle-${index}`,
        workspaceGeneration: 1,
        registryHash: "fnv1a32:12345678",
        outputGeneration: 0,
      };
      const parsed = parseLabScript(source);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
      const context = {
        unitContexts: [{ id: target.missionPlan.unitContext.id, hash: target.missionPlan.unitContextHash }],
        bodyIds: [], spacecraft: [], maneuvers: [], extensionIds: [],
      };
      try {
        const compiled = compileLabScript(parsed.document, context, createDeclarativeLabScriptAdapters());
        const evidence = await executeLabScriptTransaction(compiled, { revision: 0, scenario: null }, 0,
          createScenarioLabScriptTransactionAdapter({
            repository,
            expectedAuthority: authority,
            currentAuthority: () => authority,
            resolveScenario: () => { throw new Error("Whole-Scenario resolution must remain unavailable."); },
          }));
        expect(evidence.status).not.toBe("completed");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
      expect(await repository.get("scenario:lifecycle-strict")).toBeNull();
    }
  });
});
