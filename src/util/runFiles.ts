import path from 'node:path'
import { lstat, realpath, open } from 'node:fs/promises'

export class FileBoundaryError extends Error { status = 403 }
export const RUN_ID = /^\d{8}-\d{6}(?:-\d+)?$/

/** Reject links at every component, including Windows junctions and the file itself. */
export async function safeFile(root: string, relative: string): Promise<string> {
  const base = path.resolve(root), target = path.resolve(base, relative)
  const rel = path.relative(base, target)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new FileBoundaryError('禁止访问报告目录之外的文件')
  }
  const realBase = await realpath(base)
  let current = base
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part)
    if ((await lstat(current)).isSymbolicLink()) throw new FileBoundaryError('禁止访问目录联接或符号链接')
  }
  const realTarget = await realpath(target), realRel = path.relative(realBase, realTarget)
  if (!realRel || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
    throw new FileBoundaryError('报告文件真实路径越界')
  }
  return realTarget
}

export async function runFile(root: string, runId: string, filename: string): Promise<string> {
  if (!RUN_ID.test(runId)) throw new FileBoundaryError('无效运行编号')
  return safeFile(root, path.join(runId, filename))
}

/** Read in bounded chunks; fstat alone would miss a file growing during the read. */
export async function readBoundedFile(file: string, limit = 64 * 1024 * 1024): Promise<string> {
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > limit) throw new FileBoundaryError('报告文件过大或不是普通文件')
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 64 * 1024 })) {
      total += chunk.length
      if (total > limit) throw new FileBoundaryError('报告文件超过读取上限')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, total).toString('utf8')
  } finally { await handle.close() }
}
