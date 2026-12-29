import { describe, expect, it } from "vitest";
import {
  MAX_SCENARIO_REPORT_LAYOUT_ROWS,
  createDefaultScenarioReportLayout,
  createScenarioReportLayout,
  validateScenarioReportLayout,
} from "./scenarioReportLayout";

describe("retained scenario report layouts", () => {
  const { layoutHash, ...definition } = createDefaultScenarioReportLayout();
  const first = definition.rows[0];

  it("preserves the hash across JSON and binds it to the retained rows", () => {
    const copy = JSON.parse(JSON.stringify(createDefaultScenarioReportLayout()));
    validateScenarioReportLayout(copy);
    expect(createScenarioReportLayout(definition).layoutHash).toBe(layoutHash);
    copy.rows[0].label = "Different source caption";
    expect(() => validateScenarioReportLayout(copy)).toThrow(/hash/);
    expect(createDefaultScenarioReportLayout().rows[0].label).toBe(first.label);
  });

  it("rejects duplicate identities and out-of-order rows before issuing a layout", () => {
    const duplicate = [first, { ...first, order: 1 }];
    const reordered = [...definition.rows].reverse();
    for (const rows of [duplicate, reordered, []]) {
      expect(() => createScenarioReportLayout({ ...definition, rows })).toThrow(/invalid/);
    }
  });

  it("allows the exact row limit and refuses one additional valid row", () => {
    const rows = Array.from({ length: MAX_SCENARIO_REPORT_LAYOUT_ROWS + 1 }, (_, order) => ({
      ...first, id: "row:" + order, order,
    }));
    expect(createScenarioReportLayout({ ...definition, rows: rows.slice(0, -1) }).rows)
      .toHaveLength(MAX_SCENARIO_REPORT_LAYOUT_ROWS);
    expect(() => createScenarioReportLayout({ ...definition, rows })).toThrow(/invalid/);
  });
});

