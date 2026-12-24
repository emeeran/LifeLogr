// The one import of the repo-root CHANGELOG.md (~60 KB). Both consumers
// (AboutTab, WhatsNewDialog) are lazy and import it from here, so the text
// lands in a single shared async chunk instead of being embedded per consumer.
import changelogRaw from '../../../../CHANGELOG.md?raw'

export default changelogRaw
