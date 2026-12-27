import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { downloadPortableText } from "./experimentBridge";
import { latestExactArtifact, retainedLabPackDownload, retainedReportDownload } from "./scenarioFoundryDownloads";
import type { ManeuverNode } from "../maneuvers";
import type { MissionConstraint, MissionObjective } from "../missions/model";
import {
  createMountedScenarioLabScriptSource,
  createScenarioFoundryController,
  type NewScenarioInput,
  type ScenarioFoundryController,
} from "../orchestration/scenario/scenarioFoundryController";
import type { ScenarioAuthoringCommand } from "../scenarios/authoring";
import type { ScenarioDocument, ScenarioHelperRegime } from "../scenarios/model";
import { BUILT_IN_SCENARIO_TEMPLATES } from "../scenarios/templates";
import type { SimulationBody } from "../simulation/core";
import type { EngineDefinition, SpacecraftDefinition } from "../spacecraft";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import "./scenarioFoundry/ScenarioFoundryPage.css";

type FoundryPhase = "compose" | "validate" | "execute" | "compare" | "curate" | "teach" | "reuse";
type EntityKind = "body" | "engine" | "spacecraft" | "objective" | "constraint" | "maneuver";
type EntityOperation = "create" | "update" | "delete";
const PHASES: readonly FoundryPhase[] = ["compose", "validate", "execute", "compare", "curate", "teach", "reuse"];
const PHASE_LABELS: Readonly<Record<FoundryPhase, string>> = {
  compose: "Compose", validate: "Validate", execute: "Execute", compare: "Compare",
  curate: "Curate", teach: "Teach", reuse: "Reuse",
};

export interface ScenarioFoundryPageProps {
  readonly profileId?: string;
  readonly controller?: ScenarioFoundryController;
}

export const ScenarioFoundryPage: React.FC<ScenarioFoundryPageProps> = ({ profileId = "default", controller: supplied }) => {
  const sourceController = useMemo(() => supplied ?? createScenarioFoundryController({ profileId }), [profileId, supplied]);
  const [controller, setController] = useState(sourceController);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [phase, setPhase] = useState<FoundryPhase>("compose");
  const [newTitle, setNewTitle] = useState("Mounted orbital transfer");
  const [newSummary, setNewSummary] = useState("A mutable Scenario authored through profile-scoped mounted controls.");
  const [preset, setPreset] = useState<"raising-transfer" | "lowering-transfer" | "escape-capture" | "bounded-rendezvous-intercept">("raising-transfer");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [helper, setHelper] = useState<ScenarioHelperRegime>("manual");
  const [entityKind, setEntityKind] = useState<EntityKind>("body");
  const [entityOperation, setEntityOperation] = useState<EntityOperation>("update");
  const [entityText, setEntityText] = useState("");
  const [cloneId, setCloneId] = useState("");
  const [controlId, setControlId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [labScriptSource, setLabScriptSource] = useState("labscript 1;\n");
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);
  const [importResolution, setImportResolution] = useState<"clone" | "replace" | "skip" | "cancel">("clone");
  const [importedTargetAvailable, setImportedTargetAvailable] = useState(false);
  const launchpadIntent = useLaboratoryUiStore((state) => state.launchpadIntent);
  const consumeLaunchpadNavigation = useLaboratoryUiStore((state) => state.consumeLaunchpadNavigation);
  const [targetReExport, setTargetReExport] = useState<{
    readonly text: string;
    readonly packId: string;
    readonly packHash: string;
    readonly sourcePackId: string;
    readonly sourcePackHash: string;
    readonly targetProfileId: string;
    readonly targetGeneration: number;
  } | null>(null);
  const [secondTargetImport, setSecondTargetImport] = useState<{
    readonly sourceTargetProfileId: string;
    readonly sourceTargetPackId: string;
    readonly sourceTargetPackHash: string;
    readonly targetProfileId: string;
  } | null>(null);
  const scenario = snapshot.activeScenario;
  const downloadableReport = latestExactArtifact(snapshot, "report") !== null;
  const downloadablePack = latestExactArtifact(snapshot, "package") !== null;
  useEffect(() => { setDownloadMessage(null); }, [controller, scenario?.id, scenario?.contentHash]);
  const downloadExact = (kind: "report" | "package") => {
    try {
      const result = kind === "report" ? retainedReportDownload(snapshot) : retainedLabPackDownload(snapshot);
      if (!result) throw new Error("Matching saved artifact is unavailable.");
      downloadPortableText(result.filename, result.content, result.mimeType);
      setDownloadMessage("Browser download requested: " + result.filename);
    } catch (error) {
      setDownloadMessage("Download refused: " + (error instanceof Error ? error.message : "unavailable"));
    }
  };
  const activeMount = snapshot.mounts.find((mount) => mount.id === snapshot.activeMountId) ?? null;
  const executions = snapshot.artifacts.filter((artifact) => artifact.kind === "execution");
  const comparisonExecutions = scenario ? executions.filter((artifact) => artifact.scenarioId === scenario.id ||
    (typeof (artifact.payload as { sourcePromotionId?: unknown }).sourcePromotionId === "string" &&
      snapshot.artifacts.some((candidate) => candidate.kind === "promotion" &&
        candidate.id === (artifact.payload as { sourcePromotionId: string }).sourcePromotionId &&
        candidate.scenarioId === scenario.id && candidate.scenarioContentHash === scenario.contentHash))) : [];
  const latestBranch = [...snapshot.artifacts].reverse().find((artifact) => artifact.kind === "branch");
  const latestPromotion = [...snapshot.artifacts].reverse().find((artifact) => artifact.kind === "promotion");
  const latestOptimization = [...snapshot.artifacts].reverse().find((artifact) => artifact.kind === "optimization");
  const optimizationResult = latestOptimization
    ? (latestOptimization.payload as {
      result?: {
        candidates?: Array<{ candidateId: string; feasible: boolean | null; status: string }>;
        paretoCandidateIds?: string[];
      };
    }).result
    : undefined;
  const latestPartialUncertainty = [...snapshot.artifacts].reverse().find((artifact) =>
    artifact.kind === "uncertainty" &&
    (artifact.payload as { result?: { cancelled?: boolean } }).result?.cancelled === true,
  );
  const feasibleCandidate = latestOptimization
    ? (optimizationResult?.candidates ?? [])
      .find((candidate) => candidate.status === "completed" && candidate.feasible === true)
    : undefined;
  const portableInventory = snapshot.portableInventory;
  const clonedLabScriptEntry = portableInventory?.resolvedEntries.find((entry) =>
    entry.kind === "labscript" && entry.resolution === "clone");
  const clonedLabScriptDocument = clonedLabScriptEntry?.finalDocumentId
    ? portableInventory?.documents.find((document) =>
      document.kind === "labscript" && document.id === clonedLabScriptEntry.finalDocumentId)
    : undefined;
  const currentTargetPackage = [...snapshot.artifacts].reverse().find((artifact) =>
    artifact.kind === "package" && artifact.id === `package-target:${snapshot.profileId}`);
  const currentTargetPackagePayload = currentTargetPackage?.payload as {
    targetPackId?: string;
    targetPackHash?: string;
  } | undefined;

  useEffect(() => {
    setController(sourceController);
    setImportedTargetAvailable(false);
    setTargetReExport(null);
    setSecondTargetImport(null);
  }, [sourceController]);
  useEffect(() => { void controller.initialize().catch(() => undefined); }, [controller]);
  useEffect(() => {
    if (!launchpadIntent || !snapshot.initialized || snapshot.busy) return;
    consumeLaunchpadNavigation(launchpadIntent.sequence);
    if (launchpadIntent.profileId !== snapshot.profileId) return;
    if (launchpadIntent.actionId === "launchpad.new-scenario") {
      void controller.createScenario({
        title: "Untitled Launchpad Scenario",
        summary: "A mutable Scenario created through the normal profile-scoped Scenario Foundry command path.",
        preset: "raising-transfer",
      }).catch(() => undefined);
      return;
    }
    const template = BUILT_IN_SCENARIO_TEMPLATES.find((candidate) =>
      candidate.id === launchpadIntent.targetId && candidate.definitionHash === launchpadIntent.expectedHash);
    if (!template) return;
    const preset = template.id.slice("template:".length) as NewScenarioInput["preset"];
    if (!["circularization", "raising-transfer", "lowering-transfer", "escape-capture", "bounded-rendezvous-intercept"].includes(preset)) return;
    void controller.createScenario({
      title: `${template.title} study`,
      summary: `Independent mutable Scenario cloned from exact immutable template ${template.id} at ${template.definitionHash}.`,
      preset,
    }).catch(() => undefined);
  }, [consumeLaunchpadNavigation, controller, launchpadIntent, snapshot.busy, snapshot.initialized, snapshot.profileId]);
  useEffect(() => {
    setTitle(scenario?.title ?? "");
    setSummary(scenario?.summary ?? "");
    setHelper(scenario?.model.helperRegime ?? "manual");
    setEntityText("");
    if (scenario) setLabScriptSource(createMountedScenarioLabScriptSource(
      scenario,
      `${scenario.id.slice(0, 220)}:scripted`,
    ));
  }, [scenario?.id, scenario?.contentHash]);
  useEffect(() => {
    const latest = comparisonExecutions.at(-1)?.id ?? "";
    if (!comparisonExecutions.some((execution) => execution.id === controlId)) setControlId(latest);
    if (!comparisonExecutions.some((execution) => execution.id === variantId)) setVariantId(latest);
  }, [comparisonExecutions, controlId, variantId]);

  return (
    <section className="scenario-foundry" aria-labelledby="scenario-foundry-heading" aria-busy={snapshot.busy}>
      <header className="scenario-foundry__hero">
        <div>
          <span className="mission-os__eyebrow">Scenario Foundry 4.0</span>
          <h2 id="scenario-foundry-heading">Compose one authority. Carry it through the whole lab.</h2>
          <p>Profile-scoped documents, workspaces, and retained evidence remain bound to exact revisions, generations, and hashes.</p>
        </div>
        <div className="scenario-foundry__authority-summary" aria-label="Foundry authority">
          <span><strong>Profile</strong>{snapshot.profileId}</span>
          <span><strong>Storage</strong>{snapshot.durable ? "IndexedDB durable" : "Memory test adapter"}</span>
          <span><strong>Session</strong>{snapshot.sessionGeneration}</span>
        </div>
      </header>

      <nav className="scenario-foundry__phases" role="tablist" aria-label="Scenario Foundry workflow">
        {PHASES.map((candidate) => <button key={candidate} id={`scenario-foundry-tab-${candidate}`} type="button" role="tab"
          aria-selected={phase === candidate} aria-controls="scenario-foundry-panel" tabIndex={phase === candidate ? 0 : -1}
          onClick={() => setPhase(candidate)} onKeyDown={(event) => handlePhaseKey(event, candidate, setPhase)}>
          <span>{PHASE_LABELS[candidate]}</span><small>{phaseSummary(candidate)}</small>
        </button>)}
      </nav>

      {!snapshot.initialized ? <p className="scenario-foundry__announcement" role="status">{snapshot.status}</p> : null}

      {snapshot.initialized && !scenario ? <section className="mission-os__card scenario-foundry__action-card">
        <span className="mission-os__eyebrow">Blank profile</span>
        <h3>Create a distinct mutable Scenario</h3>
        <p>No fixture is mounted as user authority. Choose a qualified construction preset, then continue through normal authoring commands.</p>
        <div className="scenario-foundry__form-grid">
          <label>Title<input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} /></label>
          <label>Summary<textarea value={newSummary} onChange={(event) => setNewSummary(event.target.value)} /></label>
          <label>Qualified preset<select value={preset} onChange={(event) => setPreset(event.target.value as typeof preset)}>
            <option value="raising-transfer">Raising transfer</option><option value="lowering-transfer">Lowering transfer</option>
            <option value="escape-capture">Escape / capture</option><option value="bounded-rendezvous-intercept">Bounded rendezvous / intercept</option>
          </select></label>
        </div>
        <button type="button" disabled={snapshot.busy || !newTitle.trim()} onClick={() => void controller.createScenario({ title: newTitle, summary: newSummary, preset }).catch(() => undefined)}>New Scenario</button>
      </section> : null}

      {scenario ? <>
        <label className="scenario-foundry__scenario-picker"><span>Mounted authority</span>
          <select value={scenario.id} onChange={(event) => void controller.openScenario(event.target.value).catch(() => undefined)}>
            {snapshot.documents.filter((document) => document.availability === "active").map((document) =>
              <option key={document.id} value={document.id}>{document.title} · r{document.revision}/g{document.generation}</option>)}
          </select>
        </label>
        <div className="scenario-foundry__identity" aria-label="Mounted scenario identity">
          <span><strong>ID</strong>{scenario.id}</span><span><strong>Revision</strong>{scenario.revision} / generation {scenario.generation}</span>
          <span><strong>Scientific hash</strong><code>{scenario.scientificDefinitionHash}</code></span><span><strong>Content hash</strong><code>{scenario.contentHash}</code></span>
        </div>

        <section className="scenario-foundry__workspace-picker" aria-label="Exact workspace mount">
          <label><span>Mounted exact workspace</span>
            <select value={snapshot.activeMountId ?? ""} onChange={(event) => controller.activateMount(event.target.value)}>
              {snapshot.mounts.map((candidate) => <option key={candidate.id} value={candidate.id}>
                {candidate.workspaceKind} · {candidate.documentKind} · {candidate.documentId} · r{candidate.documentRevision}/g{candidate.authorityGeneration}
              </option>)}
            </select>
          </label>
          {activeMount ? <div className="scenario-foundry__identity" aria-label="Mounted workspace identity">
            <span><strong>Workspace kind</strong>{activeMount.workspaceKind}</span>
            <span><strong>Document</strong>{activeMount.documentKind} · {activeMount.documentId}</span>
            <span><strong>Revision / authority</strong>{activeMount.documentRevision} / {activeMount.authorityGeneration}</span>
            <span><strong>Content hash</strong><code>{activeMount.documentContentHash}</code></span>
            <span><strong>Mode</strong>{activeMount.mode}</span>
            <span><strong>Profile / session</strong>{activeMount.profileId} / {activeMount.sessionGeneration}</span>
            <span><strong>Repository</strong>{activeMount.repositoryId}</span>
            <span><strong>Storage</strong>{activeMount.storageId}</span>
            <span><strong>Workspace</strong>{activeMount.workspaceId}</span>
          </div> : null}
        </section>

        <div id="scenario-foundry-panel" role="tabpanel" aria-labelledby={`scenario-foundry-tab-${phase}`}>
          {phase === "compose" ? <section className="scenario-foundry__grid">
            <article className="mission-os__card scenario-foundry__action-card">
              <span className="mission-os__eyebrow">Document authority</span><h3>Stage one bounded command, then save by CAS</h3>
              <label>Title<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
              <label>Summary<textarea value={summary} onChange={(event) => setSummary(event.target.value)} /></label>
              <button type="button" onClick={() => controller.applyCommand({ schemaVersion: 1, type: "update-metadata", title, summary,
                tags: scenario.tags, assumptions: scenario.assumptions, limitations: scenario.limitations })}>Stage metadata</button>
              <label>Helper regime<select value={helper} onChange={(event) => setHelper(event.target.value as ScenarioHelperRegime)}>
                {(["circularization", "raising-transfer", "lowering-transfer", "escape-capture", "bounded-rendezvous-intercept", "manual"] as const).map((value) => <option key={value}>{value}</option>)}
              </select></label>
              <button type="button" onClick={() => controller.applyCommand({ schemaVersion: 1, type: "set-helper-regime", helperRegime: helper })}>Stage helper regime</button>
              <div className="scenario-foundry__button-row"><button type="button" onClick={() => controller.undo()}>Undo</button>
                <button type="button" onClick={() => controller.redo()}>Redo</button><button type="button" onClick={() => controller.cancel()}>Cancel</button>
                <button type="button" disabled={snapshot.busy} onClick={() => void controller.save().catch(() => undefined)}>Save exact revision</button></div>
            </article>
            <article className="mission-os__card scenario-foundry__action-card">
              <span className="mission-os__eyebrow">Full physical graph</span><h3>Strict physical-authority command</h3>
              <p>Load or enter bounded JSON. Create/update/delete is validated through existing Scenario commands; finite burns are maneuvers with <code>kind: &quot;finite-burn&quot;</code>.</p>
              <div className="scenario-foundry__inline-fields">
                <label>Authority family<select value={entityKind} onChange={(event) => setEntityKind(event.target.value as EntityKind)}>{ENTITY_KINDS.map((value) => <option key={value}>{value}</option>)}</select></label>
                <label>Operation<select value={entityOperation} onChange={(event) => setEntityOperation(event.target.value as EntityOperation)}>{ENTITY_OPERATIONS.map((value) => <option key={value}>{value}</option>)}</select></label>
              </div>
              <label>Exact JSON or ID<textarea className="scenario-foundry__json" value={entityText} onChange={(event) => setEntityText(event.target.value)} spellCheck={false} /></label>
              <div className="scenario-foundry__button-row"><button type="button" onClick={() => setEntityText(JSON.stringify(firstEntity(scenario, entityKind), null, 2))}>Load first exact object</button>
                <button type="button" onClick={() => controller.applyCommand(entityCommand(entityKind, entityOperation, entityText))}>Stage physical command</button></div>
            </article>
            <article className="mission-os__card scenario-foundry__action-card">
              <span className="mission-os__eyebrow">Lifecycle</span><h3>Clone, recover, reopen</h3>
              <label>Independent clone ID<input value={cloneId} placeholder="scenario:my-independent-clone" onChange={(event) => setCloneId(event.target.value)} /></label>
              <div className="scenario-foundry__button-row"><button type="button" disabled={!cloneId} onClick={() => void controller.cloneActive(cloneId, `${scenario.title} clone`).catch(() => undefined)}>Clone exact Scenario</button>
                <button type="button" onClick={() => void controller.moveActiveToRecovery().catch(() => undefined)}>Move to recovery</button></div>
              {snapshot.documents.filter((document) => document.availability === "recoverable").map((document) =>
                <button key={document.id} type="button" onClick={() => void controller.restore(document.id).catch(() => undefined)}>Recover {document.title}</button>)}
            </article>
            <article className="mission-os__card scenario-foundry__action-card">
              <span className="mission-os__eyebrow">Exact source graph</span><h3>Mounted physical authority</h3>
              <ul><li>{scenario.missionPlan.baseline.snapshot.bodies.length} bodies in offline reference {scenario.missionPlan.reference.frame.id}</li>
                <li>{scenario.missionPlan.engines.length} engines and {scenario.missionPlan.spacecraft.length} spacecraft</li>
                <li>{scenario.missionPlan.objectives.length} objectives and {scenario.missionPlan.constraints.length} constraints</li>
                <li>{scenario.missionPlan.maneuvers.length} ordered impulse/finite-burn maneuvers</li></ul>
            </article>
            <article className="mission-os__card scenario-foundry__action-card">
              <span className="mission-os__eyebrow">Mounted LabScript workspace</span><h3>Dry-run and commit an independent composition</h3>
              <p>The editor starts with individual units, scenario, reference, body, propulsion, objective, constraint, maneuver, and template statements derived from the mounted authority.</p>
              <label>Bounded LabScript<textarea className="scenario-foundry__json" value={labScriptSource} onChange={(event) => setLabScriptSource(event.target.value)} spellCheck={false} /></label>
              <button type="button" disabled={snapshot.busy} onClick={() => void controller.composeLabScript(labScriptSource).catch(() => undefined)}>Dry run and execute LabScript</button>
            </article>
            <ArtifactList artifacts={snapshot.artifacts.filter((artifact) => artifact.kind === "labscript")} />
          </section> : null}

          {phase === "validate" ? <section className="scenario-foundry__grid">
            <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Validation</span><h3>Exact Scenario authority passes</h3>
              <p>The mounted schema-valid document binds a mission plan, unit context, offline reference, bodies, propulsion, objectives, constraints, and maneuver schedule.</p></article>
            <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Availability boundary</span><h3>Unsupported claims stay unavailable</h3>
              <p>{scenario.limitations.join(" ")}</p><p>Only <strong>{scenario.model.helperRegime}</strong> helper behavior is selected.</p></article>
          </section> : null}

          {phase === "execute" ? <section className="scenario-foundry__grid">
            <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Retained execution</span><h3>Execute the exact saved authority</h3>
              <p>A run retains compiler authority, result, replay, events, measurements, ledger, and constraints. Unsaved drafts are refused.</p>
              <button type="button" disabled={snapshot.busy} onClick={() => void controller.execute().catch(() => undefined)}>Execute mounted authority</button>
              {executions.at(-1) ? <div className="scenario-foundry__button-row"><button type="button" onClick={() => void controller.retainReplay(executions.at(-1)!.id).catch(() => undefined)}>Retain replay</button>
                <button type="button" onClick={() => void controller.retainCheckpoint(executions.at(-1)!.id).catch(() => undefined)}>Retain checkpoint</button>
                <button type="button" onClick={() => void controller.branch(executions.at(-1)!.id).catch(() => undefined)}>Create branch</button></div> : null}
              <div className="scenario-foundry__button-row">
                <button type="button" disabled={snapshot.busy || executions.length === 0}
                  onClick={() => void controller.runUncertainty({ sampleCount: 1_024, workerCount: 1 }).catch(() => undefined)}>Run uncertainty</button>
                <button type="button" onClick={() => controller.cancelStudy()}>Cancel study</button>
                <button type="button" disabled={snapshot.busy || !latestPartialUncertainty}
                  onClick={() => void controller.runUncertainty({ resumeArtifactId: latestPartialUncertainty!.id }).catch(() => undefined)}>
                  Resume retained uncertainty
                </button>
                <button type="button" disabled={snapshot.busy || executions.length === 0} onClick={() => void controller.runOptimization().catch(() => undefined)}>Run optimization</button>
                {latestOptimization && feasibleCandidate ? <button type="button" onClick={() => void controller.promoteCandidate(latestOptimization.id, feasibleCandidate.candidateId).catch(() => undefined)}>Promote feasible candidate</button> : null}
                {latestBranch ? <button type="button" onClick={() => void controller.executeBranch(latestBranch.id).catch(() => undefined)}>Execute retained branch</button> : null}
                {latestPromotion ? <button type="button" onClick={() => void controller.executePromotion(latestPromotion.id).catch(() => undefined)}>Execute promoted branch</button> : null}
              </div>
              {optimizationResult ? <ul aria-label="Retained optimization candidates" className="scenario-foundry__artifact-list">
                {(optimizationResult.candidates ?? []).map((candidate) => <li key={candidate.candidateId}>
                  <strong>{candidate.candidateId}</strong>
                  <span>{candidate.status} · {candidate.feasible === true ? "feasible" : candidate.feasible === false ? "infeasible" : "feasibility unavailable"}</span>
                  <span>{(optimizationResult.paretoCandidateIds ?? []).includes(candidate.candidateId) ? "nondominated" : "dominated or unavailable"}</span>
                </li>)}
              </ul> : null}
            </article><ArtifactList artifacts={snapshot.artifacts.filter((artifact) => ["execution", "replay", "checkpoint", "branch", "uncertainty", "optimization", "promotion"].includes(artifact.kind))} />
          </section> : null}

          {phase === "compare" ? <section className="scenario-foundry__grid">
            <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Exact comparison</span><h3>Compare two retained executions</h3>
              <label>Control execution<select value={controlId} onChange={(event) => setControlId(event.target.value)}>{comparisonExecutions.map(executionOption)}</select></label>
              <label>Variant execution<select value={variantId} onChange={(event) => setVariantId(event.target.value)}>{comparisonExecutions.map(executionOption)}</select></label>
              <button type="button" disabled={!controlId || !variantId} onClick={() => void controller.compare(controlId, variantId).catch(() => undefined)}>Run exact comparison</button>
            </article><ArtifactList artifacts={snapshot.artifacts.filter((artifact) => artifact.kind === "comparison")} />
          </section> : null}

          {phase === "curate" ? <section className="scenario-foundry__grid">
            <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Multi-source report workspace</span><h3>Curate exact compatible retained evidence</h3>
              <p>Rows bind source IDs, semantic hashes, versions, reliability, locators, assumptions, and limitations. Stale or unavailable required sources are refused.</p>
              <button type="button" disabled={snapshot.busy || executions.length === 0} onClick={() => void controller.curateReport().catch(() => undefined)}>Build retained-source report</button>
              {downloadableReport ? <button type="button" disabled={snapshot.busy} onClick={() => downloadExact("report")}>Download exact report JSON</button> : null}
            </article><ArtifactList artifacts={snapshot.artifacts.filter((artifact) => artifact.kind === "report")} />
          </section> : null}
          {phase === "teach" ? <section className="scenario-foundry__grid">
            <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Book and learner workspaces</span><h3>Publish from real execution evidence</h3>
              <p>The immutable publication binds the exact execution and report. Learner progress is a separate durable revision and cannot self-satisfy from Scenario identity.</p>
              <div className="scenario-foundry__button-row"><button type="button" disabled={snapshot.busy} onClick={() => void controller.publishGuidedBook().catch(() => undefined)}>Publish evidence-bound book</button>
                <button type="button" disabled={snapshot.busy || !snapshot.artifacts.some((artifact) => artifact.kind === "book")} onClick={() => void controller.advanceLearner().catch(() => undefined)}>Advance available learner step</button></div>
            </article><ArtifactList artifacts={snapshot.artifacts.filter((artifact) => artifact.kind === "book")} />
          </section> : null}
          {phase === "reuse" ? <section className="scenario-foundry__grid">
            <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Retained laboratory package</span><h3>Export without regenerating evidence</h3>
              <p>The package consumes the exact Scenario, execution, completed studies, script run, report layout/report, publication, and learner progress already retained by this profile.</p>
              <div className="scenario-foundry__button-row"><button type="button" disabled={snapshot.busy} onClick={() => void controller.exportRetainedLaboratory().catch(() => undefined)}>Export exact retained laboratory</button>
                {downloadablePack ? <button type="button" disabled={snapshot.busy} onClick={() => downloadExact("package")}>Download exact Lab Pack (.pslab)</button> : null}
                <label>Conflict resolution<select value={importResolution} onChange={(event) => setImportResolution(event.target.value as typeof importResolution)}>
                  <option value="clone">Clone mutable conflicts</option><option value="replace">Replace ordinary mutable conflicts</option>
                  <option value="skip">Skip conflicts</option><option value="cancel">Cancel on conflict</option>
                </select></label>
                <button type="button" disabled={snapshot.busy || controller !== sourceController || !snapshot.artifacts.some((artifact) => artifact.kind === "package")}
                  onClick={() => void controller.importLatestLaboratory(importResolution).then((staged) => {
                    if (staged.readyToCommit && !staged.cancelled) setImportedTargetAvailable(true);
                  }).catch(() => undefined)}>Stage and commit mounted import</button>
                {controller === sourceController && (importedTargetAvailable || snapshot.artifacts.some((artifact) => artifact.kind === "package")) ? <button type="button" onClick={() => void sourceController.openImportedTarget().then((target) => {
                  setTargetReExport(null);
                  setController(target);
                }).catch(() => undefined)}>Open independent imported target</button> : null}
                {controller !== sourceController ? <>
                  <button type="button" onClick={() => {
                    const result = controller.reExportImportedLaboratory();
                    setTargetReExport(result);
                  }}>Re-export independent target</button>
                  {targetReExport ? <button type="button" disabled={snapshot.busy} onClick={() => void (async () => {
                    const targetProfileId = `${controller.getSnapshot().profileId}:second-target`;
                    const staged = await controller.importLaboratoryTextIntoNewProfile(targetReExport.text, targetProfileId, importResolution);
                    if (staged.cancelled || !staged.readyToCommit) return;
                    const sourceTargetProfileId = controller.getSnapshot().profileId;
                    const secondTarget = await controller.openIndependentProfile(targetProfileId);
                    setSecondTargetImport({
                      sourceTargetProfileId,
                      sourceTargetPackId: targetReExport.packId,
                      sourceTargetPackHash: targetReExport.packHash,
                      targetProfileId,
                    });
                    setTargetReExport(null);
                    setController(secondTarget);
                  })().catch(() => undefined)}>Import target export into second clean profile</button> : null}
                  <button type="button" onClick={() => { setTargetReExport(null); setController(sourceController); }}>Return to source profile</button>
                </> : null}</div>
              {targetReExport ? <p className="scenario-foundry__announcement" role="status">
                Re-exported {targetReExport.packId} · {targetReExport.packHash} from independent profile {targetReExport.targetProfileId}
                at target generation {targetReExport.targetGeneration}; source {targetReExport.sourcePackId} · {targetReExport.sourcePackHash} remains retained provenance.
              </p> : null}
              {secondTargetImport ? <p className="scenario-foundry__announcement" role="status">
                Imported {secondTargetImport.sourceTargetPackId} · {secondTargetImport.sourceTargetPackHash} from target profile {secondTargetImport.sourceTargetProfileId}
                into second clean profile {secondTargetImport.targetProfileId}; exact target-owned documents reopened without source aliasing.
              </p> : null}
              {portableInventory ? <div className="scenario-foundry__identity" aria-label="Target portable authority">
                <span><strong>Source profile</strong>{portableSourceProfile(portableInventory.profileId)}</span>
                <span><strong>Target profile</strong>{portableInventory.profileId}</span>
                <span><strong>Source pack</strong>{portableInventory.sourceManifest?.id ?? "none"} · <code>{portableInventory.sourceManifest?.packHash ?? "none"}</code></span>
                <span><strong>Current target export</strong>{targetReExport?.packId ?? currentTargetPackagePayload?.targetPackId ?? "not exported"} · <code>{targetReExport?.packHash ?? currentTargetPackagePayload?.targetPackHash ?? "not exported"}</code></span>
                <span><strong>Target generation</strong>{portableInventory.generation}</span>
                <span><strong>Resolved entries</strong>{portableInventory.resolvedEntries.map((entry) => `${entry.kind}:${entry.sourceDocumentId} → ${entry.resolution}${entry.finalDocumentId ? `:${entry.finalDocumentId}` : ""}`).join(" · ")}</span>
                <span><strong>Cloned LabScript</strong>{clonedLabScriptDocument ? `${clonedLabScriptDocument.id} · ${clonedLabScriptDocument.contentHash}` : "none"}</span>
                <span><strong>Library / Catalog</strong>{portableInventory.libraryIndex.entries.length} / {portableInventory.catalog.entries.length} current entries</span>
                <span><strong>Current target workspace</strong>{activeMount ? `${activeMount.workspaceKind} · ${activeMount.documentId} · ${activeMount.documentContentHash}` : "none"}</span>
              </div> : null}
            </article><ArtifactList artifacts={snapshot.artifacts.filter((artifact) => artifact.kind === "package")} />
          </section> : null}
        </div>
      </> : null}

      <p className="scenario-foundry__announcement" role="status" aria-live="polite">{snapshot.status}</p>
      {downloadMessage ? <p className="scenario-foundry__announcement" role="status" aria-live="polite">{downloadMessage}</p> : null}
    </section>
  );
};

const ArtifactList: React.FC<{ readonly artifacts: readonly ReturnType<ScenarioFoundryController["getSnapshot"]>["artifacts"][number][] }> = ({ artifacts }) =>
  <article className="mission-os__card scenario-foundry__action-card"><span className="mission-os__eyebrow">Retained repository evidence</span><h3>Exact artifacts</h3>
    {artifacts.length === 0 ? <p>No compatible retained artifact is available.</p> : <ul className="scenario-foundry__artifact-list">{artifacts.map((artifact) =>
      <li key={`${artifact.kind}:${artifact.id}`}><strong>{artifact.kind}</strong><span>{artifact.id}</span><code>{artifact.artifactHash}</code></li>)}</ul>}
  </article>;

const ENTITY_KINDS: readonly EntityKind[] = ["body", "engine", "spacecraft", "objective", "constraint", "maneuver"];
const ENTITY_OPERATIONS: readonly EntityOperation[] = ["create", "update", "delete"];

function entityCommand(kind: EntityKind, operation: EntityOperation, text: string): ScenarioAuthoringCommand {
  if (operation === "delete") {
    const id = text.trim();
    if (!id) throw new Error("A bounded authority ID is required for deletion.");
    if (kind === "body") return { schemaVersion: 1, type: "delete-body", bodyId: id };
    if (kind === "engine") return { schemaVersion: 1, type: "delete-engine", engineId: id };
    if (kind === "spacecraft") return { schemaVersion: 1, type: "delete-spacecraft", spacecraftId: id };
    if (kind === "objective") return { schemaVersion: 1, type: "delete-objective", objectiveId: id };
    if (kind === "constraint") return { schemaVersion: 1, type: "delete-constraint", constraintId: id };
    return { schemaVersion: 1, type: "delete-maneuver", maneuverId: id };
  }
  const value = parseObject(text);
  const type = `${operation}-${kind}`;
  if (kind === "body") return { schemaVersion: 1, type, body: value as unknown as SimulationBody } as ScenarioAuthoringCommand;
  if (kind === "engine") return { schemaVersion: 1, type, engine: value as unknown as EngineDefinition } as ScenarioAuthoringCommand;
  if (kind === "spacecraft") return { schemaVersion: 1, type, spacecraft: value as unknown as SpacecraftDefinition } as ScenarioAuthoringCommand;
  if (kind === "objective") return { schemaVersion: 1, type, objective: value as unknown as MissionObjective } as ScenarioAuthoringCommand;
  if (kind === "constraint") return { schemaVersion: 1, type, constraint: value as unknown as MissionConstraint } as ScenarioAuthoringCommand;
  return { schemaVersion: 1, type, maneuver: value as unknown as ManeuverNode } as ScenarioAuthoringCommand;
}

function firstEntity(scenario: ScenarioDocument, kind: EntityKind): unknown {
  if (kind === "body") return scenario.missionPlan.baseline.snapshot.bodies[0] ?? {};
  if (kind === "engine") return scenario.missionPlan.engines[0] ?? {};
  if (kind === "spacecraft") return scenario.missionPlan.spacecraft[0] ?? {};
  if (kind === "objective") return scenario.missionPlan.objectives[0] ?? {};
  if (kind === "constraint") return scenario.missionPlan.constraints[0] ?? {};
  return scenario.missionPlan.maneuvers[0] ?? {};
}

function parseObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Physical authority JSON must be an object.");
  return value as Record<string, unknown>;
}

function executionOption(artifact: ReturnType<ScenarioFoundryController["getSnapshot"]>["artifacts"][number]): React.ReactNode {
  return <option key={artifact.id} value={artifact.id}>{artifact.id}</option>;
}

function handlePhaseKey(event: React.KeyboardEvent<HTMLButtonElement>, current: FoundryPhase, setPhase: React.Dispatch<React.SetStateAction<FoundryPhase>>): void {
  if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const index = PHASES.indexOf(current);
  const next = event.key === "Home" ? 0 : event.key === "End" ? PHASES.length - 1 :
    event.key === "ArrowRight" ? (index + 1) % PHASES.length : (index - 1 + PHASES.length) % PHASES.length;
  setPhase(PHASES[next]);
  queueMicrotask(() => document.getElementById(`scenario-foundry-tab-${PHASES[next]}`)?.focus());
}

function phaseSummary(phase: FoundryPhase): string {
  if (phase === "compose") return "document + physical graph";
  if (phase === "validate") return "qualified authority";
  if (phase === "execute") return "run + replay + branch";
  if (phase === "compare") return "exact retained results";
  if (phase === "curate") return "multi-source report";
  if (phase === "teach") return "real learner evidence";
  return "portable retained lab";
}

function portableSourceProfile(targetProfileId: string): string {
  return targetProfileId.endsWith(":import-target")
    ? targetProfileId.slice(0, -":import-target".length)
    : "external source profile";
}
