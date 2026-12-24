/**
 * Plugins in the header panel of the public site.
 *
 * Generated from marketplace/plugin-catalog/ by scripts/build-plugin-catalog.ts.
 * Do not edit by hand.
 */

export interface SitePanelPlugin {
  slug: string;
  name: string;
  tagline: string;
}

export const SITE_PANEL_PLUGINS: readonly SitePanelPlugin[] = [
  { slug: "aave", name: "Aave", tagline: "Aave data and transactions" },
  { slug: "canva", name: "Canva", tagline: "Designs, assets and exports" },
  { slug: "notion", name: "Notion", tagline: "Docs and knowledge base" },
  { slug: "figma", name: "Figma", tagline: "Designs and prototypes" },
  { slug: "linear", name: "Linear", tagline: "Issues and project triage" },
  { slug: "obsidian", name: "Obsidian", tagline: "Notes in your vault" },
];

export const SITE_PLUGIN_COUNT = 269;
