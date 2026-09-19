/**
 * Root-relative Gyaani Admin API paths. Every path stays relative so the access
 * service resolves it beneath the deployment's configured API root and its
 * prefix-escape guard applies; this module never builds an absolute URL.
 * @module @gyaani/dsh-client-managed-models/client/paths
 */

/**
 * The routes this user may use, each with its sealed connection.
 *
 * Scoped by the bearer token alone — no tenant or organization segment. The
 * backend derives the user from the credential, which is what keeps a client
 * from asking for someone else's roster by editing a path.
 */
export const MODEL_LIST_PATH = '/v1/model-list'

/** This user's per-route allowance and spend. Display only. */
export const MODEL_USAGE_PATH = '/v1/model-usage'
