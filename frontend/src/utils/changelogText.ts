// Single import site for the baked-in changelog, so the bundler emits the
// text once (two direct `?raw` imports produced two copies in the build).
import changelogRaw from '../../../CHANGELOG.md?raw'

export default changelogRaw
