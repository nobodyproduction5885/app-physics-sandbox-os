import React, { useEffect, useMemo, useState } from "react";
import {
  createSupportBundle,
  EMPTY_RESOURCE_MEASUREMENTS,
  productDiagnosticErrorHistory,
  renderSupportBundleCsv,
  renderSupportBundleHtml,
  renderSupportBundleMarkdown,
  resourceDiagnostics,
  serializeSupportBundle,
  supportBundleFilename,
  type SupportBundleDocument,
} from "../diagnostics";
import {
  BROWSER_PRODUCT_REPOSITORY_IDS,
  classifyRecoveryCase,
  collectBrowserProductInventory,
  commitBrowserProductRestore,
  createBrowserProductBackup,
  createBrowserResetExecutor,
  createResetPlan,
  executeResetPlan,
  prepareBrowserProductRestore,
  assessRecoveryCapability,
  recoveryCapabilityReason,
  validateProductBackup,
  type BrowserProductBackupResult,
  type PreparedBrowserProductRestore,
  type ProductBackupDocument,
  type RecoveryCaseCode,
  type ResetCategory,
  type ResetPlan,
} from "../recovery";
import { getPwaBrowserRuntimeState, MISSION_CONTROL_ASSET_VERSION, subscribePwaBrowserRuntime } from "../pwa";
import { useMissionControlOsStore } from "../state/missionControlOsStore";
import { APPLICATION_COMPATIBILITY_VERSION, assessApplicationCompatibility, createProductVersionAuthority } from "../versioning";
import { downloadPortableText } from "./experimentBridge";

type SupportFormat = "json" | "md" | "html" | "csv";

const RECOVERY_CODES: readonly RecoveryCaseCode[] = [
  "quota-exceeded", "storage-blocked", "corrupt-record", "incompatible-schema", "stale-generation",
  "interrupted-write", "interrupted-update", "missing-dependency", "partial-migration",
];

const RESET_LABELS: Readonly<Record<ResetCategory, string>> = {
  "presentation-session": "Reset presentation/session UI",
  "derived-index": "Rebuild derived indexes",
  "application-cache": "Remove application caches",
  "recovery-state": "Remove reviewed recovery history",
  "user-data": "Delete listed profile user data",
};

export const ProductDiagnosticsSection: React.FC = () => {
  const activeProfileId = useMissionControlOsStore((state) => state.activeProfileId);
  const update = useMissionControlOsStore((state) => state.pwaUpdateState);
  const observation = useMissionControlOsStore((state) => state.offlineObservation);
  const offlineStatus = useMissionControlOsStore((state) => state.offlineStatus);
  const scriptRequests = useMissionControlOsStore((state) => state.scriptNumericalExecutionActiveRequests);
  const workspaceRevision = useMissionControlOsStore((state) => state.workspaceLayout.revision);
  const guidedEvidenceRepository = useMissionControlOsStore((state) => state.guidedEvidenceRepository);
  const [runtime, setRuntime] = useState(getPwaBrowserRuntimeState);
  const [status, setStatus] = useState("No backup, restore, reset, or support export has run in this view.");
  const [backup, setBackup] = useState<BrowserProductBackupResult | null>(null);
  const [restoreText, setRestoreText] = useState("");
  const [inspectedBackup, setInspectedBackup] = useState<ProductBackupDocument | null>(null);
  const [replaceReviewed, setReplaceReviewed] = useState(false);
  const [preparedRestore, setPreparedRestore] = useState<PreparedBrowserProductRestore | null>(null);
  const [preparedCapabilityHash, setPreparedCapabilityHash] = useState<string | null>(null);
  const [resetCategory, setResetCategory] = useState<ResetCategory>("presentation-session");
  const [resetPlan, setResetPlan] = useState<ResetPlan | null>(null);
  const [resetConfirmation, setResetConfirmation] = useState("");
  const [supportBundle, setSupportBundle] = useState<SupportBundleDocument | null>(null);
  const [supportFormat, setSupportFormat] = useState<SupportFormat>("json");

  useEffect(() => subscribePwaBrowserRuntime(setRuntime), []);

  const backupCapability = useMemo(() => assessRecoveryCapability({
    expectedProfileId: activeProfileId,
    currentProfileId: activeProfileId,
    expectedSessionGeneration: workspaceRevision,
    currentSessionGeneration: workspaceRevision,
    localProfileStorageAvailable: observation.localProfileStorageAvailable,
    scenarioFoundryStorageAvailable: observation.indexedDbStorageAvailable,
    missionArtifactRepositoryAvailable: guidedEvidenceRepository.profileId === activeProfileId,
    applicationCompatible: true,
  }), [activeProfileId, guidedEvidenceRepository.profileId, observation.indexedDbStorageAvailable, observation.localProfileStorageAvailable, workspaceRevision]);

  const recoveryCapability = useMemo(() => assessRecoveryCapability({
    expectedProfileId: backupCapability.expectedProfileId,
    currentProfileId: backupCapability.currentProfileId,
    expectedSessionGeneration: backupCapability.expectedSessionGeneration,
    currentSessionGeneration: backupCapability.currentSessionGeneration,
    localProfileStorageAvailable: backupCapability.localProfileStorageAvailable,
    scenarioFoundryStorageAvailable: backupCapability.scenarioFoundryStorageAvailable,
    missionArtifactRepositoryAvailable: backupCapability.missionArtifactRepositoryAvailable,
    applicationCompatible: inspectedBackup === null || assessApplicationCompatibility(
      APPLICATION_COMPATIBILITY_VERSION,
      inspectedBackup.applicationCompatibilityVersion,
    ).compatible,
  }), [backupCapability, inspectedBackup]);

  useEffect(() => {
    if (!preparedRestore || !preparedCapabilityHash || preparedCapabilityHash === recoveryCapability.capabilityHash) return;
    setPreparedRestore(null);
    setPreparedCapabilityHash(null);
    setStatus(recoveryCapabilityReason(recoveryCapability) ?? "Restore capability changed after staging; inspect and stage again.");
  }, [preparedCapabilityHash, preparedRestore, recoveryCapability]);

  const renderedSupport = useMemo(() => {
    if (!supportBundle) return null;
    if (supportFormat === "json") return serializeSupportBundle(supportBundle);
    if (supportFormat === "md") return renderSupportBundleMarkdown(supportBundle);
    if (supportFormat === "html") return renderSupportBundleHtml(supportBundle);
    return renderSupportBundleCsv(supportBundle);
  }, [supportBundle, supportFormat]);

  const createBackup = async () => {
    try {
      const currentCapability = assessCurrentRecoveryCapability(activeProfileId, workspaceRevision, true);
      if (!currentCapability.canCommit || currentCapability.capabilityHash !== backupCapability.capabilityHash) {
        throw new Error(recoveryCapabilityReason(currentCapability) ?? "Backup capability changed; refresh diagnostics before continuing.");
      }
      const createdAt = new Date().toISOString();
      const result = await createBrowserProductBackup({
        id: `backup:${activeProfileId}:${createdAt.replaceAll(/[-:.TZ]/gu, "")}`,
        profileId: activeProfileId,
        createdAt,
      });
      setBackup(result);
      setStatus(`Created a local complete-profile backup manifest with ${result.backup.repositories.length} registered repositories. Nothing was uploaded.`);
    } catch (error) {
      recordDiagnostic("backup-create-failed");
      setStatus(message(error));
    }
  };

  const inspectRestore = () => {
    setPreparedRestore(null);
    setPreparedCapabilityHash(null);
    setReplaceReviewed(false);
    try {
      const inspectionCapability = assessCurrentRecoveryCapability(activeProfileId, workspaceRevision, true);
      if (!inspectionCapability.canInspect) throw new Error(recoveryCapabilityReason(inspectionCapability) ?? "Backup inspection authority changed; refresh diagnostics.");
      const parsed = validateProductBackup(JSON.parse(restoreText) as unknown);
      if (!parsed.ok) throw new Error(parsed.error);
      if (parsed.value.profileId !== activeProfileId) throw new Error("Backup profile does not match the exact active profile.");
      setInspectedBackup(parsed.value);
      setStatus(`Validated backup ${parsed.value.backupHash}; review every repository conflict before staging.`);
    } catch (error) {
      setInspectedBackup(null);
      recordDiagnostic("backup-inspection-failed");
      setStatus(message(error));
    }
  };

  const stageRestore = async () => {
    const currentCapability = assessCurrentRecoveryCapability(
      activeProfileId,
      workspaceRevision,
      inspectedBackup === null || assessApplicationCompatibility(APPLICATION_COMPATIBILITY_VERSION, inspectedBackup.applicationCompatibilityVersion).compatible,
    );
    if (!inspectedBackup || !replaceReviewed || !currentCapability.canStage || currentCapability.capabilityHash !== recoveryCapability.capabilityHash) {
      setStatus(recoveryCapabilityReason(currentCapability) ?? "Restore staging prerequisites changed or are unavailable.");
      return;
    }
    try {
      const resolutions = Object.fromEntries(inspectedBackup.repositories.map((entry) => [entry.repositoryId, "replace" as const]));
      const prepared = await prepareBrowserProductRestore({ sourceText: restoreText, targetProfileId: activeProfileId, resolutions });
      setPreparedRestore(prepared);
      setPreparedCapabilityHash(currentCapability.capabilityHash);
      setStatus(`Staged ${prepared.staged.operations.length} exact repository operations. Active authority is still unchanged.`);
    } catch (error) {
      setPreparedRestore(null);
      recordDiagnostic("backup-stage-failed");
      setStatus(message(error));
    }
  };

  const commitRestore = async () => {
    if (!preparedRestore) return;
    const currentCapability = assessCurrentRecoveryCapability(
      activeProfileId,
      workspaceRevision,
      inspectedBackup === null || assessApplicationCompatibility(APPLICATION_COMPATIBILITY_VERSION, inspectedBackup.applicationCompatibilityVersion).compatible,
    );
    if (!currentCapability.canCommit || preparedCapabilityHash !== currentCapability.capabilityHash) {
      setPreparedRestore(null);
      setPreparedCapabilityHash(null);
      setStatus(recoveryCapabilityReason(currentCapability) ?? "Restore capability changed after staging; inspect and stage again.");
      return;
    }
    try {
      const result = await commitBrowserProductRestore(preparedRestore);
      if (result.ok) {
        setStatus(`Atomic product restore committed ${result.committedRepositoryIds.length} registered repositories at plan ${result.planHash}.`);
        setPreparedRestore(null);
        setPreparedCapabilityHash(null);
      } else {
        recordDiagnostic("backup-commit-failed");
        setStatus(`${result.error} Rolled back: ${result.rolledBackRepositoryIds.join(", ") || "none"}.`);
      }
    } catch (error) {
      recordDiagnostic("backup-commit-failed");
      setStatus(message(error));
    }
  };

  const prepareReset = async () => {
    try {
      const inventory = await collectBrowserProductInventory(activeProfileId);
      const plan = createResetPlan(activeProfileId, resetCategory, inventory);
      setResetPlan(plan);
      setResetConfirmation("");
      setStatus(`Prepared ${RESET_LABELS[resetCategory]} against exact inventory ${plan.planHash}. No reset has run.`);
    } catch (error) {
      setResetPlan(null);
      recordDiagnostic("reset-plan-failed");
      setStatus(message(error));
    }
  };

  const runReset = async () => {
    if (!resetPlan) return;
    try {
      await executeResetPlan(resetPlan, resetConfirmation || null, createBrowserResetExecutor(activeProfileId));
      setStatus(`${RESET_LABELS[resetPlan.category]} completed. ${resetPlan.consequence}`);
      setResetPlan(null);
      setResetConfirmation("");
    } catch (error) {
      recordDiagnostic("reset-execution-failed");
      setStatus(message(error));
    }
  };

  const previewSupport = async () => {
    try {
      const inventory = await collectBrowserProductInventory(activeProfileId);
      const resource = resourceDiagnostics.snapshot();
      const activeGraph = runtime.controllerAssetVersion;
      const waitingGraph = runtime.waitingAssetVersion;
      const bundle = createSupportBundle({
        generatedAt: new Date().toISOString(),
        versionAuthority: createProductVersionAuthority(MISSION_CONTROL_ASSET_VERSION),
        activeGraph,
        waitingGraph,
        userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
        storage: {
          mode: observation.indexedDbStorageAvailable && observation.localProfileStorageAvailable ? "durable" : observation.volatileSessionAvailable ? "volatile" : "unavailable",
          repositoryCount: inventory.length,
          recordCount: inventory.reduce((sum, entry) => sum + entry.recordCount, 0),
          byteCount: inventory.reduce((sum, entry) => sum + entry.byteLength, 0),
          recoveryRecordCount: useMissionControlOsStore.getState().recoverablePackDocuments.length + useMissionControlOsStore.getState().workspaceLayout.closedTabs.length,
        },
        resources: {
          ...EMPTY_RESOURCE_MEASUREMENTS,
          workers: { value: resource.liveWorkers, status: "measured", source: "resourceDiagnostics.liveWorkers" },
          tasks: { value: resource.activeStudyTasks, status: "measured", source: "resourceDiagnostics.activeStudyTasks" },
          queues: { value: resource.queuedStudyTasks, status: "measured", source: "resourceDiagnostics.queuedStudyTasks" },
          requests: { value: resource.activeReplayRequests + scriptRequests, status: "measured", source: "resourceDiagnostics.activeReplayRequests+missionControl.scriptRequests" },
          objectUrls: { value: resource.activeObjectUrls, status: "measured", source: "resourceDiagnostics.activeObjectUrls" },
          buffers: { value: resource.activeExportBuffers, status: "measured", source: "resourceDiagnostics.activeExportBuffers" },
        },
        compatibilityCategories: [
          `offline.${offlineStatus.state}`,
          update.candidate === null ? "update.none" : update.candidate.compatible ? "update.compatible" : "update.incompatible",
          update.blockedDirtyWorkspaceIds.length ? "update.dirty-blocked" : "update.clean",
        ],
        errors: productDiagnosticErrorHistory.snapshot(),
      });
      setSupportBundle(bundle);
      setStatus(`Prepared local support metadata ${bundle.bundleHash}. Review every allowlisted field before downloading.`);
    } catch (error) {
      recordDiagnostic("support-preview-failed");
      setStatus(message(error));
    }
  };

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-diagnostics-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Recover &amp; retain</span>
        <h2 id="mission-os-diagnostics-heading">Complete profile backup</h2>
        <p>One local manifest covers the four registered profile authorities. It includes document payloads for recovery, but it is never uploaded or inserted into diagnostics.</p>
        <p><strong>Backup capability:</strong> {backupCapability.canCommit ? "All durable repository prerequisites are available." : recoveryCapabilityReason(backupCapability)}</p>
        <button type="button" disabled={!backupCapability.canCommit} title={recoveryCapabilityReason(backupCapability) ?? undefined} onClick={() => void createBackup()}>Create complete local backup</button>
        {backup ? <>
          <dl className="mission-os__metrics">
            <dt>Backup hash</dt><dd>{backup.backup.backupHash}</dd>
            <dt>Profile</dt><dd>{backup.backup.profileId}</dd>
            <dt>Repositories</dt><dd>{backup.backup.repositories.length}</dd>
            <dt>Bytes</dt><dd>{new TextEncoder().encode(backup.text).byteLength}</dd>
          </dl>
          <ul className="mission-os__compact-list">{backup.inventory.map((entry) => <li key={entry.repositoryId}><strong>{entry.label}</strong> — {entry.recordCount} records, {entry.byteLength} bytes</li>)}</ul>
          <button type="button" onClick={() => downloadPortableText(backup.filename, backup.text)}>Download complete backup</button>
        </> : null}
      </article>

      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Stage before mutation</span>
        <h2>Restore a complete backup</h2>
        <p><strong>Restore capability:</strong> {recoveryCapability.mode}. {recoveryCapability.canCommit ? "Inspection, staging, and durable commit prerequisites are available." : recoveryCapabilityReason(recoveryCapability)}</p>
        <label className="mission-os__field"><span>Backup JSON</span><textarea value={restoreText} onChange={(event) => { setRestoreText(event.target.value); setInspectedBackup(null); setPreparedRestore(null); }} /></label>
        <button type="button" disabled={!recoveryCapability.canInspect} onClick={inspectRestore}>Inspect and validate backup</button>
        {inspectedBackup ? <>
          <ul className="mission-os__compact-list">{inspectedBackup.repositories.map((entry) => <li key={entry.repositoryId}><strong>{entry.repositoryId}</strong> — schema {entry.schemaVersion}, generation {entry.generation}, {entry.recordCount} records, {entry.contentHash}</li>)}</ul>
          <label className="mission-os__field"><span><input type="checkbox" checked={replaceReviewed} onChange={(event) => setReplaceReviewed(event.target.checked)} /> Replace each listed current repository only after staging rechecks exact generation</span></label>
          <button type="button" disabled={!replaceReviewed || !recoveryCapability.canStage} onClick={() => void stageRestore()}>Stage exact product restore</button>
        </> : null}
        {preparedRestore ? <>
          <dl className="mission-os__metrics"><dt>Plan hash</dt><dd>{preparedRestore.staged.planHash}</dd><dt>Operations</dt><dd>{preparedRestore.staged.operations.length}</dd></dl>
          <button type="button" disabled={!recoveryCapability.canCommit || preparedCapabilityHash !== recoveryCapability.capabilityHash} onClick={() => void commitRestore()}>Commit staged product restore</button>
        </> : null}
      </article>

      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Five distinct boundaries</span>
        <h2>Reset and recovery controls</h2>
        <label className="mission-os__field"><span>Reset category</span><select value={resetCategory} onChange={(event) => { setResetCategory(event.target.value as ResetCategory); setResetPlan(null); }}>{(Object.keys(RESET_LABELS) as ResetCategory[]).map((category) => <option key={category} value={category}>{RESET_LABELS[category]}</option>)}</select></label>
        <button type="button" onClick={() => void prepareReset()}>Prepare exact reset inventory</button>
        {resetPlan ? <>
          <p className={resetPlan.destructiveUserDataDeletion ? "mission-os__status mission-os__warning" : "mission-os__status"}>{resetPlan.consequence}</p>
          <ul className="mission-os__compact-list">{resetPlan.inventory.map((entry) => <li key={entry.repositoryId}>{entry.repositoryId}: {entry.recordCount} records / {entry.byteLength} bytes</li>)}</ul>
          {resetPlan.backupRecommended ? <p><strong>Backup recommended:</strong> create and download a complete backup before deletion.</p> : null}
          {resetPlan.confirmationPhrase ? <label className="mission-os__field"><span>Type exactly: {resetPlan.confirmationPhrase}</span><input value={resetConfirmation} onChange={(event) => setResetConfirmation(event.target.value)} /></label> : null}
          <button type="button" disabled={Boolean(resetPlan.confirmationPhrase && resetConfirmation !== resetPlan.confirmationPhrase)} onClick={() => void runReset()}>Execute {RESET_LABELS[resetPlan.category]}</button>
        </> : null}
        <details><summary>Recovery case guidance</summary><ul className="mission-os__compact-list">{RECOVERY_CODES.map((code) => { const recovery = classifyRecoveryCase(code); return <li key={code}><strong>{recovery.title}</strong> — {recovery.summary}</li>; })}</ul></details>
      </article>

      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Allowlisted local metadata only</span>
        <h2>Support bundle preview</h2>
        <p>Default support metadata excludes raw documents, package contents, notes, learner answers, secrets, local paths, screenshots, history, and arbitrary logs. No upload action exists.</p>
        <button type="button" onClick={() => void previewSupport()}>Preview privacy-safe support bundle</button>
        {supportBundle && renderedSupport ? <>
          <label className="mission-os__field"><span>Preview format</span><select value={supportFormat} onChange={(event) => setSupportFormat(event.target.value as SupportFormat)}><option value="json">JSON</option><option value="md">Markdown</option><option value="html">HTML</option><option value="csv">CSV</option></select></label>
          <dl className="mission-os__metrics"><dt>Schema</dt><dd>{supportBundle.schemaVersion}</dd><dt>Bundle hash</dt><dd>{supportBundle.bundleHash}</dd><dt>Upload policy</dt><dd>{supportBundle.uploadPolicy}</dd><dt>Fields</dt><dd>{supportBundle.fieldInventory.length}</dd></dl>
          <details><summary>Every included field</summary><ul className="mission-os__compact-list">{supportBundle.fieldInventory.map((field) => <li key={field}><code>{field}</code></li>)}</ul></details>
          <pre className="mission-os__code" aria-label="Support bundle local preview">{renderedSupport}</pre>
          <button type="button" onClick={() => downloadPortableText(supportBundleFilename(supportBundle, supportFormat), renderedSupport, mimeType(supportFormat))}>Download reviewed support bundle</button>
        </> : null}
      </article>

      <p className="mission-os__status" role="status" aria-live="polite">{status}</p>
      <span className="sr-only">Registered repositories: {Object.values(BROWSER_PRODUCT_REPOSITORY_IDS).join(", ")}</span>
    </section>
  );
};

function assessCurrentRecoveryCapability(expectedProfileId: string, expectedSessionGeneration: number, applicationCompatible: boolean) {
  const current = useMissionControlOsStore.getState();
  return assessRecoveryCapability({
    expectedProfileId,
    currentProfileId: current.activeProfileId,
    expectedSessionGeneration,
    currentSessionGeneration: current.workspaceLayout.revision,
    localProfileStorageAvailable: current.offlineObservation.localProfileStorageAvailable,
    scenarioFoundryStorageAvailable: current.offlineObservation.indexedDbStorageAvailable,
    missionArtifactRepositoryAvailable: current.guidedEvidenceRepository.profileId === current.activeProfileId,
    applicationCompatible,
  });
}

function recordDiagnostic(code: string): void {
  productDiagnosticErrorHistory.record({ category: "productization", code, occurredAt: new Date().toISOString() });
}

function mimeType(format: SupportFormat): string {
  if (format === "json") return "application/json";
  if (format === "md") return "text/markdown";
  if (format === "html") return "text/html";
  return "text/csv";
}

function message(error: unknown): string { return error instanceof Error ? error.message : "Product diagnostics action failed."; }
