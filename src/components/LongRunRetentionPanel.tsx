import React, { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_SIMULATION_DEFINITION, type SimulationSnapshot } from "../simulation/core";
import { useUniverseStore } from "../state/universeStore";

/**
 * The UI-facing live event ledger is intentionally capped in universeStore.
 * That store does not export its private cap, so this view mirrors the runtime
 * value rather than claiming the larger pure-core configuration as its limit.
 */
const LIVE_EVENT_LEDGER_CAP = 120;

/** Matches the bounded energy series rendered in AnalysisTray. */
const ENERGY_SAMPLE_CAP = 160;

interface TrailRetention {
  retainedPoints: number;
  capacityPoints: number;
  retainedPaths: number;
  capacityPerPath: number;
}

/**
 * A deliberately small, count-only observer for the same energy sampling cadence
 * used by the chart. It retains no additional energy series, so it cannot make a
 * long run unbounded merely by reporting the chart's fill level.
 */
function useEnergySampleCount(simulationTime: number, totalEnergy: number): number {
  const [count, setCount] = useState(0);
  const lastSampleTime = useRef<number | null>(null);

  useEffect(() => {
    if (!Number.isFinite(totalEnergy)) return;
    if (
      lastSampleTime.current !== null &&
      Math.abs(lastSampleTime.current - simulationTime) < 1e-10
    ) {
      return;
    }
    lastSampleTime.current = simulationTime;
    setCount((current) => Math.min(ENERGY_SAMPLE_CAP, current + 1));
  }, [simulationTime, totalEnergy]);

  return count;
}

function summarizeTrails(
  snapshot: SimulationSnapshot | null,
  bodyCount: number
): TrailRetention {
  const capacityPerPath = DEFAULT_SIMULATION_DEFINITION.trails.capacity;
  if (!snapshot) {
    return {
      retainedPoints: 0,
      capacityPoints: bodyCount * capacityPerPath,
      retainedPaths: 0,
      capacityPerPath
    };
  }

  const trails = Object.values(snapshot.trails);
  return {
    retainedPoints: trails.reduce((total, trail) => total + trail.size, 0),
    capacityPoints: trails.reduce((total, trail) => total + trail.capacity, 0),
    retainedPaths: trails.length,
    capacityPerPath:
      trails[0]?.capacity ?? capacityPerPath
  };
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

export const LongRunRetentionPanel: React.FC = () => {
  const bodies = useUniverseStore((state) => state.bodies);
  const simulationSnapshot = useUniverseStore((state) => state.simulationSnapshot);
  const simulationEvents = useUniverseStore((state) => state.simulationEvents);
  const measurement = useUniverseStore((state) => state.measurement);
  const simulationTime = useUniverseStore((state) => state.simulationTime);
  const diagnostics = useUniverseStore((state) => state.diagnostics);

  const trails = useMemo(
    () => summarizeTrails(simulationSnapshot, bodies?.length ?? 0),
    [bodies?.length, simulationSnapshot]
  );
  const totalEnergy =
    diagnostics.totalKineticEnergy + diagnostics.totalPotentialEnergy;
  const energySampleCount = useEnergySampleCount(simulationTime, totalEnergy);
  const eventMeasurementCount = simulationEvents.reduce(
    (total, event) => total + Object.keys(event.measurements).length,
    0
  );

  return (
    <section
      className="panel-section long-run-retention-panel"
      aria-labelledby="long-run-retention-heading"
    >
      <h2 id="long-run-retention-heading">Long-run retention</h2>
      <p className="panel-hint">
        Counts show retained records, not a browser-memory estimate. Bounded items
        discard their oldest history at the stated cap; unavailable histories are
        not inferred.
      </p>
      <div aria-label="Long-run retention counts">
        <RetentionMetric
          label="Core trails"
          value={`${formatCount(trails.retainedPoints)} / ${formatCount(trails.capacityPoints)} points`}
          detail={
            trails.capacityPoints === 0
              ? `Bounded at ${formatCount(trails.capacityPerPath)} points per path; no active body paths.`
              : `${formatCount(trails.retainedPaths)} retained paths · ${formatCount(trails.capacityPerPath)} points per path · bounded.`
          }
        />
        <RetentionMetric
          label="Live events"
          value={`${formatCount(simulationEvents.length)} / ${formatCount(LIVE_EVENT_LEDGER_CAP)} events`}
          detail="Bounded live ledger; oldest event records are discarded at the cap."
        />
        <RetentionMetric
          label="Energy samples"
          value={`${formatCount(energySampleCount)} / ${formatCount(ENERGY_SAMPLE_CAP)} samples`}
          detail="Bounded chart cadence; this panel keeps only the count."
        />
        <RetentionMetric
          label="Manual ruler"
          value={measurement ? "1 current reading" : "0 current readings"}
          detail="Current-state measurement only; retained ruler history is unavailable."
        />
        <RetentionMetric
          label="Event measurements"
          value={`${formatCount(eventMeasurementCount)} retained values`}
          detail="Values attached to retained events inherit the bounded event ledger; no separate sample history is available."
        />
      </div>
    </section>
  );
};

const RetentionMetric: React.FC<{
  label: string;
  value: string;
  detail: string;
}> = ({ label, value, detail }) => (
  <div>
    <div className="diagnostic-item">
      <span>{label}</span>
      <span>{value}</span>
    </div>
    <p className="panel-hint">{detail}</p>
  </div>
);
