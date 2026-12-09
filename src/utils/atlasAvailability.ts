/**
 * TEMPORARY: while this is `true`, ATLAS shows a calm "offline" notice in place of the map. The map page is not mounted at all, so
 * no map is created, no tiles are requested, the map provider is never called, and no memories are loaded for it.
 *
 * To bring the map back, set it to `false` and redeploy. Nothing else needs to change: the map, its configuration
 * (utils/atlasConfig.ts, the VITE_ATLAS_* settings), the memories and their coordinates are all untouched.
 */
export const MAP_TEMPORARILY_UNAVAILABLE = false;
