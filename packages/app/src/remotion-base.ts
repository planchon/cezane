/**
 * Where the composition's static files come from in the live player (fonts, painted plates): the
 * cezane server serves packages/remotion/public at /remotion-public/. Set before the composition's
 * modules load (fonts.ts registers its font faces at import): this module is imported first.
 */
(window as unknown as { remotion_staticBase?: string }).remotion_staticBase = "/remotion-public";
export {};
