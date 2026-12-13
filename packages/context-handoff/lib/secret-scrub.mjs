// Remove credentials from a process environment before it can reach code the
// project controls. Delegates to @adlc/core's canonical HOOK_SECRET_ENV_VARS
// and scrubHookSecretsInPlace so ADLC_MANIFEST_KEY, ADLC_MANIFEST_PRIVATE_KEY,
// ADLC_ADMIN_KEY, and ADLC_SIGNING_KEY are always stripped in lockstep.

import { HOOK_SECRET_ENV_VARS, scrubHookSecretsInPlace } from '@adlc/core';

export { HOOK_SECRET_ENV_VARS };

/**
 * Delete every known credential from `env`, in place.
 *
 * @param {Record<string, string|undefined>} [env]
 * @param {readonly string[]} [names]
 * @returns {string[]} the variables that were present and are now gone
 */
export function scrubHookSecrets(env = process.env, names = HOOK_SECRET_ENV_VARS) {
  return scrubHookSecretsInPlace(env, names);
}
