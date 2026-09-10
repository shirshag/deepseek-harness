/**
 * Web application entry: thin bootstrap over the shell library. Everything —
 * loader holding, module-table seeding, AppRoot gate, plugin assembly — lives
 * in @gyaani/dsh-client-web; this file only finds the mount point.
 */
import { AppWebEntry } from '@gyaani/dsh-client-web'
import { getElectronDesktopBridge } from '@gyaani/dsh-client-connection/client'

const el = document.getElementById('root')
if (el === null) throw new Error('web app: missing #root')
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
void new AppWebEntry(el, loadBundle === undefined ? undefined : { loadBundle }).run()
