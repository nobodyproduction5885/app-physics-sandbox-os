/**
 * Rendering-only data contracts. These deliberately mirror, rather than import,
 * the simulation model so drawing can stay independent of a simulation runtime.
 */
export interface RenderPoint {
  x: number;
  y: number;
}

export type RenderVector = RenderPoint;

export interface RenderBody {
  id: string;
  position: RenderPoint;
  velocity: RenderVector;
  mass: number;
  radius: number;
  color: string;
  acceleration?: RenderVector;
  force?: RenderVector;
  label?: string;
  locked?: boolean;
  anchored?: boolean;
}

export interface CanvasViewport {
  width: number;
  height: number;
  dpr: number;
}

export interface LabCameraState {
  /** World position rendered at the centre of the viewport. */
  center: RenderPoint;
  /** CSS pixels per world unit. */
  zoom: number;
}

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorldRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface RenderVectorSettings {
  velocityScale?: number;
  accelerationScale?: number;
  forceScale?: number;
}

export interface RenderMarker {
  id: string;
  position: RenderPoint;
  label?: string;
  kind?: "collision" | "closest-approach" | "periapsis" | "apoapsis" | "escape" | "capture";
  color?: string;
}

export interface MeasurementRuler {
  start: RenderPoint;
  end: RenderPoint;
  label?: string;
}

export interface RenderPath {
  id: string;
  points: readonly RenderPoint[];
  color?: string;
  label?: string;
  dashed?: boolean;
}
