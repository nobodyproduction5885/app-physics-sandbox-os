import { describe, expect, it, vi } from "vitest";
import { hashCanonical } from "../simulation/replay";
import {
  analyzeLabScript,
  appendLabScriptRunHistory,
  compileLabScript,
  createDeclarativeLabScriptAdapters,
  createLabScriptEditorDocument,
  dryRunLabScript,
  executeLabScriptTransaction,
  hashLabScriptDocument,
  parseCanonicalLabScriptDocument,
  parseLabScript,
  redoLabScriptEditor,
  serializeLabScriptDocument,
  undoLabScriptEditor,
  updateLabScriptEditor,
  type LabScriptAnalysisContext,
  type LabScriptExecutionEvidence,
  type LabScriptTransactionAdapter,
} from "./index";

const context: LabScriptAnalysisContext = {
  unitContexts: [{ id: "units.normalized", hash: "unit-hash-v1" }],
  bodyIds: [],
  spacecraft: [],
  maneuvers: [],
  extensionIds: ["builtin.distance"],
};

const completeSource = `# deterministic mission-control program
labscript 1;
units {action: "use", contextId: "units.normalized", contextHash: "unit-hash-v1"};
body {action: "create", id: "orbiter", definition: {mass: 1, fixed: false}};
spacecraft {action: "attach", id: "craft", bodyId: "orbiter", definition: {dryMass: 1}};
maneuver {action: "add", id: "burn-1", spacecraftId: "craft", bodyId: "orbiter", coreStep: 4, simulationTime: 2, definition: {kind: "impulse"}};
run {duration: 10, seed: 42};
step {count: 5};
checkpoint {id: "after-burn", label: "After burn"};
measure {id: "range", metric: "distance", bodyIds: ["orbiter"], extensionId: "builtin.distance"};
compare {id: "comparison-1", controlId: "control", variantId: "variant"};
sweep {id: "sweep-1", sampleCount: 3, workerCount: 2, seed: 7, definition: {parameter: "mass"}};
assert {path: "counter", operator: "equals", value: 10};
report {id: "report-1", format: "json"};
export {id: "export-1", kind: "lab-pack"};
`;

const lifecycleSource = `labscript 1;
units {action: "use", contextId: "units.normalized", contextHash: "unit-hash-v1"};
body {action: "create", id: "scratch", definition: {mass: 1, fixed: false}};
body {action: "replace", id: "scratch", definition: {mass: 2, fixed: true}};
body {action: "delete", id: "scratch"};
body {action: "create", id: "vehicle", definition: {mass: 10, fixed: false}};
spacecraft {action: "attach", id: "temporary-craft", bodyId: "vehicle", definition: {dryMass: 1}};
spacecraft {action: "detach", id: "temporary-craft", bodyId: "vehicle"};
spacecraft {action: "attach", id: "craft", bodyId: "vehicle", definition: {dryMass: 1}};
maneuver {action: "add", id: "burn-1", spacecraftId: "craft", bodyId: "vehicle", coreStep: 1, simulationTime: 1, definition: {kind: "impulse"}};
maneuver {action: "execute", id: "burn-1", spacecraftId: "craft", bodyId: "vehicle", coreStep: 1, simulationTime: 1};
maneuver {action: "add", id: "burn-2", spacecraftId: "craft", bodyId: "vehicle", coreStep: 2, simulationTime: 2, definition: {kind: "impulse"}};
maneuver {action: "remove", id: "burn-2", spacecraftId: "craft", bodyId: "vehicle", coreStep: 2, simulationTime: 2};
maneuver {action: "add", id: "burn-2", spacecraftId: "craft", bodyId: "vehicle", coreStep: 3, simulationTime: 3, definition: {kind: "impulse"}};
`;

function parsed(source = completeSource) {
  const result = parseLabScript(source);
  if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join(" "));
  return result.document;
}

describe("LabScript deterministic language", () => {
  it("parses every statement family with precise source locations and bounded static resources", () => {
    const document = parsed();
    expect(document.statements.map((statement) => statement.kind)).toEqual([
      "units", "body", "spacecraft", "maneuver", "run", "step", "checkpoint", "measurement",
      "comparison", "sweep", "assertion", "report", "export",
    ]);
    expect(document.statements[0].span.start.line).toBe(3);
    expect(document.statements[0].span.start.column).toBe(1);
    expect(document.statements.every((statement) => statement.span.end.offset > statement.span.start.offset)).toBe(true);

    const analysis = analyzeLabScript(document, context);
    expect(analysis.ok).toBe(true);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.resources).toEqual({
      statements: 13,
      runDuration: 10,
      coreSteps: 5,
      sweepSamples: 3,
      outputs: 2,
      generatedDocuments: 7,
      compiledOperations: 19,
    });
  });

  it("canonicalizes formatting and object-key order into one stable semantic hash", () => {
    const left = parsed(`labscript 1;\nunits {action:"use",contextId:"units.normalized",contextHash:"unit-hash-v1"};\nrun {duration:2,seed:1};`);
    const right = parsed(`  labscript 1; # comment\nunits { contextHash: "unit-hash-v1", contextId: "units.normalized", action: "use" };\nrun { seed: 1, duration: 2 };`);
    expect(hashLabScriptDocument(left)).toBe(hashLabScriptDocument(right));
    const canonical = serializeLabScriptDocument(left);
    expect(serializeLabScriptDocument(parseCanonicalLabScriptDocument(canonical))).toBe(canonical);
  });

  it("rejects unresolved references, incompatible units, implicit randomness, and resource overflow before compilation", () => {
    const result = parseLabScript(`labscript 1;
units {action:"use",contextId:"units.normalized",contextHash:"wrong"};
spacecraft {action:"attach",id:"lost",bodyId:"missing",definition:{}};
run {duration:1,seed:-1};
sweep {id:"huge",sampleCount:1025,workerCount:17,seed:0,definition:{}};`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const analysis = analyzeLabScript(result.document, context);
    expect(analysis.ok).toBe(false);
    expect(analysis.diagnostics.map((item) => item.code)).toEqual(expect.arrayContaining(["LS3006", "LS3021", "LS3040", "LS3080"]));
  });

  it("dry-runs without mutation and compiles deterministically through trusted declarative adapters", () => {
    const document = parsed();
    const original = JSON.stringify(document);
    const adapters = createDeclarativeLabScriptAdapters();
    const first = dryRunLabScript(document, context, adapters);
    const second = compileLabScript(document, context, adapters);
    expect(JSON.stringify(document)).toBe(original);
    expect(first).toEqual(second);
    expect(first.operations).toHaveLength(13);
    expect(first.operations.map((operation) => operation.sequence)).toEqual([...Array(13).keys()]);
    expect(first.compiledHash).toBe(second.compiledHash);
  });

  it("accepts explicit body, spacecraft, and maneuver lifecycle transitions deterministically", () => {
    const document = parsed(lifecycleSource);
    const analysis = analyzeLabScript(document, context);
    expect(analysis.ok).toBe(true);
    expect(analysis.diagnostics).toEqual([]);

    const original = JSON.stringify(document);
    const adapters = createDeclarativeLabScriptAdapters();
    const dryRun = dryRunLabScript(document, context, adapters);
    const compiled = compileLabScript(document, context, adapters);
    expect(JSON.stringify(document)).toBe(original);
    expect(dryRun).toEqual(compiled);
    expect(compiled.operations.map(({ statementKind }) => statementKind)).toEqual([
      "units", "body", "body", "body", "body", "spacecraft", "spacecraft", "spacecraft",
      "maneuver", "maneuver", "maneuver", "maneuver", "maneuver",
    ]);
  });

  it.each([
    ["a second body create", `body {action:"create",id:"vehicle",definition:{}}; body {action:"create",id:"vehicle",definition:{}};`, "LS3011"],
    ["body replace after delete", `body {action:"create",id:"vehicle",definition:{}}; body {action:"delete",id:"vehicle"}; body {action:"replace",id:"vehicle",definition:{}};`, "LS3013"],
    ["spacecraft detach before attach", `body {action:"create",id:"vehicle",definition:{}}; spacecraft {action:"detach",id:"craft",bodyId:"vehicle"};`, "LS3024"],
    ["a second spacecraft attach", `body {action:"create",id:"vehicle",definition:{}}; spacecraft {action:"attach",id:"craft",bodyId:"vehicle",definition:{}}; spacecraft {action:"attach",id:"craft",bodyId:"vehicle",definition:{}};`, "LS3022"],
    ["maneuver execute before add", `body {action:"create",id:"vehicle",definition:{}}; spacecraft {action:"attach",id:"craft",bodyId:"vehicle",definition:{}}; maneuver {action:"execute",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:1,simulationTime:1};`, "LS3036"],
    ["maneuver remove before add", `body {action:"create",id:"vehicle",definition:{}}; spacecraft {action:"attach",id:"craft",bodyId:"vehicle",definition:{}}; maneuver {action:"remove",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:1,simulationTime:1};`, "LS3036"],
    ["a second maneuver add", `body {action:"create",id:"vehicle",definition:{}}; spacecraft {action:"attach",id:"craft",bodyId:"vehicle",definition:{}}; maneuver {action:"add",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:1,simulationTime:1,definition:{}}; maneuver {action:"add",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:2,simulationTime:2,definition:{}};`, "LS3035"],
    ["maneuver execute after remove", `body {action:"create",id:"vehicle",definition:{}}; spacecraft {action:"attach",id:"craft",bodyId:"vehicle",definition:{}}; maneuver {action:"add",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:1,simulationTime:1,definition:{}}; maneuver {action:"remove",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:1,simulationTime:1}; maneuver {action:"execute",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:2,simulationTime:2};`, "LS3036"],
  ])("rejects invalid lifecycle order for %s during static analysis", (_label, statements, code) => {
    const document = parsed(`labscript 1;\nunits {action:"use",contextId:"units.normalized",contextHash:"unit-hash-v1"};\n${statements}`);
    const analysis = analyzeLabScript(document, context);
    expect(analysis.ok).toBe(false);
    expect(analysis.diagnostics.map((diagnostic) => diagnostic.code)).toContain(code);
    expect(() => compileLabScript(document, context, createDeclarativeLabScriptAdapters())).toThrow();
  });
});

describe("LabScript atomic execution and editor model", () => {
  interface State { counter: number; applied: readonly string[] }

  function transaction(commit?: LabScriptTransactionAdapter<State>["commitAtomically"]): LabScriptTransactionAdapter<State> {
    return {
      apply(candidate, operation) {
        return { counter: candidate.counter + 1, applied: [...candidate.applied, operation.id] };
      },
      validate(candidate) {
        return Number.isSafeInteger(candidate.counter) ? { ok: true } : { ok: false, error: "invalid counter" };
      },
      commitAtomically: commit ?? (async (input) => ({
        ok: true as const,
        revision: 2,
        committedHash: `counter:${input.candidate.counter}`,
      })),
    };
  }

  it("commits once after every operation and assertion succeeds", async () => {
    const compiled = compileLabScript(parsed(), context, createDeclarativeLabScriptAdapters());
    const commit = vi.fn(async (input: { candidate: State }) => ({ ok: true as const, revision: 2, committedHash: `counter:${input.candidate.counter}` }));
    const state: State = { counter: 0, applied: [] };
    const result = await executeLabScriptTransaction(compiled, state, 1, transaction(commit));
    expect(result.status).toBe("completed");
    expect(result.operationsApplied).toBe(13);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0][0].candidate.counter).toBe(12);
    expect(state).toEqual({ counter: 0, applied: [] });
  });

  it("keeps authoritative state unchanged after a late assertion failure, cancellation, or CAS failure", async () => {
    const document = parsed(completeSource.replace('value: 10', 'value: 999'));
    const compiled = compileLabScript(document, context, createDeclarativeLabScriptAdapters());
    const commit = vi.fn(async () => ({ ok: false as const, error: "stale revision" }));
    const state: State = { counter: 0, applied: [] };
    const failedAssertion = await executeLabScriptTransaction(compiled, state, 1, transaction(commit));
    expect(failedAssertion.status).toBe("assertion-failed");
    expect(failedAssertion.operationsApplied).toBe(10);
    expect(commit).not.toHaveBeenCalled();
    expect(state).toEqual({ counter: 0, applied: [] });

    const valid = compileLabScript(parsed(), context, createDeclarativeLabScriptAdapters());
    const cancelled = await executeLabScriptTransaction(valid, state, 1, transaction(commit), { aborted: true });
    expect(cancelled.status).toBe("cancelled");
    expect(commit).not.toHaveBeenCalled();

    const casCommit = vi.fn(async () => ({ ok: false as const, error: "stale revision" }));
    const stale = await executeLabScriptTransaction(valid, state, 1, transaction(casCommit));
    expect(stale.status).toBe("commit-failed");
    expect(casCommit).toHaveBeenCalledTimes(1);
    expect(state).toEqual({ counter: 0, applied: [] });
  });

  it("maintains bounded mutation-independent undo, redo, diagnostics, and run history", () => {
    const initial = createLabScriptEditorDocument("editor-1");
    const source = "labscript 1;\n# draft";
    const edited = updateLabScriptEditor(initial, source, source.length, source.length, []);
    expect(undoLabScriptEditor(edited).current.source).toBe(initial.current.source);
    expect(redoLabScriptEditor(undoLabScriptEditor(edited)).current.source).toBe(edited.current.source);
    const evidenceBase = {
      version: "mission-control.labscript-execution/1",
      compiledHash: "fnv1a32:11111111",
      status: "completed",
      operationsApplied: 0,
      candidateHash: "fnv1a32:22222222",
      committedHash: "fnv1a32:33333333",
      resultingRevision: 1,
      error: null,
    } as const;
    const evidence: LabScriptExecutionEvidence = {
      ...evidenceBase,
      evidenceHash: hashCanonical(evidenceBase),
    };
    const withRun = appendLabScriptRunHistory(edited, {
      id: "run-1",
      startedAt: "2026-08-16T00:00:00.000Z",
      completedAt: "2026-08-16T00:00:01.000Z",
      evidence,
    });
    expect(withRun.runHistory).toHaveLength(1);
    expect(initial.runHistory).toEqual([]);
  });
});
