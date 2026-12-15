// Only the benchmark can select a local build. Installed helpers live alongside the CLI.
import { fileURLToPath } from 'node:url'
export { child_start, RustPeer, rust_rtc } from '../../src/server/rtc'

export const rust_binary = fileURLToPath(
  new URL('../../native/rtc/target/release/yink-rtc', import.meta.url),
)
