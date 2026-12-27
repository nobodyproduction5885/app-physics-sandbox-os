import React from "react";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";

const ChallengeGalaxyPage = React.lazy(async () => ({ default: (await import("./ChallengeGalaxyPage")).ChallengeGalaxyPage }));
const ComparisonWorkspacePage = React.lazy(async () => ({ default: (await import("./ComparisonWorkspacePage")).ComparisonWorkspacePage }));
const ExperimentStudioPage = React.lazy(async () => ({ default: (await import("./ExperimentStudioPage")).ExperimentStudioPage }));
const SweepLaboratoryPage = React.lazy(async () => ({ default: (await import("./SweepLaboratoryPage")).SweepLaboratoryPage }));
const UniverseStudioPage = React.lazy(async () => ({ default: (await import("./UniverseStudioPage")).UniverseStudioPage }));
const MissionControlOsPage = React.lazy(async () => ({ default: (await import("./MissionControlOsPage")).MissionControlOsPage }));
const LaunchpadPage = React.lazy(async () => ({ default: (await import("./LaunchpadPage")).LaunchpadPage }));

interface LaboratoryWorkspaceRouterProps {
  allowAcceptanceMassInjection?: boolean;
  allowAcceptanceStudyWorkerFailure?: boolean;
}

export const LaboratoryWorkspaceRouter: React.FC<LaboratoryWorkspaceRouterProps> = ({
  allowAcceptanceMassInjection = false,
  allowAcceptanceStudyWorkerFailure = false
}) => {
  const activeWorkspace = useLaboratoryUiStore((state) => state.activeWorkspace);
  let workspace: React.ReactNode;
  switch (activeWorkspace) {
    case "launchpad":
      workspace = <LaunchpadPage />;
      break;
    case "studio":
      workspace = <UniverseStudioPage />;
      break;
    case "experiments":
      workspace = <ExperimentStudioPage />;
      break;
    case "comparison":
      workspace = (
        <ComparisonWorkspacePage
          allowAcceptanceMassInjection={allowAcceptanceMassInjection}
        />
      );
      break;
    case "sweeps":
      workspace = <SweepLaboratoryPage allowAcceptanceStudyWorkerFailure={allowAcceptanceStudyWorkerFailure} />;
      break;
    case "mission-control":
      workspace = <MissionControlOsPage />;
      break;
    case "challenges":
      workspace = <ChallengeGalaxyPage />;
      break;
    case "laboratory":
      return null;
  }
  return (
    <React.Suspense fallback={<p className="workspace-loading" role="status">Loading workspace…</p>}>
      {workspace}
    </React.Suspense>
  );
};
