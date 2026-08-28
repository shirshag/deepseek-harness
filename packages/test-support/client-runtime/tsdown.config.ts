import { clientLibrary } from '../../client/tsdown.client.ts'

export default clientLibrary(
  '@gyaani/dsh-client-test-runtime',
  ['lib/types/index.js', 'lib/types/invariant.js'],
)
