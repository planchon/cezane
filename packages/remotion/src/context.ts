import { createContext, useContext } from "react";
import type { RenderAsset } from "@cezane/core";

export const AssetsContext = createContext<Record<string, RenderAsset>>({});
export const useAssets = () => useContext(AssetsContext);

/** .cube content of the LUTs the montage uses, by name (TimelineProps.luts). */
export const LutsContext = createContext<Record<string, string>>({});
export const useLuts = () => useContext(LutsContext);
