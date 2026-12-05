import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanupRuns, configuredOutputRoot } from '../src/cleanup.ts'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const apply = args.includes('--apply')
const readNumber = (flag: string, fallback: number): number => {
  const at = args.indexOf(flag)
  if (at < 0) return fallback
  const value = Number(args[at + 1])
  if (!Number.isSafeInteger(value)) throw Error(`${flag} requires an integer`)
  return value
}
const configAt = args.indexOf('--config')
const configPath = configAt < 0 ? path.join(projectRoot, 'config/models.json') : path.resolve(args[configAt + 1])
const root = await configuredOutputRoot(projectRoot, configPath)
const result = await cleanupRuns({ root, apply, retentionDays: readNumber('--days', 30), keepLatest: readNumber('--keep', 10) })
console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', ...result }, null, 2))
