import type { LabScriptDiagnostic } from "./token";

export function sortLabScriptDiagnostics(
  diagnostics: readonly LabScriptDiagnostic[],
): readonly LabScriptDiagnostic[] {
  return [...diagnostics].sort((left, right) =>
    left.span.start.offset - right.span.start.offset ||
    left.code.localeCompare(right.code) ||
    left.message.localeCompare(right.message));
}
export function hasLabScriptErrors(diagnostics: readonly LabScriptDiagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === "error");
}
