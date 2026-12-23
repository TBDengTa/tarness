import { open, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { promisify } from 'node:util'
import { createZstdDecompress, zstdDecompress } from 'node:zlib'
import type { ConversationItem, SessionId } from '@tarness/studio-protocol'
import { SessionEventMapper } from './sdk-kernel-port.js'
import type { KernelTurnTelemetry } from './kernel-port.js'
import { sanitizeItems } from './session-hub.js'

const decompress = promisify(zstdDecompress)
const HEADER_OUTPUT_BYTES = 4 * 1024 * 1024
const HEADER_READ_BYTES = 1024 * 1024
const MAX_FILE_BYTES = 512 * 1024 * 1024
const ZSTD_MAGIC = 0xfd2fb528

async function directories(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
}

async function decodeHeader(bytes: Buffer): Promise<{ buffer: Buffer; consumed: number }> {
  // Node 24's zstd decoder drains every concatenated frame in the input at
  // once, while Node 22 stops after the first. Slice the header frame's exact
  // compressed span so the parse is identical on both runtimes and never
  // depends on how many events were appended after the header.
  let offset = 0
  while (offset + 8 <= bytes.length && (bytes.readUInt32LE(offset) & 0xfffffff0) === 0x184d2a50) {
    offset += 8 + bytes.readUInt32LE(offset + 4)
  }
  const span = scanFrame(bytes, offset)
  if (span === undefined || span.skippable) throw new Error('Incomplete Zstandard frame')
  const buffer = await decompress(bytes.subarray(offset, span.end), { maxOutputLength: HEADER_OUTPUT_BYTES })
  if (buffer.length === 0) throw new Error('Empty Zstandard frame')
  return { buffer, consumed: span.end }
}

type FrameSpan = { readonly end: number; readonly skippable: boolean }

/**
 * Walk one Zstandard frame header and its block headers to locate the frame
 * boundary without decompressing it. Concatenated appended frames are decoded
 * one at a time; Node's zstd stream silently drops frames that arrive in the
 * same input chunk.
 */
function scanFrame(bytes: Buffer, offset: number): FrameSpan | undefined {
  if (offset + 4 > bytes.length) return undefined
  const magic = bytes.readUInt32LE(offset)
  if ((magic & 0xfffffff0) === 0x184d2a50) {
    if (offset + 8 > bytes.length) return undefined
    const end = offset + 8 + bytes.readUInt32LE(offset + 4)
    return end <= bytes.length ? { end, skippable: true } : undefined
  }
  if (magic !== ZSTD_MAGIC) return undefined
  let pos = offset + 4
  if (pos >= bytes.length) return undefined
  const descriptor = bytes[pos++]!
  const contentSizeFlag = descriptor >> 6
  const singleSegment = (descriptor & 0x20) !== 0
  const hasChecksum = (descriptor & 0x04) !== 0
  const dictionaryFlag = descriptor & 0x03
  if (!singleSegment) pos += 1
  pos += [0, 1, 2, 4][dictionaryFlag]!
  pos += [singleSegment ? 1 : 0, 2, 4, 8][contentSizeFlag]!
  for (;;) {
    if (pos + 3 > bytes.length) return undefined
    const header = bytes[pos]! | (bytes[pos + 1]! << 8) | (bytes[pos + 2]! << 16)
    pos += 3
    const last = (header & 1) === 1
    const type = (header >> 1) & 3
    const blockSize = header >> 3
    if (type === 3) return undefined
    pos += type === 1 ? 1 : blockSize
    if (pos > bytes.length) return undefined
    if (last) break
  }
  if (hasChecksum) pos += 4
  if (pos > bytes.length) return undefined
  return { end: pos, skippable: false }
}

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

async function decodeFrame(input: Buffer, onChunk: (chunk: Buffer) => void, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError(signal)
  const stream = createZstdDecompress()
  const onAbort = () => stream.destroy(abortError(signal))
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    stream.end(input)
    for await (const chunk of stream) {
      signal?.throwIfAborted()
      onChunk(chunk as Buffer)
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    stream.destroy()
  }
}

function normalPath(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export async function nativeSessionFiles(root: string, cwd: string, id?: string) {
  if (id !== undefined && !/^[a-zA-Z0-9_-]+$/.test(id)) return []
  const files: { path: string; id: string; createdAt: string; modifiedAt: string; size: number; headerSize: number }[] = []
  for (const group of await directories(root)) {
    const project = join(root, group)
    for (const session of await directories(project)) {
      if (id !== undefined && session !== id) continue
      const path = join(project, session, 'session.v4.jsonl.zstd')
      const handle = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
      if (!handle) continue
      try {
        const bytes = Buffer.alloc(HEADER_READ_BYTES)
        const { bytesRead } = await handle.read(bytes)
        const { buffer, consumed } = await decodeHeader(bytes.subarray(0, bytesRead))
        const header = JSON.parse(buffer.toString('utf8'))
        if (header.type !== 'session' || header.id !== session || header.origin === 'subagent'
          || typeof header.cwd !== 'string' || normalPath(header.cwd) !== normalPath(cwd)
          || (typeof header.createdAt !== 'string' && typeof header.createdAt !== 'number')) continue
        const info = await stat(path)
        files.push({ path, id: session, createdAt: new Date(header.createdAt).toISOString(), modifiedAt: info.mtime.toISOString(), size: info.size, headerSize: consumed })
      } catch {
        // A corrupt or unreadable header must never prevent the workspace (or
        // an explicit resume) from opening; that session is simply skipped.
      } finally {
        await handle.close()
      }
    }
  }
  return files
}

export async function readNativeTranscript(file: Awaited<ReturnType<typeof nativeSessionFiles>>[number], signal?: AbortSignal) {
  if (file.size > MAX_FILE_BYTES) throw new Error('Session exceeds desktop transcript read limit')
  const handle = await open(file.path, 'r')
  const bytes = Buffer.alloc(file.size)
  try {
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== bytes.length) throw new Error('Session log changed while reading')
  } finally { await handle.close() }

  const mapper = new SessionEventMapper(file.id as SessionId)
  const items: ConversationItem[] = []
  let title: string | undefined
  let route: { provider: string; model: string; reasoningEffort?: string } | undefined
  const consume = (line: string) => {
    if (!line.trim()) return
    const event = JSON.parse(line)
    if ((event.type === 'model/selection' || (event.type === 'request/context' && !route))
      && typeof event.data?.provider === 'string' && typeof event.data?.model === 'string') {
      route = { provider: event.data.provider, model: event.data.model,
        ...(typeof event.data.reasoningEffort === 'string' ? { reasoningEffort: event.data.reasoningEffort } : {}) }
    }
    if (event.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title
    mapper.handle(event, update => {
      if (update.kind === 'conversation.message.completed') items.push(update.item)
    }, false)
  }

  const decoder = new StringDecoder('utf8')
  let parts: string[] = []
  const consumePending = () => {
    if (parts.length === 0) return
    const line = parts.length === 1 ? parts[0]! : parts.join('')
    parts = []
    consume(line)
  }
  const feed = (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    let start = 0
    let index: number
    while ((index = text.indexOf('\n', start)) >= 0) {
      const piece = text.slice(start, index)
      if (piece.length > 0) parts.push(piece)
      consumePending()
      start = index + 1
    }
    if (start < text.length) parts.push(text.slice(start))
  }

  let offset = file.headerSize > 0 && file.headerSize <= bytes.length ? file.headerSize : 0
  while (offset < bytes.length) {
    signal?.throwIfAborted()
    const span = scanFrame(bytes, offset)
    // A truncated trailing frame (an append interrupted mid-write) simply ends
    // the readable history.
    if (!span) break
    if (!span.skippable) {
      try {
        await decodeFrame(bytes.subarray(offset, span.end), feed, signal)
      } catch (error) {
        if (signal?.aborted) throw error
        // Keep records already decoded from earlier frames; a corrupt frame
        // must not make the whole session unreadable.
      }
    }
    offset = span.end
  }
  feed(decoder.end())
  consumePending()
  const generationSpeed = mapper.telemetry.snapshot()
  const lastCompletedTurn = mapper.telemetry.lastCompletedTurn
  const telemetry: KernelTurnTelemetry | undefined = generationSpeed === undefined && lastCompletedTurn === undefined
    ? undefined
    : {
        ...(generationSpeed === undefined ? {} : { generationSpeed }),
        ...(lastCompletedTurn === undefined ? {} : { lastCompletedTurn }),
      }
  return { title, route, items: sanitizeItems(items), ...(telemetry === undefined ? {} : { telemetry }) }
}
