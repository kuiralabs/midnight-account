// The artefacts entry point, for anyone who proves: the build's id, its
// release, and the cache that fetches each proving key once and keeps it only
// if it matches the build's manifest.

export { type ArtefactCache, type ArtefactCacheOptions, ACCOUNT_BUILD_ID, BUILD_RELEASE, artefactCache, artefactFailureIn } from '../artefacts.ts';
