/** One-time local import of the bundled synthetic requirements only. No profile or message access. */
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync, realpathSync } from 'node:fs'
import { importPaymentGo } from '../paymentgo-tasks.mjs'
import { bindInputDirectory, publishPaymentGo } from '../paymentgo-input.mjs'

const [repo, data, runtime] = process.argv.slice(2)
if (!repo || !data || process.argv.length > 5) throw Error('Usage: node scripts/import-paymentgo.mjs <PaymentGo checkout> <Plaza DATA_DIR> [runtime root]')
const project = realpathSync(repo)
const { seed } = await import(pathToFileURL(join(project, 'ui/data.mjs')).href)
const items = seed().items.map(({ id, title, business, owner, stage, health, next, version, summary, criteria }) =>
  ({ id, title, business, owner, stage, health, next, version, summary, criteria }))
const runtimeRoot = runtime ? realpathSync(runtime) : project
const dir = join(runtimeRoot, 'integrations/peernode/input')
if (realpathSync(join(runtimeRoot, 'integrations/peernode')) !== join(runtimeRoot, 'integrations/peernode'))
  throw Error('PaymentGo runtime must be deployed in a real directory')
mkdirSync(dir, { recursive: true, mode: 0o700 })
if (realpathSync(dir) !== dir) throw Error('Unexpected input directory alias')
const doc = importPaymentGo(resolve(data), items)
bindInputDirectory(resolve(data), dir)
publishPaymentGo(dir, doc)
console.log(JSON.stringify({ imported: doc.items.length, revision: doc.revision, synthetic: true, projection: true }))
