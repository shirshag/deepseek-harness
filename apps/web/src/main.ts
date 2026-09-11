/**
 * Web application entry: thin bootstrap over the shell library. Everything —
 * loader holding, module-table seeding, AppRoot gate, plugin assembly — lives
 * in @gyaani/dsh-client-web; this file only finds the mount point.
 */
import { AppWebEntry } from '@gyaani/dsh-client-web'
import { getElectronDesktopBridge } from '@gyaani/dsh-client-connection/client'

const el = document.getElementById('root')
if (el === null) throw new Error('web app: missing #root')
// The same bundle serves both carriers. Under Electron there is no HTTP origin
// to fetch client bundles from, so the desktop bridge hands back an asar-backed
// URL per bundle; in a browser the shell's own <script> path applies.
const desktop = getElectronDesktopBridge()
const loadBundle = desktop === undefined
  ? undefined
  : async (url: string): Promise<void> => {
    const script = document.createElement('script')
    script.src = await desktop.bundleUrl(url)
    await new Promise<void>((resolve, reject) => {
      script.addEventListener('load', () => { resolve() }, { once: true })
      script.addEventListener('error', () => {
        reject(new Error(`web app: failed to load client bundle ${url}`))
      }, { once: true })
      document.head.append(script)
    })
  }
void new AppWebEntry(el, {
  workbenchConfig: __WORKBENCH_CONFIG__,
  ...(loadBundle === undefined ? {} : { loadBundle }),
}).run()
