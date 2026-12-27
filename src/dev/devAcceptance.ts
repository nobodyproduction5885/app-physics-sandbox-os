import {
  createExperimentRepository,
  MemoryExperimentRepository,
  type ExperimentRepository
} from "../experiments/persistence/experimentRepository";

const REPOSITORY_PARAMETER = "orbital-acceptance-repository";
const COMPARISON_PARAMETER = "orbital-acceptance-comparison";
const STUDY_WORKER_PARAMETER = "orbital-acceptance-study-worker";

/**
 * Development-only browser acceptance seams. Production builds ignore every
 * parameter, and normal development URLs keep the production repository path.
 */
export function createDevAcceptanceRepository(
  search: string,
  delegateFactory: () => ExperimentRepository = createExperimentRepository,
  development = import.meta.env.DEV
): ExperimentRepository | undefined {
  if (!development) return undefined;
  const mode = new URLSearchParams(search).get(REPOSITORY_PARAMETER);
  if (mode === "volatile") return new MemoryExperimentRepository();
  if (mode === "fail-once") {
    return new FailOnceExperimentRepository(delegateFactory());
  }
  return undefined;
}

export function devComparisonMassInjectionEnabled(
  search: string,
  development = import.meta.env.DEV
): boolean {
  return development &&
    new URLSearchParams(search).get(COMPARISON_PARAMETER) === "uncontrolled-mass";
}

export function devStudyWorkerFailureEnabled(
  search: string,
  development = import.meta.env.DEV
): boolean {
  return development &&
    new URLSearchParams(search).get(STUDY_WORKER_PARAMETER) === "fail-next-startup";
}

class FailOnceExperimentRepository implements ExperimentRepository {
  readonly storageKind: ExperimentRepository["storageKind"];
  readonly durable: boolean;
  private rejectNextSave = true;

  constructor(private readonly delegate: ExperimentRepository) {
    this.storageKind = delegate.storageKind;
    this.durable = delegate.durable;
  }

  list: ExperimentRepository["list"] = (options) => this.delegate.list(options);
  get: ExperimentRepository["get"] = (id) => this.delegate.get(id);
  delete: ExperimentRepository["delete"] = (id) => this.delegate.delete(id);
  duplicate: ExperimentRepository["duplicate"] = (id, title) =>
    this.delegate.duplicate(id, title);
  rename: ExperimentRepository["rename"] = (id, title) =>
    this.delegate.rename(id, title);
  setArchived: ExperimentRepository["setArchived"] = (id, archived) =>
    this.delegate.setArchived(id, archived);
  getRecoveryIssues: ExperimentRepository["getRecoveryIssues"] = () =>
    this.delegate.getRecoveryIssues();

  async save(
    document: Parameters<ExperimentRepository["save"]>[0]
  ): ReturnType<ExperimentRepository["save"]> {
    if (this.rejectNextSave) {
      this.rejectNextSave = false;
      throw new DOMException(
        "Acceptance injection: durable transaction write failed.",
        "UnknownError"
      );
    }
    return this.delegate.save(document);
  }
}
