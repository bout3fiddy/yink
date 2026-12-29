import { assert } from '../shared/assert'
import { picture_hash_pattern } from '../shared/board_picture'
import type { JournalState } from '../server/approval_journal'
import {
  board_file_header, board_file_holds, board_file_open, type BoardFile,
} from '../server/board_file'
import {
  board_file_names,
  file_names,
  video_name_valid,
  type Disk,
  type FileName,
  type VideoFile,
  type VideoUpload,
} from '../server/storage'
import { video_hash_pattern, video_head_bytes } from '../shared/chat_video'

type Video = { chunks: Uint8Array[]; bytes: number; modified_ms: number }

export class SimulatedCrash extends Error {}

export class SimulatedDisk implements Disk {
  private readonly files = new Map<FileName, Uint8Array>()
  private board?: BoardFile
  private tx_depth = 0
  private tx_written: [FileName, Uint8Array][] = []
  private readonly pictures = new Map<string, Uint8Array>()
  private readonly videos = new Map<string, Video>()
  private uploads_count = 0
  write_fault_armed = false

  dies_on_fault = false
  dead = false
  on_write?: (name: FileName, bytes: Uint8Array) => void

  revive(): void {
    this.dead = false
    this.write_fault_armed = false
  }

  remove_board_files(): void {
    assert(this.tx_depth === 0, 'board files are removed outside a transaction')
    this.board?.close()
    this.board = undefined
    for (const name of board_file_names) this.files.delete(name)

    this.pictures.clear()
    this.videos.clear()
  }

  picture_hashes(): string[] {
    if (this.dead) throw new SimulatedCrash()

    return [...this.pictures.keys()]
  }

  picture_read(hash: string): Uint8Array | null {
    assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
    if (this.dead) throw new SimulatedCrash()

    return this.pictures.get(hash)?.slice() ?? null
  }

  picture_write(hash: string, bytes: Uint8Array): void {
    assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
    if (this.dead) throw new SimulatedCrash()

    if (this.write_fault_armed) {
      this.write_fault_armed = false
      this.dead = this.dies_on_fault
      throw new SimulatedCrash()
    }
    this.pictures.set(hash, bytes.slice())
  }

  picture_remove(hash: string): void {
    assert(picture_hash_pattern.test(hash), 'a picture is named by its sha256')
    if (this.dead) throw new SimulatedCrash()

    this.pictures.delete(hash)
  }

  video_files(): VideoFile[] {
    if (this.dead) throw new SimulatedCrash()

    return [...this.videos].map(([name, { bytes, modified_ms }]) => ({ name, bytes, modified_ms }))
  }

  video_info(hash: string) {
    assert(video_hash_pattern.test(hash), 'a video is named by its sha256')
    const video = this.videos.get(hash)

    if (video === undefined) return null

    const first = Buffer.concat(video.chunks.slice(0, video_head_bytes))
    const head = new Uint8Array(first.subarray(0, video_head_bytes))
    return { name: hash, bytes: video.bytes, modified_ms: video.modified_ms, head }
  }

  async video_blob(hash: string): Promise<Blob | null> {
    assert(video_hash_pattern.test(hash), 'a video is named by its sha256')
    const video = this.videos.get(hash)
    return video === undefined ? null : new Blob(video.chunks as BlobPart[])
  }

  async video_upload(now_ms: number): Promise<VideoUpload> {
    if (this.dead) throw new SimulatedCrash()

    this.uploads_count += 1
    const name = `${this.uploads_count.toString(16).padStart(32, '0')}.part`
    const video: Video = { chunks: [], bytes: 0, modified_ms: now_ms }
    this.videos.set(name, video)
    return {
      write: async (chunk) => {
        video.chunks.push(chunk.slice())
        video.bytes += chunk.byteLength
      },
      keep: async (hash, kept_ms, signal) => {
        if (signal?.aborted) return
        assert(this.videos.delete(name), 'a partial is kept once')
        this.videos.set(hash, { ...video, modified_ms: kept_ms })
      },
      discard: async () => void this.videos.delete(name),
    }
  }

  video_remove(name: string): void {
    assert(video_name_valid(name), 'a video is named by its sha256, or as a partial')
    if (this.dead) throw new SimulatedCrash()

    this.videos.delete(name)
  }

  read(name: FileName): Uint8Array | null {
    assert(file_names.includes(name), 'file name is known')
    if (this.dead) throw new SimulatedCrash()
    if (this.board && board_file_holds(name)) return this.board.read(name)

    if (name === 'board.snapshot' || name === 'native.journal') {
      const current = name === 'board.snapshot'
        ? this.board?.canvas_read() : this.board?.revisions_read()
      if (current) return current
    }
    return this.files.get(name)?.slice() ?? null
  }

  private before_write(): void {
    if (this.dead) throw new SimulatedCrash()
    if (this.write_fault_armed) {
      this.write_fault_armed = false
      this.dead = this.dies_on_fault
      throw new SimulatedCrash()
    }
  }

  private replace(name: FileName, bytes: Uint8Array): void {
    this.before_write()
    this.files.set(name, bytes.slice())
  }

  private board_open(): BoardFile {
    return (this.board ??= board_file_open(':memory:', {
      mirror_header: (name) => {
        const bytes = this.files.get(name)
        return bytes ? board_file_header(bytes) : null
      },
      before_canvas_commit: () => this.before_write(),
      canvas_committed: () => {
        if (!this.on_write) return
        const bytes = this.read('board.snapshot')!
        if (this.tx_depth) this.tx_written.push(['board.snapshot', bytes])
        else this.on_write('board.snapshot', bytes)
      },
      header: (held) => {
        const bytes = this.files.get(held)
        return bytes ? board_file_header(bytes) : null
      },
      read: (held) => this.files.get(held)?.slice() ?? null,
      write: (held, contents) => {
        this.replace(held, contents)
        this.tx_written.push([held, contents.slice()])
      },
      restore: (held, contents) => {
        if (this.dead) throw new SimulatedCrash()
        if (contents === null) this.files.delete(held)
        else this.files.set(held, contents.slice())
      },
    }))
  }

  board_active(active: boolean): BoardFile | undefined {
    this.board?.canvas_close()
    return active ? this.board_open() : undefined
  }

  transaction<T>(work: () => T): T {
    if (this.dead) throw new SimulatedCrash()
    if (this.tx_depth > 0) return this.board_open().transaction(work)
    const board = this.board_open()
    this.tx_depth = 1
    this.tx_written = []
    let result: T
    try {
      result = board.transaction(work)
    } catch (error) {
      this.tx_written = []
      throw error
    } finally {
      this.tx_depth = 0
    }
    const written = this.tx_written
    this.tx_written = []
    for (const [name, bytes] of written) this.on_write?.(name, bytes)
    return result
  }

  journal_write(state: JournalState, bytes: Uint8Array, approval = false): void {
    if (this.dead) throw new SimulatedCrash()
    this.transaction(() => this.board_open().write_journal(state, bytes, approval))
  }

  write_atomic(name: FileName, bytes: Uint8Array, approval = false): void {
    assert(file_names.includes(name), 'file name is known')
    if (this.dead) throw new SimulatedCrash()

    if (board_file_holds(name)) {
      return this.transaction(() => this.board_open().write(name, bytes, approval))
    }
    assert(this.tx_depth === 0, 'only held board files join a transaction')
    this.replace(name, bytes)
    if (name === 'board.snapshot' || name === 'native.journal') {
      this.board?.mirror_stamp(name, bytes)
    }
    this.on_write?.(name, bytes)
  }
}
