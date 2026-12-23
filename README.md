<p align="center">
  <a href="https://yink.app">
    <img src="site/media/logo.svg" width="64" height="64" alt="Yink logo" />
  </a>
</p>

<h1 align="center">Yink</h1>

<p align="center">
  <strong>Some ideas don’t fit in a text box.</strong><br />
  A shared whiteboard where you and your AI think together.<br />
  Sketch, circle, and talk out loud on any tablet or phone. Your coding agent answers right on the board.
</p>

<p align="center">
  <a href="https://yink.app"><strong>Website</strong></a> ·
  <a href="https://yink.app/docs/"><strong>Docs</strong></a> ·
  <a href="https://yink.app/media/film/promo.mp4"><strong>Watch the film</strong></a>
</p>

<p align="center">
  <a href="https://yink.app/media/film/promo.mp4">
    <img src="site/media/film/loop.webp" width="760" alt="Watch the Yink film: fireworks over a theme park an agent drew, a cart ride down its track, and ten pretend customers walking through a booking plan." />
  </a>
  <br />
  <sub><a href="https://yink.app/media/film/promo.mp4">▶ Watch the film (with sound)</a></sub>
</p>

```sh
curl -fsSL https://yink.app/install | sh
```

> **Free and local.** Runs on macOS or Linux. Works with **Claude Code**, **Codex (ChatGPT)**, and **Antigravity**. Open on any tablet or phone by scanning the QR code it prints, at home or away, over direct encrypted peer-to-peer WebRTC (zero board data through the cloud).

---

## How it works

<table>
  <tr>
    <td align="center" width="33%">
      <img src="site/media/panels/panel1.webp" alt="Sketching a sign-up flow with a finger while talking" /><br />
      <sub><strong>1.</strong> Sketch and talk out loud</sub>
    </td>
    <td align="center" width="33%">
      <img src="site/media/panels/panel3.webp" alt="Highlighting shapes while speaking phrases tied to each mark" /><br />
      <sub><strong>2.</strong> Circle with the lasso or point and ask</sub>
    </td>
    <td align="center" width="33%">
      <img src="site/media/panels/panel5.webp" alt="Agent draws the updated flow directly under the sketch" /><br />
      <sub><strong>3.</strong> Agent reads the shapes and draws back</sub>
    </td>
  </tr>
</table>

Hold **Pen** to draw while talking, or tap **Lasso** to circle existing shapes while speaking. With no tool held, drag anywhere to pan. Speech is transcribed locally (with automatic filler cleanup) and linked to the shapes you drew or circled. Your agent reads structured shape records rather than screenshots, edits the same canvas, and every agent edit reverts in one step with **Undo**.

---

## Living sketches & drawings that work

Agents can attach role-scoped **living sketches** (where ink you draw while the sketch runs joins the simulation live, and any shared move waits for your confirmation), declarative **view controls**, and sandboxed **board scripts** to regular shapes, powering live simulations, clickable UI prototypes, planners, and code-linked diagrams.

<table>
  <tr>
    <td align="center" width="33%">
      <a href="https://yink.app/docs/interactive">
        <img src="site/media/boards/alerts.webp" alt="Interactive alert queue simulation with sliders" />
      </a><br />
      <sub>“what if we get twice the alerts?”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://yink.app/docs/interactive">
        <img src="site/media/boards/proto.webp" alt="Clickable room-booking UI prototype" />
      </a><br />
      <sub>“mock up room booking, so I can tap through it”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://yink.app/docs/code-references">
        <img src="site/media/boards/code.webp" alt="Source code placed on the canvas with pinned line comments" />
      </a><br />
      <sub>“where do we check if the link has expired?”</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="https://yink.app/docs/interactive">
        <img src="site/media/boards/choose.webp" alt="Apartment ranker with weighted sliders" />
      </a><br />
      <sub>“help me choose a flat”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://yink.app/docs/interactive">
        <img src="site/media/boards/week.webp" alt="Draggable weekly schedule board" />
      </a><br />
      <sub>“Tuesday’s too full”</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://yink.app/docs/interactive">
        <img src="site/media/boards/slides.webp" alt="Slides laid out on the whiteboard" />
      </a><br />
      <sub>“turn this into a talk”</sub>
    </td>
  </tr>
</table>

---

## Live React components

Ask a board agent to place a Paper export or a live React component on the canvas.
Choose **Code** to edit it, paste JSX from Paper or use **Import file** to replace it with a single
`.tsx`, `.jsx`, `.ts` or `.js` file (up to 128 KiB). Use a default React export or a JSX
expression. React is included. Add handlers to make a static Paper export interactive.
Remote images, external stylesheets and other package imports are unavailable.

Press **Play** or ⌘/Ctrl+Enter. **Done** returns touch to the board and **Interact** resumes
the same preview. Zoom scales the whole thing. Resize changes the space the component has
for layout. **Stop**, **Code**, changing the file or leaving the page ends the run.
After Stop the board shows a local still of the initial render when available.
Up to four previews can run on a device with one taking input.

Agents can add a `geo` rectangle (560 × 420 works well) with the file name as its text and
`meta.live` containing `name`, `source` and optional `data` (up to 8 KiB of flat JSON with
string, number or boolean values). The component receives `data` and `onEvent(name, value)`.
Events display locally. For example, `onEvent('Plant', data.name)` shows the selection.

The board shares file names, code and example data. Guests see a static shape and can read
the shared source. Preview input and React state stay on the device. Run only code you
trust and use sample data. The local sandbox restricts network access, imports and board
access. It cannot guarantee CPU or memory limits. Never put secrets in a component.

## Guest multiplayer

Invite a friend or teammate onto **one board** without installing Yink. They scan a one-time QR code, knock at the door, draw alongside you in a board-scoped guest gate, chat in **People**, and submit frozen **Ask an agent** drafts that reach your agent only when you approve them.

<table>
  <tr>
    <td align="center" width="50%">
      <a href="https://yink.app/docs/multiplayer">
        <img src="site/media/guests/invite.webp" alt="One-time guest invite QR code inside green crop marks" />
      </a><br />
      <sub>One-time invite QR code and Knock-to-Admit</sub>
    </td>
    <td align="center" width="50%">
      <a href="https://yink.app/docs/multiplayer">
        <img src="site/media/guests/ask.webp" alt="Guest draft ask waiting in agent chat for owner approval" />
      </a><br />
      <sub>Guests’ agent asks wait for your approval</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="site/media/guests/door.webp" width="26%" alt="Guest knock door with board name and animated cast" />
  <img src="site/media/guests/guest.webp" width="26%" alt="Guest phone view showing the board and people chat" />
</p>

---

## Multiple agents, Home & to-dos

- **Several agents on one board:** Mix Claude Code, ChatGPT (Codex), and Antigravity on the same canvas, each with its own creature disc, live awake/hibernating status, direct steering, optional **drawer** and idle notes, and cross-board `whiteboard-ask`.
- **Home:** See what waits for you and who is at work across all boards, and go back to the pages you had open last. Reply or steer from there. The **To do** tab holds follow-ups agents suggest for you.
- **Yes with a thumb:** When an agent ends its answer with questions, tap a thumb to say yes, or pick one of its choices. Type anything else.
- **Workflows:** An agent writes a recipe, and a fresh agent runs it when you press Play or on a schedule.
- **Live dashboards:** Numbers, tables and plots on the board, read from a SQLite file on your computer and updated as it changes, with no agent involved.
- **Live follow across devices:** Your open board, page, chat thread, read marks, and unsent drafts stay in sync across your tablet, phone, and computer, so you can open your phone and pick up right where you left off.

<table>
  <tr>
    <td align="center">
      <img src="site/media/stories/crew.webp" alt="Multiple agents collaborating on one board with pinned comments" /><br />
      <sub>Agents can ask each other and pin notes directly to shapes</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="site/media/lives/all.webp" width="31%" alt="Board list grouped into projects" />
  <img src="site/media/lives/work.webp" width="31%" alt="Nested projects under Work" />
  <img src="site/media/lives/family.webp" width="31%" alt="Filtered project view for Family" />
</p>

---

## On your phone too

<p align="center">
  <img src="site/media/phone/draw.webp" width="31%" alt="Drawing with a finger on a phone" />
  <img src="site/media/phone/half.webp" width="31%" alt="Half-height chat drawer over the canvas on a phone" />
  <img src="site/media/phone/chat.webp" width="31%" alt="Full chat thread on a phone" />
</p>

---

## Documentation

Full guides, architecture diagrams, security model, and CLI reference live at **[yink.app/docs](https://yink.app/docs/)**:

| Topic | Link |
| --- | --- |
| **Get started** | [Installation](https://yink.app/docs/installation) · [Pair a device](https://yink.app/docs/pairing) · [Start an agent](https://yink.app/docs/agents) · [Voice](https://yink.app/docs/voice) · [HTTPS and remote access](https://yink.app/docs/remote-access) · [Run and troubleshoot](https://yink.app/docs/operations) |
| **Guides** | [Talk while you sketch](https://yink.app/docs/sketch-and-talk) · [Chat, pictures and video](https://yink.app/docs/chat) · [Interactive drawings](https://yink.app/docs/interactive) · [Live dashboards](https://yink.app/docs/dashboards) · [Code references](https://yink.app/docs/code-references) · [Several agents](https://yink.app/docs/several-agents) · [Home and Settings](https://yink.app/docs/home-settings) · [Boards, projects and pages](https://yink.app/docs/boards) · [Guest multiplayer](https://yink.app/docs/multiplayer) · [Workflows](https://yink.app/docs/workflows) |
| **Reference** | [CLI reference](https://yink.app/docs/cli) · [agents.toml](https://yink.app/docs/agents-toml) · [Connect your own agent](https://yink.app/docs/your-own-agent) |
| **Internals** | [Architecture](https://yink.app/docs/architecture) · [Security](https://yink.app/docs/security) |

---

Built on the [tldraw SDK](https://tldraw.dev).
