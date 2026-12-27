import { describe, expect, it } from "vitest";
import {
  LABSCRIPT_MAX_ARRAY_ITEMS,
  LABSCRIPT_MAX_LITERAL_DEPTH,
  LABSCRIPT_MAX_SOURCE_BYTES,
  LABSCRIPT_MAX_STATEMENTS,
  LABSCRIPT_MAX_STRING_LENGTH,
  LABSCRIPT_MAX_TOKENS,
  compileLabScript,
  createDeclarativeLabScriptAdapters,
  executeLabScriptTransaction,
  parseLabScript,
  tokenizeLabScript,
  validateCompiledLabScript,
} from "./index";
import { hashCanonical } from "../simulation/replay";

describe("LabScript security boundary", () => {
  it.each([
    ["dynamic evaluation", `labscript 1; eval {source:"1 + 1"};`],
    ["function construction", `labscript 1; Function {source:"return 1"};`],
    ["dynamic import", `labscript 1; run {duration:1,seed:0}; import("module");`],
    ["filesystem", `labscript 1; run {duration:1,seed:0,path:fs.readFile};`],
    ["shell/process", `labscript 1; run {duration:1,seed:process.exit};`],
    ["credentials", `labscript 1; export {id:"x",kind:credentials};`],
    ["network", `labscript 1; run {duration:fetch("https://invalid"),seed:0};`],
    ["DOM/window", `labscript 1; run {duration:window.document,seed:0};`],
    ["recursion", `labscript 1; function recurse {call:recurse};`],
    ["unbounded loop", `labscript 1; while {condition:true};`],
    ["prototype mutation", `labscript 1; body {action:"create",id:"x",definition:{__proto__: {polluted:true}}};`],
    ["constructor key", `labscript 1; body {action:"create",id:"x",definition:{constructor: "bad"}};`],
  ])("makes %s syntax unreachable", (_capability, source) => {
    expect(parseLabScript(source).ok).toBe(false);
  });

  it("enforces source, token, statement, string, array, and nesting bounds", () => {
    expect(tokenizeLabScript("x".repeat(LABSCRIPT_MAX_SOURCE_BYTES + 1)).ok).toBe(false);
    const tooManyTokens = `labscript 1; ${"body {};".repeat(Math.ceil(LABSCRIPT_MAX_TOKENS / 4) + 1)}`;
    expect(tokenizeLabScript(tooManyTokens).ok).toBe(false);
    expect(parseLabScript(`labscript 1; ${"body {};".repeat(LABSCRIPT_MAX_STATEMENTS + 1)}`).ok).toBe(false);
    expect(parseLabScript(`labscript 1; body {action:"${"x".repeat(LABSCRIPT_MAX_STRING_LENGTH + 1)}"};`).ok).toBe(false);
    expect(parseLabScript(`labscript 1; body {items:[${Array.from({ length: LABSCRIPT_MAX_ARRAY_ITEMS + 1 }, () => "0").join(",")} ]};`).ok).toBe(false);
    const nested = `${"[".repeat(LABSCRIPT_MAX_LITERAL_DEPTH + 2)}0${"]".repeat(LABSCRIPT_MAX_LITERAL_DEPTH + 2)}`;
    expect(parseLabScript(`labscript 1; body {items:${nested}};`).ok).toBe(false);
  });

  it("rejects malformed numbers, escapes, duplicate keys, trailing commas, and unsupported grammar", () => {
    const sources = [
      `labscript 1; run {duration:1e999,seed:0};`,
      String.raw`labscript 1; report {id:"\x41",format:"json"};`,
      `labscript 1; run {duration:1,duration:2,seed:0};`,
      `labscript 1; run {duration:1,seed:0,};`,
      `labscript 2;`,
      `labscript 1; run({duration:1,seed:0});`,
      `labscript 1; run {duration:1 + 2,seed:0};`,
    ];
    for (const source of sources) expect(parseLabScript(source).ok).toBe(false);
  });

  it("terminates deterministically for a seeded malformed-input corpus", () => {
    const alphabet = "abcXYZ019{}[]:,;#\\\"()=><._- \n";
    let state = 0x5eed1234;
    for (let caseIndex = 0; caseIndex < 500; caseIndex += 1) {
      state = xorshift(state);
      const length = state % 300;
      let source = "";
      for (let index = 0; index < length; index += 1) {
        state = xorshift(state);
        source += alphabet[state % alphabet.length];
      }
      const first = parseLabScript(source);
      const second = parseLabScript(source);
      expect(second).toEqual(first);
    }
  });

  it("rejects programmatically forged AST keys before compilation", () => {
    const parsed = parseLabScript(`labscript 1; units {action:"use",contextId:"units",contextHash:"fnv1a32:12345678"};`);
    if (!parsed.ok) throw new Error("fixture did not parse");
    const forged = structuredClone(parsed.document) as typeof parsed.document;
    const payload = forged.statements[0].payload as unknown as { entries: Array<unknown> };
    payload.entries.push({
      key: "__proto__",
      keySpan: forged.span,
      value: { kind: "object", entries: [], span: forged.span },
    });
    expect(() => compileLabScript(forged, {
      unitContexts: [{ id: "units", hash: "fnv1a32:12345678" }],
      bodyIds: [], spacecraft: [], maneuvers: [], extensionIds: [],
    }, createDeclarativeLabScriptAdapters())).toThrow(/Unsafe LabScript object key/);
  });

  it("authenticates compiled plans and never forwards forged host actions", async () => {
    const parsed = parseLabScript(`labscript 1; units {action:"use",contextId:"units",contextHash:"fnv1a32:12345678"}; run {duration:1,seed:0};`);
    if (!parsed.ok) throw new Error("fixture did not parse");
    const compiled = compileLabScript(parsed.document, {
      unitContexts: [{ id: "units", hash: "fnv1a32:12345678" }],
      bodyIds: [], spacecraft: [], maneuvers: [], extensionIds: [],
    }, createDeclarativeLabScriptAdapters());
    const forgedBase = {
      ...compiled,
      operations: compiled.operations.map((operation, index) => index === 1
        ? { ...operation, effect: { kind: "host-action", action: "network", value: {} } }
        : operation),
    };
    const { compiledHash, ...canonical } = forgedBase;
    expect(compiledHash).toBe(compiled.compiledHash);
    const forged = { ...canonical, compiledHash: hashCanonical(canonical) };
    expect(validateCompiledLabScript(forged)).toMatchObject({ ok: false });
    let applied = 0;
    const result = await executeLabScriptTransaction(forged as typeof compiled, { count: 0 }, 0, {
      apply: (state) => { applied += 1; return state; },
      validate: () => ({ ok: true as const }),
      commitAtomically: async () => ({ ok: true as const, revision: 1, committedHash: "never" }),
    });
    expect(result.status).toBe("runtime-failed");
    expect(applied).toBe(0);
  });

  it("keeps compiled lifecycle plans frozen and rejects serialized or rehashed forgeries", async () => {
    const parsed = parseLabScript(`labscript 1;
units {action:"use",contextId:"units",contextHash:"fnv1a32:12345678"};
body {action:"create",id:"vehicle",definition:{mass:1,fixed:false}};
spacecraft {action:"attach",id:"craft",bodyId:"vehicle",definition:{dryMass:1}};
maneuver {action:"add",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:1,simulationTime:1,definition:{kind:"impulse"}};
maneuver {action:"execute",id:"burn",spacecraftId:"craft",bodyId:"vehicle",coreStep:1,simulationTime:1};`);
    if (!parsed.ok) throw new Error("fixture did not parse");
    const compiled = compileLabScript(parsed.document, {
      unitContexts: [{ id: "units", hash: "fnv1a32:12345678" }],
      bodyIds: [], spacecraft: [], maneuvers: [], extensionIds: [],
    }, createDeclarativeLabScriptAdapters());
    expect(validateCompiledLabScript(compiled)).toMatchObject({ ok: true });
    expect(Object.isFrozen(compiled)).toBe(true);
    expect(Object.isFrozen(compiled.operations)).toBe(true);
    expect(Object.isFrozen(compiled.operations[4].effect)).toBe(true);

    const serialized = structuredClone(compiled);
    expect(validateCompiledLabScript(serialized)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/trusted in-process compiler/i),
    });

    const forgedBase = {
      ...serialized,
      operations: serialized.operations.map((operation, index) => index === 4
        ? {
            ...operation,
            effect: {
              ...operation.effect,
              value: { ...(operation.effect as { value: Record<string, unknown> }).value, id: "__proto__" },
            },
          }
        : operation),
    };
    const { compiledHash, ...canonical } = forgedBase;
    expect(compiledHash).toBe(compiled.compiledHash);
    const forged = { ...canonical, compiledHash: hashCanonical(canonical) };
    expect(validateCompiledLabScript(forged)).toMatchObject({ ok: false });

    let applied = 0;
    const result = await executeLabScriptTransaction(forged as typeof compiled, { count: 0 }, 0, {
      apply: (state) => { applied += 1; return state; },
      validate: () => ({ ok: true as const }),
      commitAtomically: async () => ({ ok: true as const, revision: 1, committedHash: "never" }),
    });
    expect(result.status).toBe("runtime-failed");
    expect(applied).toBe(0);
  });
});

function xorshift(value: number): number {
  let next = value >>> 0;
  next ^= next << 13;
  next ^= next >>> 17;
  next ^= next << 5;
  return next >>> 0;
}
