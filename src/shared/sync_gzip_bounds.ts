// The board's large sync messages, gzipped for a page that can read them. A board opens with
// every record it holds, a megabyte or more of JSON, and a phone away from home fetches it over
// a cellular line through the direct line or the handshake server, neither of which deflates
// what it carries. Gzipped, it is a seventh of that.
//
// A page at an https address that can inflate says so in its sync address (`gzip=1`); one at a
// plain http address is on the board's own network, where its socket deflates, and does not. A
// board that knows the word then sends each large message as one binary message holding it
// gzipped (`src/server/sync_gzip.ts`), and every other message as text, as before; the page
// inflates each in the order it came (`src/client/gzip_socket.ts`). A board from before ignores
// the word and an older page never says it: both send and read text, as before. Only the board
// compresses and only the page inflates. A page's own messages go as text, so the computer never
// inflates anything a peer sends it.

// The word in the address.
export const sync_gzip_param = 'gzip'

// The most one gzipped message holds, inflated. A board sends any larger message as text, so
// this never refuses an honest one: it bounds what a page can be made to inflate from a few
// bytes. Thirteen times the largest board seen, at 2.4 MB.
export const gzip_message_bytes_max = 32 * 1024 * 1024

// The most one connection inflates in its life. A page past it lets the connection go, and the
// sync library makes another, which starts from nothing: what a peer can make one connection
// inflate is bounded, and an honest board takes days of large scenes to come near it.
export const gzip_connection_bytes_max = 512 * 1024 * 1024

// Messages a page holds behind one that is still inflating, so none is told out of order.
export const gzip_waiting_max = 4096
