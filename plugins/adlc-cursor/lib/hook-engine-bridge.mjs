// hook-engine-bridge.mjs — thin local adapter delegating to @adlc/hook-engine
// subpaths so Cursor's deny-path files stay unified on @adlc/hook-engine while
// honoring scripts/cursor-install-smoke.mjs's shallow import allowlist.
export { isDirectEntry } from '@adlc/hook-engine/entry';
export {
  CANONICAL_IN_SESSION_TRUST_ROOT_RAILS,
  checkLinkedWorktreeTarget,
  discoverLinkedWorktrees,
  envForLinkedWorktree,
  resolveKernelDir,
  resolveTargetPathCandidates,
} from '@adlc/hook-engine/rail-policy';
export {
  decodeFileUriOrPath,
  EXTENDED_FILE_PATH_KEYS,
} from '@adlc/hook-engine/pretool';
