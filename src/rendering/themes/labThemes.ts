export type LabThemeId = "midnight" | "solar" | "paper";

export interface LabTheme {
  id: LabThemeId;
  name: string;
  colorScheme: "dark" | "light";
  canvasBackground: string;
  gridMajor: string;
  gridMinor: string;
  axes: string;
  text: string;
  mutedText: string;
  selection: string;
  velocity: string;
  acceleration: string;
  force: string;
  centerOfMass: string;
  measurement: string;
  predictedPath: string;
  analyticOrbit: string;
  event: string;
  surface: string;
  surfaceRaised: string;
  border: string;
  focus: string;
}

export const LAB_THEMES: Readonly<Record<LabThemeId, LabTheme>> = {
  midnight: {
    id: "midnight",
    name: "Midnight Observatory",
    colorScheme: "dark",
    canvasBackground: "#050813",
    gridMajor: "rgba(121, 160, 220, 0.20)",
    gridMinor: "rgba(121, 160, 220, 0.08)",
    axes: "rgba(207, 222, 255, 0.55)",
    text: "#f2f6ff",
    mutedText: "#a8b5cc",
    selection: "#ffffff",
    velocity: "#73e6ff",
    acceleration: "#ffbd6d",
    force: "#ff76b7",
    centerOfMass: "#ffe18a",
    measurement: "#bfb2ff",
    predictedPath: "#8fedcf",
    analyticOrbit: "#a8b7ff",
    event: "#ffcf70",
    surface: "rgba(8, 13, 29, 0.94)",
    surfaceRaised: "rgba(20, 29, 57, 0.98)",
    border: "rgba(155, 184, 235, 0.24)",
    focus: "#79dffd"
  },
  solar: {
    id: "solar",
    name: "Solar Flare",
    colorScheme: "dark",
    canvasBackground: "#14090c",
    gridMajor: "rgba(255, 178, 111, 0.18)",
    gridMinor: "rgba(255, 178, 111, 0.07)",
    axes: "rgba(255, 220, 189, 0.6)",
    text: "#fff7ed",
    mutedText: "#e2bca9",
    selection: "#fff7ed",
    velocity: "#84e4ff",
    acceleration: "#ffbe69",
    force: "#ff7397",
    centerOfMass: "#ffe083",
    measurement: "#d3bbff",
    predictedPath: "#8eecd4",
    analyticOrbit: "#e2b4ff",
    event: "#ffd176",
    surface: "rgba(34, 14, 18, 0.95)",
    surfaceRaised: "rgba(73, 27, 31, 0.98)",
    border: "rgba(255, 187, 141, 0.28)",
    focus: "#ffbf71"
  },
  paper: {
    id: "paper",
    name: "Field Notebook",
    colorScheme: "light",
    canvasBackground: "#f4f1e8",
    gridMajor: "rgba(46, 79, 111, 0.22)",
    gridMinor: "rgba(46, 79, 111, 0.10)",
    axes: "rgba(30, 47, 66, 0.65)",
    text: "#172334",
    mutedText: "#526277",
    selection: "#10233c",
    velocity: "#057b9c",
    acceleration: "#c1661e",
    force: "#c34374",
    centerOfMass: "#987300",
    measurement: "#694dbc",
    predictedPath: "#17846c",
    analyticOrbit: "#5168b5",
    event: "#ba6d10",
    surface: "rgba(255, 255, 252, 0.94)",
    surfaceRaised: "rgba(246, 244, 238, 0.98)",
    border: "rgba(50, 69, 97, 0.28)",
    focus: "#006f91"
  }
};

export const DEFAULT_LAB_THEME: LabThemeId = "midnight";

export function getLabTheme(id: LabThemeId | undefined): LabTheme {
  return LAB_THEMES[id ?? DEFAULT_LAB_THEME];
}
