import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { crc32 } from 'node:zlib'

// CPython WASI has no zlib. Emit deterministic ZIP_STORED entries: Windows
// PowerShell's NoCompression still emits deflate entries requiring zlib.
export async function zipStdlib(root: string): Promise<Buffer> {
  const files: string[] = []
  async function walk(relative: string) {
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name
      if (entry.isDirectory()) await walk(name)
      else if (entry.isFile()) files.push(name)
      else throw new Error('标准库包含非普通文件：' + name)
    }
  }
  await walk('')
  if (files.length > 65535) throw new Error('标准库超出 ZIP 文件数限制')
  const locals: Buffer[] = [], directory: Buffer[] = []
  let offset = 0
  for (const name of files.sort()) {
    const filename = Buffer.from(name, 'utf8')
    const bytes = await readFile(path.join(root, name))
    if (filename.length > 65535 || bytes.length > 0xffffffff || offset + 30 + filename.length + bytes.length > 0xffffffff) {
      throw new Error('标准库超出 ZIP 大小限制')
    }
    const checksum = crc32(bytes)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 filenames; compression method stays zero.
    local.writeUInt16LE(33, 12) // 1980-01-01; deterministic across installs.
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(bytes.length, 18)
    local.writeUInt32LE(bytes.length, 22)
    local.writeUInt16LE(filename.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    local.copy(central, 6, 4, 30)
    central.writeUInt32LE(offset, 42)
    locals.push(local, filename, bytes)
    directory.push(central, filename)
    offset += local.length + filename.length + bytes.length
  }
  const centralBytes = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBytes, end])
}
