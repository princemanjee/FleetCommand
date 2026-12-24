// Bridge colour setting helpers (plan task 101, decision D11).
// Pure data and mapping with no GUI imports: chooses Nightdrive, LCARS or neither (default).
// No panel depends on either colour set; every screen reads standard Herdr theme() tokens.

export const BRIDGE_COLOURS = ["none", "nightdrive", "lcars"];

export const BRIDGE_COLOUR_THEMES = {
  none: null,
  nightdrive: "fleet-view-nightdrive",
  lcars: "lcars-colours",
};

export const BRIDGE_COLOUR_OPTIONS = [
  { id: "none", label: "None", theme: null },
  { id: "nightdrive", label: "Nightdrive", theme: "fleet-view-nightdrive" },
  { id: "lcars", label: "LCARS", theme: "lcars-colours" },
];

export const DEFAULT_LAYOUT_THEME = {
  light: "hyper-view-light",
  dark: "hyper-view-dark",
};

/** Normalise any stored value or theme name into "none" | "nightdrive" | "lcars". */
export function normalizeBridgeColour(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (s === "nightdrive" || s === "fleet-view-nightdrive") return "nightdrive";
  if (s === "lcars" || s === "lcars-colours") return "lcars";
  return "none";
}

/** Derive the active bridge colour choice from Herdr's current theme name (or { light, dark }). */
export function colourFromThemeName(themeValue) {
  if (typeof themeValue === "string") return normalizeBridgeColour(themeValue);
  if (themeValue && typeof themeValue === "object") {
    const dark = normalizeBridgeColour(themeValue.dark);
    if (dark !== "none") return dark;
    const light = normalizeBridgeColour(themeValue.light);
    if (light !== "none") return light;
  }
  return "none";
}

/** Layout root `theme` value for `colour` + `appearance`; works in both OS light and dark mode. */
export function themeValueFor(colour, appearance = "system") {
  const id = normalizeBridgeColour(colour);
  const themeName = BRIDGE_COLOUR_THEMES[id];
  if (themeName) return themeName;
  if (appearance === "light") return "hyper-view-light";
  if (appearance === "dark") return "hyper-view-dark";
  return { ...DEFAULT_LAYOUT_THEME };
}

/** Return a copy of `currentLayout` with its root `theme` set to `colour`. */
export function layoutWithColour(currentLayout, colour, appearance = "system") {
  if (!currentLayout || typeof currentLayout !== "object") return null;
  return { ...currentLayout, theme: themeValueFor(colour, appearance) };
}

/** Herdr `app.theme` fallback actions when no layout tree is available. */
export function themeActionsFor(colour, appearance = "system") {
  const id = normalizeBridgeColour(colour);
  const themeName = BRIDGE_COLOUR_THEMES[id];
  if (themeName) return [{ name: "app.theme", args: { name: themeName } }];
  if (appearance === "light") return [{ name: "app.theme", args: { name: "hyper-view-light" } }];
  if (appearance === "dark") return [{ name: "app.theme", args: { name: "hyper-view-dark" } }];
  return [
    { name: "app.theme", args: { name: "hyper-view-light" } },
    { name: "app.theme", args: { name: "hyper-view-dark" } },
  ];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./bridgecolours.js";
import { registerMod } from "./modreg.js";
registerMod("bridgecolours", SELF_MOD);
