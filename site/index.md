---
title: Yink
description: A shared whiteboard where you and your AI think together. Sketch, circle and talk out loud on a tablet or phone; your agent answers right on the board.
image: https://yink.app/media/link-preview.png
---

# Yink

> Some ideas don't fit in a text box. Yink is a shared whiteboard where you and your AI think together: sketch, circle and talk out loud on a tablet or phone, and your agent answers right on the board.

This is all of https://yink.app in Markdown, for agents and for anyone reading without a browser. The page itself is short: the film, the install line and a hello. What the film shows is written out here.

## What it is

Yink is a shared whiteboard, built on the tldraw SDK, between you on a tablet or phone and the AI agents on your own computer.

- You sketch with a finger or a pencil and talk while you draw. What you say is written down on your computer and tied to the shapes you drew while saying it.
- Your agent reads the shapes themselves, not a screenshot, and answers on the same board: it marks what you circled and draws back diagrams, flows, interactive models, clickable prototypes and notes that open a line of your code.
- Living sketches respond to taps, drags, and new ink you draw while they run inside a browser sandbox, with your confirmation before any shared move lands on the board.
- Invite a friend onto one board with a one-time QR code and Knock-to-Admit: they draw live without installing Yink, and their agent asks wait for your approval.
- Undo takes back a whole agent edit in one step. You can erase what it drew, or ask it to tidy what you drew.
- Several agents can work on one board and ask one another. A board has named pages, and boards are kept in projects.
- Home shows what waits for you and who is at work across every board, with suggested to-dos, while live follow keeps your open board, page, chat thread, and drafts in sync across devices.
- Agents can ask you questions you answer with a tap, run workflows on a schedule, and draw live dashboards from a SQLite file on your computer.
- Agents: Claude Code, ChatGPT (Codex), or Antigravity, started from the board.
- Runs on a Mac or a Linux computer. The board opens in the browser of a tablet or phone over direct, encrypted peer-to-peer WebRTC at home and away, with zero board data passing through the cloud.
- Draw with a finger on a phone. The chat rises halfway from below, with the drawing still in sight above it; pull it up, or away.
- Free.

## What the film shows

1. **The pile-up:** Building an app with a handful of agents means five terminals, a dozen tabs and a markdown file for every reply, with one agent's question buried somewhere in there.
2. **Home and to-dos:** Every project in one place: what each agent is doing, which reply waits for you to check, and follow-ups an agent suggested for you.
3. **The plan as a drawing (living sketch):** The booking app's screens, drawn in a row. Press Play and ten pretend customers walk through it; half leave at sign-up. Circle sign-up with the pen, ask the agent to move it to the end, and all ten book.
4. **Guest multiplayer:** Share a one-time QR code from the board. A colleague scans it with no sign-up, knocks, writes "reminder?" beside the plan and asks the agent for a reminder screen, which runs once you approve it.
5. **Sketch Park (living sketch):** A scribble of a hill becomes a theme park the agent draws. Draw a track and the cart rides it into the duck pond; add a loop and more track; your friend draws a station and asks for fireworks, and the agent ends the ride there.
6. **How it works:** It runs on your own computer with the agent you already use, with no extra account or subscription; your tablet and phone connect straight to it.

## More drawings that work

Other interactive drawings an agent can build on a board:

- Alert queue model with sliders ("What if we get twice the alerts?").
- Clickable room-booking prototype ("Mock up room booking, so I can tap through it").
- Source code placed on the board with line-pinned comments ("Where do we check if the link has expired?").
- Weighted flat ranker, draggable weekly schedule, and slide decks laid out on the canvas.

## Install

```sh
curl -fsSL https://yink.app/install | sh
```

Paste it into a terminal on your Mac or Linux computer, then scan the code it prints with your tablet or phone.

## Say hi

Questions, bugs, a board you drew? On X: [@fiddyresearch](https://x.com/fiddyresearch). Not on X? Send a paper plane to [nanda.swadhin@gmail.com](mailto:nanda.swadhin@gmail.com): pressing the address on the page sends a paper plane off and back, copies the address and opens your mail app.

## Links

- [Docs](https://yink.app/docs/): install, guides, architecture, security, and the command line
- [Code on GitHub](https://github.com/bout3fiddy/yink)
- [The film](https://yink.app/media/film/promo.mp4)
- [tldraw SDK](https://tldraw.dev)
