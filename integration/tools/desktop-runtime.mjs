// Opt in with a disposable copy of DSH's built node_modules. Never probe a
// user's profile or an installed app. Node resolves package dependencies.
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const modules = process.env.PEERNODE_DSH_TEST_MODULES
export const skipDesktop = !modules && 'Set PEERNODE_DSH_TEST_MODULES to an isolated DSH node_modules directory'

export async function loadDesktopModules(packages) {
  if (!modules || !isAbsolute(modules)) throw Error('PEERNODE_DSH_TEST_MODULES must be an absolute path')
  const libs = new Map()
  for (const name of packages) {
    const file = join(modules, '@deepseek-ai', name, 'lib', 'index.js')
    libs.set(name, await import(pathToFileURL(file).href))
  }
  return libs
}

export async function desktopRegistry() {
  const libs = await loadDesktopModules(['cordis', 'dsh-scope', 'dsh-tools', 'dsh-tool-registry-native'])
  const { Context } = libs.get('cordis')
  const { createScope, scopeOf } = libs.get('dsh-scope')
  const { default: Tools } = libs.get('dsh-tools')
  const native = libs.get('dsh-tool-registry-native')
  const { version } = JSON.parse(await readFile(join(modules, '@deepseek-ai', 'dsh-tools', 'package.json'), 'utf8'))
  return { Context, createScope, scopeOf, Tools, native, version }
}
