export const LAYERS_LOOKS = ["blueprint", "signal", "sketch", "contour"] as const;

export type LayersLook = (typeof LAYERS_LOOKS)[number];
