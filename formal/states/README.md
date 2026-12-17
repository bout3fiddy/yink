# Control states by subsystem

Start with the event in the left half of a row in `states`. Its value is
the next phase. Each machine starts at `initial`. An empty object ends the
operation. A transition back to the same phase can still update data, for
example the position during a drag. A missing event has no legal transition
in this model. The `source` points to the main entry point for the operation.

For example, after Stop the display can look idle while an engine accepts
a message already sent. In [A12](agents.ts), `send → stop` reaches
`stop_pending`. Only the echo sends the interrupt. A result then settles the
request. The outstanding interrupt belongs to one turn.

| File | Behaviors | Main boundary |
| --- | ---: | --- |
| [Boards](boards.ts) | 18 | File replacement, room ownership, edits and recovery |
| [Requests](requests.ts) | 14 | Delivery, receipts and receiver leases |
| [Agents](agents.ts) | 25 | Host, turns, child processes and sleep |
| [Devices](devices.ts) | 13 | Pairing, visits, approvals and guest input |
| [Chat](chat.ts) | 21 | Drafts, submission, review and delivery |
| [Home](home.ts) | 17 | Follow, settings, tasks and workspace changes |
| [Gestures](gestures.ts) | 16 | Contact ownership, hold, pan and cancellation |
| [Media](media.ts) | 20 | Processing, transfer, playback and disposal |
| [Network](network.ts) | 40 | Direct lines, held requests, capacity and reconnect |
| [Navigation](navigation.ts) | 21 | Screen, page, history and camera |
| [Rendering](rendering.ts) | 16 | Exports, visibility, previews and scheduling |
| [Scripts](scripts.ts) | 14 | Sandbox, local views and living sketches |
| [Voice](voice.ts) | 22 | Recording, capture, transcripts and recovery |
| [Installation](install.ts) | 5 | Setup and updates |
| [Site](site.ts) | 7 | Demo, landing page and documentation |

## Runtime owners

Look up an ID in the [service](service.md), [network service](network_service.md),
[chat, media and voice](composer.md), [interface](interface.md) or
[architecture](architecture.md) map. The checker requires one owner row per ID.
The tables describe decisions across layers. The application uses local types,
resources and guards so it can also enforce identity, timing and data constraints.

The IDs follow the audit at `7cb9aaa6`. Q02, F07, F14, G01, G10 and P14
were already explicit or derived; F15 and F16 went with the packs feature.
The remaining 267 entries each describe one operation. Other operations can proceed independently. A terminal
phase for a video upload, for instance, leaves the composer alive.

`bun formal/states/check.ts` checks the inventory and source paths, walks
every reachable edge, rejects unknown destinations and unreachable states,
and checks example traces including refused events. These tables describe
control flow at the level of events after their guards. Capacity, permission,
identity, durability, expiry and ordering still require their own checks.
The [journey map](../COVERAGE.md) lists the bounded TLA+ models, their
assumptions and the browser tests. Passing the table checks alone does
not establish that an implementation emits the right events.
