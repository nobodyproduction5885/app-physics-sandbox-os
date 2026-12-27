import React from "react";
import {
  useUniverseStore,
  type InteractionTool
} from "../state/universeStore";
import {
  canUndoChallengeEdits,
  isLaboratoryInteractionAllowed
} from "../challenges/runtime/challengeSession";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";

const tools: Array<{ id: InteractionTool; label: string; shortcut: string; help: string }> = [
  { id: "select", label: "Select", shortcut: "V", help: "Select and reposition bodies while paused." },
  { id: "create", label: "Create", shortcut: "C", help: "Drag from a new position to set initial velocity." },
  { id: "velocity", label: "Velocity", shortcut: "L", help: "Drag from a body to replace its velocity vector." },
  { id: "measure", label: "Measure", shortcut: "M", help: "Drag between two world points to measure distance." },
  { id: "pan", label: "Pan", shortcut: "H", help: "Drag the universe without changing bodies." }
];

export const UniverseToolbar: React.FC = () => {
  const simulationType = useUniverseStore((state) => state.simulationType);
  const activeTool = useUniverseStore((state) => state.activeTool);
  const setActiveTool = useUniverseStore((state) => state.setActiveTool);
  const playing = useUniverseStore((state) => state.playing);
  const editPast = useUniverseStore((state) => state.editPast);
  const editFuture = useUniverseStore((state) => state.editFuture);
  const undoEdit = useUniverseStore((state) => state.undoEdit);
  const redoEdit = useUniverseStore((state) => state.redoEdit);
  const activeChallenge = useLaboratoryUiStore((state) => state.activeChallenge);
  const supported = simulationType === "nbody";
  const canUndo = canUndoChallengeEdits(activeChallenge);

  return (
    <div className="universe-toolbar" aria-label="Universe tools">
      <div className="tool-group" role="toolbar" aria-label="Interaction mode">
        {tools.map((tool) => {
          const allowed = isLaboratoryInteractionAllowed(activeChallenge, tool.id);
          const disabledReason = activeChallenge && !allowed
            ? `${activeChallenge.title} does not allow this tool for the active mission.`
            : null;
          return (
            <button
              key={tool.id}
              type="button"
              className={activeTool === tool.id ? "tool-button active" : "tool-button"}
              aria-pressed={activeTool === tool.id}
              aria-describedby={disabledReason ? "challenge-tool-rules" : undefined}
              disabled={!supported || !allowed}
              title={disabledReason ?? `${tool.help} Shortcut: ${tool.shortcut}`}
              onClick={() => setActiveTool(tool.id)}
            >
              <span>{tool.label}</span>
              <kbd>{tool.shortcut}</kbd>
            </button>
          );
        })}
      </div>
      <div className="tool-group" role="toolbar" aria-label="Edit history">
        <button
          type="button"
          className="tool-button"
          disabled={!supported || !canUndo || playing || editPast.length === 0}
          title="Undo the most recent paused body edit. Shortcut: Ctrl+Z"
          onClick={undoEdit}
        >
          Undo
        </button>
        <button
          type="button"
          className="tool-button"
          disabled={!supported || !canUndo || playing || editFuture.length === 0}
          title="Redo the most recently undone body edit. Shortcut: Ctrl+Shift+Z"
          onClick={redoEdit}
        >
          Redo
        </button>
      </div>
      {activeChallenge && (
        <span id="challenge-tool-rules" className="tool-status" role="status">
          {activeChallenge.title} rules active: unavailable tools are disabled; measurement and camera navigation remain available.
        </span>
      )}
      {!supported ? (
        <span className="tool-status" role="status">
          Orbital tools are unavailable for experimental legacy state
        </span>
      ) : (
        playing && (
          <span className="tool-status" role="status">
            Pause to edit bodies
          </span>
        )
      )}
    </div>
  );
};
