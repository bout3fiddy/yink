# Handshake, peers and server waits

These are the runtime owners for the service side of [the network tables](network.ts).
An entry ending in a map removal uses the identity of the removed object to reject late work.

| ID | Owner and transition |
| --- | --- |
| N01 | `handshake_keep` retries missing names and unavailable service separately. |
| N02 | `RelayClient` owns one socket or retry. Only a connected call publishes its origin. |
| N03 | `Door.core_make` restores open sockets. `HandshakeCore.binding` resets on replacement. |
| N04 | `admission` replaces both sets together. `code_state` checks the earliest known expiry. |
| N05 | `app_pack` distinguishes a shared load from a verified pack. Misses have their own TTL. |
| N06 | `Door` settles one pending head or socket opening. A late read loses its reply handle. |
| N11 | `DirectPeers` reserves a meeting through gathering and sweeps unpaired or stale peers. |
| N12 | `Channels` buffers early live data until the main channel can take it, once. |
| N13 | `PortMap.discovery` shares a lookup, preserving the previous route while it refreshes. |
| N14 | `udp` retries once. `search_at` collects bounded replies. Each closes once. |
| N15 | `open_ways` tracks attached and renewing ports. A departed peer returns a late mapping. |
| N16 | `owed` owns a release attempt. `close_all` drains renewals and subsequent releases. |
| N24 | `NodeServer` consumes an upgrade once. A heartbeat owns each socket until close. |
| N34 | `roads` waits for control and permits one repair reload per tab session. |
| N35 | `page_reply` owns the head and each pull. `media_answer` waits for credit or Stop. |
| N36 | `held_admit` reserves per holder. Revocation aborts reads before close frees the slot. |
| N37 | `wait_for_change` releases chat, Follow, task and take subscriptions exactly once. |

## Boundaries

A discovered router and a new probe may coexist. An interrupted release stays in the existing
on-disk list for recovery. The server still limits the time it waits for cleanup at shutdown.
The router fixture delays a renewal past release. The worker fixture exercises the shipped
script with a controlled port and timer. Live worker takeover, cache behavior and playback
also need the [direct browser journey](../../tests/direct.e2e.ts).
