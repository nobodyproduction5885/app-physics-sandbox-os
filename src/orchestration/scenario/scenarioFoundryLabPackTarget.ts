import type {
  LabPackAtomicCommitRequest,
  LabPackImportTarget,
  LabPackTargetDocument,
  LabPackTargetInventory,
} from "../../labpacks/import";

export interface ScenarioFoundryLabPackTargetState extends LabPackTargetInventory {
  readonly lastPlanHash: string | null;
}

export class ScenarioFoundryLabPackTarget implements LabPackImportTarget {
  public constructor(
    private readonly readState: () => ScenarioFoundryLabPackTargetState,
    private readonly commitState: (state: ScenarioFoundryLabPackTargetState) => Promise<void>,
  ) {}

  public async readInventory(): Promise<LabPackTargetInventory> {
    const state = this.readState();
    return { generation: state.generation, documents: structuredClone(state.documents) };
  }

  public async commitAtomic(request: LabPackAtomicCommitRequest): Promise<void> {
    const current = this.readState();
    if (!Number.isSafeInteger(request.expectedGeneration) || request.expectedGeneration !== current.generation) {
      throw new Error(`Mounted Lab Pack target generation changed from ${request.expectedGeneration} to ${current.generation}.`);
    }
    if (!/^fnv1a32:[0-9a-f]{8}$/u.test(request.planHash)) {
      throw new Error("Mounted Lab Pack target refused an invalid staged-plan hash.");
    }
    const next = current.documents.map((document) => structuredClone(document));
    for (const operation of request.operations) {
      const index = next.findIndex((document) => document.kind === operation.kind && document.id === operation.id);
      if (operation.action === "insert") {
        if (index >= 0 || operation.expectedContentHash !== null) {
          throw new Error(`Mounted Lab Pack insert conflicts with '${operation.kind}:${operation.id}'.`);
        }
      } else {
        if (index < 0 || next[index].builtIn || next[index].mutability !== "mutable" ||
            next[index].contentHash !== operation.expectedContentHash) {
          throw new Error(`Mounted Lab Pack replace refused stale or immutable '${operation.kind}:${operation.id}'.`);
        }
      }
      const document: LabPackTargetDocument = {
        kind: operation.kind,
        id: operation.id,
        contentHash: operation.contentHash,
        mutability: operation.mutability,
        builtIn: false,
        document: structuredClone(operation.document),
      };
      if (index < 0) next.push(document);
      else next[index] = document;
    }
    next.sort((left, right) => left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id));
    await this.commitState({ generation: current.generation + 1, documents: next, lastPlanHash: request.planHash });
  }
}
