# Yink design system

The one place that says how Yink looks and how its screens are built. Read it before you design
or build anything a person sees, in any agent: Claude, Codex, Antigravity. The code is the
source: the tokens live in `src/client/styles.css` (`:root`) and `src/client/type.css`, the parts
in `src/client`, and tests fail what strays from them. This page names every token and button
kind, and `src/client/design.test.ts` holds it to the code.

Our own style comes first. Borrow structure from other systems, never their look.

## How to work with it

1. **Look first.** Photograph the screen you are changing, at iPad and phone sizes, before you
   draw (the design pack: `bun <pack>/scripts/look.mjs`). Most rejected designs were drawn from
   memory of the app.
2. **Build from the parts below.** A new part only when none fits; then add it here, in the same
   change.
3. **Ask for tokens by name.** Never a raw colour, size of type, corner or font. A colour or
   corner the palette lacks is added to `:root` with a line here saying what it is for.
4. **Draw the phone with the iPad.** iPad wide 1180 by 820, upright 820 by 1180, phone 390 by 844.
5. **Check.** Code: `bun test src/client/tokens.test.ts src/client/type.test.ts
   src/client/buttons.test.ts src/client/design.test.ts src/client/words.test.ts`. Paper: the
   design pack's `scripts/check.mjs`, on the design and on the file's tokens. Then a fresh
   reviewer for taste (the pack's `reviewer.md`).

## What this person wants, always

- **A herbarium.** A quiet page of squared paper; instruments are smooth stones resting on it,
  softly lifted, with no outlines. One evergreen says what is the person's or chosen. Rosehip is
  a live recording, or a press that cannot be undone.
- **The canvas is the point.** Controls never cover the drawing.
- **Lines, not boxes.** No boxed cards round things. A list is lines. Space separates before a
  rule does, and rules are rare.
- **Fewer fills and pills.** An action is a word, green where it is the one to take. A chosen
  row has a tick or pale moss, never a solid fill.
- **Plain words.** A label says what the thing is, in words said aloud. No dot separators, no
  dashes joining clauses, no slashes.
- **No decoration by blur.** No glow, soft shadow or fade for its own sake. A hard cut sideways;
  a fade only where more waits.
- **A finger.** Every target is 44 points. An icon-only control has a spoken name.
- **Corners turn a little.** Never round, but for discs, pills and badges.
- **Real content.** A believable name, one very long title, an empty state, and the failure.

## Foundations

### Colour

Every colour is named once, in `:root` of `styles.css`. A partial strength mixes the token:
`color-mix(in srgb, var(--dark) 22%, transparent)`. A scope may turn the roles round (the
person's green slip sets `--ink` to white); `--white` and `--dark` never turn.

| Token | For |
|---|---|
| `--vellum` | The page, a shade warmer than white. |
| `--sheet` | A card: every floating stone, a sheet, the chat. |
| `--blotter` | A well, or a control under the pointer. |
| `--wash` | The faintest tint: what is under the pointer. |
| `--ink` | Words and icons. |
| `--lead` | Times, labels, hints, a section's name. |
| `--ink-quiet` | What is off: a control that cannot be pressed, a quote's line, a grabber. |
| `--rule` | A line between things, one pixel, rare. |
| `--green` | Evergreen: the person's, chosen, the one to take, Send. |
| `--moss` | Evergreen's wash: a chosen row, the person's disc. |
| `--sprout` | At work now, and today. |
| `--sprout-pale` | An answer waiting to be checked. |
| `--amber` | An agent asking. |
| `--moon` | Amber as a crescent: an agent or listener asleep. |
| `--rose` | Rosehip: recording, and what cannot be undone. |
| `--agent` | An agent's colour when it has none by name (`agent_color.ts` names the rest). |
| `--agent-wash` | The agent's colour as a wash. |
| `--guest` | A guest: their disc and their words. Slate, as an agent is amber. |
| `--white` | White that stays white: words on evergreen, a picture's ground. |
| `--dark` | Dark that stays dark: a video, the picture viewer, the shade under a sheet. |
| `--mask` | A mask's solid: a mask reads only its alpha. |
| `--reference` | A path, file or name from code, in words. |
| `--code-keyword` | A keyword on the code sheet. |
| `--code-string` | A string on the code sheet. |
| `--code-literal` | A number or literal on the code sheet. |
| `--shell-name` | A shell line's program name. |
| `--shell-flag` | A shell line's flag. |
| `--shell-string` | A shell line's quoted words. |
| `--grid` | The squared paper's faint line. |
| `--grid-major` | Its firmer line, every fifth. |
| `--heart` | The cast's heart, a drawing. |
| `--leaf` | The plant beside a board at work: a leaf. |
| `--leaf-shade` | The leaf's shade. |
| `--bud` | A bud. |
| `--bud-shade` | The bud's shade. |
| `--stem` | The stem. |

Do: green for the one action to take, lead for labels, ink for words.
Don't: a second accent for headings (the invite sheet's slate labels, fixed 2026-12-13), a
colour picked by eye, `white` or `#fff` where `--white` or `--sheet` means it, a mix that is
already a token (`--rule` is ink at 12%), words on evergreen in `--sheet` (it thins to a veil in
the green slip).

### Type

The font says who is speaking. Only `type.css` names a face or a size; everything else asks for a
role, `font: var(--text-body)`, and may change only its weight (400, 600, 700) or line height.
Sizes are in rem, so the reader's text size scales them.

| Role | Face | For |
|---|---|---|
| `--text-title` | Figtree 700, 28/34 | A page's name. |
| `--text-heading` | Figtree 600, 20/26 | A section, a sheet's title. |
| `--text-waits` | Newsreader 400, 19/26 | What waits on the person, three kinds of line only: an answer to check or an agent asking first (Home, a project's page), an agent's question (the chat, an ask's sheet), a board's About line. |
| `--text-agent` | Atkinson Hyperlegible Next 400, 17/26 | Everything an agent writes. |
| `--text-yours` | Figtree 400, 17/24 | The person's own words. |
| `--text-body` | Figtree 400, 16/24 | Rows, lists, settings. |
| `--text-label` | Figtree 600, 14/20 | Buttons, names, a section's label. |
| `--text-small` | Figtree 400, 13/18 | Times, counts, hints. |
| `--text-count` | Figtree 700, 12/16 | A number in a disc or badge. |
| `--text-code` | The system's mono, 14/22 | Commands, files, hashes, code. |
| `--text-code-inline` | Mono, a step under its line | Code inside a line of words. |

The faces: `--face-app` (Figtree), `--face-agent` (Atkinson Hyperlegible Next), `--face-waits`
(Newsreader, only through `--text-waits`), `--face-mono`. Nothing is italic; nothing is in
capitals or tracked out.

### Corners

One scale. Every step turns with `--turn` (a squircle needs a longer radius to look as soft)
but the hair. `corner-shape: var(--corner)` makes it a squircle where the browser has one.

| Token | Value | For |
|---|---|---|
| `--corner-hair` | 2 | The round end of a bar, a grabber, a focus ring. |
| `--corner-2xs` | 6 | Code in words, a slip's tail corner. |
| `--corner-xs` | 8 | A firm button, Stop's edged mark, a small field. |
| `--corner-s` | 10 | Stop's stone, a thumbnail, the invite sheet, the guest bar. |
| `--corner-m` | 12 | A field (a well), a video on the canvas, a chip. |
| `--corner-l` | 14 | A row, the place you are in the list, a take's thumb. |
| `--corner-xl` | 16 | A sheet in the middle, every menu, every notice, a picture in the viewer. |
| `--corner-2xl` | 20 | The person's slip, a tile, Home's cards, an agent's marks, an asked line opened. |
| `--corner-3xl` | 22 | A take, a talk card, a draft, the chat's tray. |
| `--corner-card` | 26 | A card on the canvas, the chat's card, the views' list. |
| `--corner-sheet` | 28 | A sheet's top corners, risen from the foot. |
| `--round` | full | A pill, a disc, a count, a stone that stands alone. |

`--corner` and `--turn` say how corners turn: round and 1, or squircle and 1.8 where the
browser draws squircles. Circles are `50%`.

### Size and space

Everything a finger presses comes from `--control`, 44.

| Token | For |
|---|---|
| `--control` | 44: the least a finger presses. |
| `--frame` | 4: the frame round a floating instrument. |
| `--module` | A floating instrument's height, a control in its frame. |
| `--disc` | 40: a disc drawn in a control. |
| `--stone` | 36: Stop's white stone. |
| `--mark` | 28: Stop's edged mark on a line. |
| `--row` | 48: a row of a list or menu. |
| `--pill-side` | 16: a pill's sides. |
| `--count` | 22: a count on a part, as unread messages: evergreen, white words, `--text-count`. |
| `--edge` | 16: a screen's edge to its content. |
| `--space-under` | 12: the least room between a box and words under it. |
| `--rail-width` | 288: the list of boards. |
| `--drawer-width` | 440: the chat beside the board. |
| `--lane` | 720: the chat's column. |
| `--measure` | 31em: an answer's line, about 66 letters. |

Room (padding, margin, gap) is a step of one scale: 2px steps to 16, then 4px steps (0, 2, 4,
6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 36, 40, 48 and on). Nothing between.

Phone layouts begin under 720 wide; a few parts fold sooner (760 for a sheet at the side, 640,
520). Draw at the artboard sizes above.

### Lines

| Token | For |
|---|---|
| `--stroke-hair` | 1: a rule, a well's edge, a frame in forced colours. |
| `--stroke` | 1.5: a ring, an empty tick, a disc's edge. |
| `--stroke-firm` | 2: focus, what is chosen, a drop's edge. |

### Layers

One ordered list, lowest first; within a part, 0, 1, 2 or -1.

| Token | For |
|---|---|
| `--layer-talk-marks` | 320: marks a talk leaves on the drawing. |
| `--layer-lasso` | 325: the lasso. |
| `--layer-on-drawing` | 330: what lies on the drawing: scripts, a line found, talk threads. |
| `--layer-sketch` | 335: a living sketch's marks and its controls, over what lies on the drawing. |
| `--layer-agent-marks` | 340: agents' marks. |
| `--layer-talk-strip` | 390: the talk strip. |
| `--layer-tools` | 400: tools over the drawing, a floating notice, the undo log. |
| `--layer-headline` | 500: the board's top row, and a guest's pill in it. |
| `--layer-scrim` | 590: the shade under the rail. |
| `--layer-rail` | 600: the rail, the guest's bar. |
| `--layer-drawer` | 650: the chat beside the board. |
| `--layer-corner` | 700: the corner's controls. |
| `--layer-pages` | 900: the pages, over all. |

### Lift

| Token | For |
|---|---|
| `--lift` | A panel or menu opened over the drawing. A menu in a list is edged by a rule inside it instead: the list cuts a shadow off. |
| `--lift-near` | What is always there, standing on the page: a card, a marker. |
| `--lift-low` | The least lift: a badge, a switch's knob, Stop's stone. |

No other shadow. A shadow with no blur may draw a line or a ring: a disc's cut, a drawer's edge.

### Motion

| Token | For |
|---|---|
| `--quick` | 160ms: an answer to a touch. |
| `--standard` | 220ms: a change of place. |
| `--open` | 280ms: an opening, which travels furthest. |
| `--ease` | What arrives settles into place. |
| `--ease-away` | What leaves gathers speed. |
| `--ease-detent` | A dial settles on a level: a touch past, then back. |
| `--pulse` | 1.6s: one breath of what waits or listens. |
| `--breathe` | The ease of a breath. |
| `--spin` | 0.9s: one turn of what loads. |
| `--linger` | 1.6s: a mark that shows where, then fades. |
| `--tick` | 1s: a clock's tick, as a code running out. |

The first three are 0ms where the reader asks for stillness, and `motion.tsx` reads the same.
The creatures and the plant keep their own time (`cast.css`, `rail_plant.css`).

## Parts

Use these; do not rebuild them. Each is in `src/client`.

### Button (`button.tsx`)

Every button is `<Button kind>` or `<ButtonLink kind>`; `buttons.css` alone gives it size,
shape, type and resting colour (`buttons.test.ts` holds it).

| Kind | Looks | For |
|---|---|---|
| `main` | A green word, underlined | The one to take on a sheet. One per sheet. |
| `firm` | A word on green, corners turned a little | The one deed a screen waits on, as letting a guest in. |
| `action` | A green word | Anything else to do. |
| `quiet` | A grey word | Leave, go elsewhere, fold; Done where the deed is elsewhere. |
| `danger` | A rose word | What cannot be undone. Asks once. |
| `pill` | A word on green | A word that never changes. Never a name or a count: they grow. |
| `pill-quiet` | A word on the blotter | The same, quieter. |
| `icon` | 44 round | An icon alone. It carries an `aria-label`. |
| `disc` | An icon on a stone of 40 | An icon in a top row: the way back, the chat's agents. |
| `close` | A grey cross | Closes a sheet. |
| `send` | The green disc | Sends. Only that. |
| `stop` | The white stone | Ends what an agent does. |
| `stop-edged` | Its mark on a line | Stop, where there is no room for the stone. |
| `play-edged` | A green triangle edged in green | Play on a line, where Stop will stand while it runs: a workflow's row. |
| `row` | A line of 48 | A row of a list or menu. |

A sheet ends with `.sheet-foot`: the one to take on the right, a quiet or danger word on its
left. Done is main where closing is the deed; where the deed stands elsewhere on the sheet, as
the invite's Copy link, Done is quiet. Where danger is the sheet's one deed, as
`ConfirmDelete`'s Delete, it stands on the right, where main would.

### Settings rows (`settings_parts.tsx`)

`Section` (a named group), `OpenRow` (opens a page: name, value, chevron), `SaidRow` (says what
something is), `Choices` (one of a few: the chosen has the tick), `SwitchRow` (on or off is a
switch, never a tick), `SettingsFrame` (a page with its way back), `KeptField` (words kept as
typed, with a tick).

### Sheets

- **A sheet in the middle** (`<dialog className="rail__confirm">`): centred on an iPad, from the
  foot on a phone. Its title is the name of what it is about. One thing per sheet.
  Examples: `BoardPrompt`, `BoardPacks`, `InviteSheet`.
- **`BottomSheet`** (`bottom_sheet.tsx`): one choice made in the chat, rising from its foot. On
  Home it holds an ask (`AskSheet`) or a to-do (`TodoDetailSheet`), and from 760 wide it stands
  at the side.
- **`ConfirmDelete`** (`confirm_delete.tsx`): the one way a danger word asks once, by name:
  deleting, forgetting a device, ending a room or an agent, removing a guest. Cancel has the
  focus. Over another dialog it stands beside it, not in it.

### Cards on Home

Home's cards are the one card allowed off the canvas: a place to go (Carry on, Now), on
`--sheet`, `--lift-near`, `--corner-2xl`. Nowhere else is a thing boxed.

### Tabs (`todo_view.tsx`)

Words on a line, the chosen one in ink over a firm green line; the others lead.

### Menu under a row (`board_actions.tsx`)

Opened by a hold, a right-click or Shift+F10, in the list under its row. Each item is an icon
and one word, the word the sheet it opens is called by: Rename, Prompt, Packs, Invite, Delete.
A board offers its own items with `use_board_menu` (`board_menu.ts`), and each must carry an
icon.

### Model and thinking (chat_agents.tsx)

Under each agent’s name, keep the model and thinking level on one line. Both quiet buttons
have 44-point targets. Align the level chevrons beside the start arrows. Below 25rem of row
width, omit the repeated agent mark. Below 21rem, show just the level and keep Thinking in
its spoken name. A model without levels gets the full line.

The open button turns green and its chevron points up. Only one list unfolds at a time.
Use model rows with a tick, a label and a small hint. On opening the picker or changing
model, select Medium when offered, otherwise Auto for the model’s usual level. For Gemini
show the family name once, such as Neon. Each level selects a specific variant, so omit
Auto and use the first available level if Medium is missing. The send arrow starts the
agent with both choices.

### Thinking tuner (`thinking_dial.tsx`)

On the sheet an agent's held name brings up, over End: a tuner the width of the sheet, a
pill on blotter like a radio's dial window. A gauge of fine ticks with each level's name
over its own tall tick runs under a fixed green needle with a round head. Drag right to
tune up, left to tune down; the gauge follows the finger and a soft click sounds at each
level passed. Let go, it settles on the nearest with `--ease-detent`. A tap changes
nothing. The level at the needle is ink, the rest lead and faint; Persistent is the last
stop, an ∞ mark. A level chosen takes effect from the next message; until then the needle
is pale. Nothing of it stands in the chat's head row.

### Table in an answer (`chat_message.tsx`)

A Markdown table an agent writes. No box, fill, stripe or ornament: column names in lead over
one `--ink-quiet` line, a `--rule` between rows, the first column strong, the agent's words at
`--text-agent`. Wider than the thread, it swipes sideways by itself, cut hard at the edge.

### Smaller parts

- **Icons** (`icons.tsx`): Phosphor at its regular weight, imported one by one, beside a few
  drawn icons of 1.75 stroke. 20 in a row or menu; 14 for a caret or tick in a line; 22 for a
  device.
- **Discs**: `AgentDisc` (an agent, in its colour), `PersonDisc` (a guest, slate; the owner,
  moss). An agent's disc carries its status at its corner, hanging a little outside the disc.
  An agent wears one disc everywhere: its creature and colour go by its place among its
  board's agents, in the chat, on the canvas and on Home (`Disc` in `home_work.tsx`).
- **Motion** (`motion.tsx`): `Fold` (opens in place), `Presence` (comes and goes), `Grow`.
- **`QrCode`** (`qr_code.tsx`): ink squares and green finders on white, for a camera; the
  invite frames it in green crop marks.
- **A count** (unread, news): `--count` tall, on evergreen, white words. One size everywhere.
- **Notice** (`notice.tsx`): a line that says what happened, gone after four seconds.

## Patterns

- **A list**: a column of rows, 48 tall or more, no boxes, no dividers between rows. A row is an
  optional icon in lead, a name in ink, an optional value in lead at the right, and a chevron
  where it opens something or a green tick where it is chosen. A row whose trailing control is
  an action, as Play, opens with no chevron: all of it but the action opens, its edges too.
  Under the pointer, a wash.
- **Boards and projects**: what a project holds stands one step in from the project's name, a
  board as much as a project inside it. A new board or project is named in a field where it will
  stand, before it is made; a board left unnamed is a Scratch pad.
- **A sheet**: one thing. A choice from a list closes on the choice, with no button. Several
  things to set end with Done (see Button).
- **A menu**: icon and one word per item, `--corner-xl`, a wash under the pointer.
- **Chosen**: one of a few has a green tick; where you are in a list of places is pale moss. Never
  a solid fill, a ring or a bold word.
- **Open**: an open or pressed stone (Chat, Pages, the agents' plus) is pale moss, its icon
  green. Rose stays for recording and what cannot be undone.
- **Empty**: says what will be here and how it comes, in one line. In a pane (the chat, To do)
  a heading and a line under it; in a section (Home, the rail) one line in small lead. An empty
  area that earns nothing is removed.
- **A field**: a well, `--blotter`, `--corner-m`, at least 44 tall.
- **Failure**: says what went wrong and what to do, in the place it went wrong.
- **Phone**: a side panel becomes a sheet from the foot; a row of controls becomes a list. Never
  shrink the iPad design.
- **A mark hung off a part** (a status at a disc's corner, a count on an icon) shows whole. The
  row or box that holds the part does not clip it: let the words in the row cut themselves
  short, not the row.

## Words

- Name things as the person would say them. A menu item and the sheet it opens share a word.
- Start an action with a verb: Copy link, Let in, End the room.
- Fewer words. No dot separators, em dashes, slashes or tics.
- A screen never says what an agent would say; agents speak in the chat.

## What holds it

| Check | Holds |
|---|---|
| `src/client/tokens.test.ts` | Colours only from the palette; corners, layers, lines, motion and room only from their scales; no shadow but the lifts and unblurred lines. |
| `src/client/type.test.ts` | Faces and sizes only from `type.css`; the serif in its places; no italics. |
| `src/client/buttons.test.ts` | Every button a `<Button kind>`, sized only by `buttons.css`. |
| `src/client/design.test.ts` | This page names every token and button kind, and none that is gone. |
| `src/client/words.test.ts` | No dot separator in anything the client or shared code says. |
| `tests/layout_faults.ts` | No screen with boxes over one another, words closer than 6px, a page that pans sideways, or a mark hung off a part cut off by what holds it. |
| The design pack's `check.mjs` | A Paper design uses only these tokens, and the Paper file's tokens are the code's. |

To change the system, change the code and this page in one commit; the tests say what is
missing. The design pack's `tokens.mjs --paper` prints the tokens for a Paper file.

### Living sketches

The drawing is the control. A first tap or drag starts its sketch and reaches the mark.
For a dense drawing, name only its entry marks in starts so the rest stays free for panning.
A transparent target covers the caption itself. Tap it to start or finish. A tap on empty
paper also finishes. A caption tap can bring the drawing closer from overview. Touching a
mark keeps the camera still. A new drawing takes over on the first gesture.
Only decisions and notices get a visible surface. Keep their actions reachable when panning.
Each control covers its mark, at least one control wide and high, with a spoken name, a keyboard
focus ring and the same action on Enter. Use a short spoken label for a change that matters,
never for every animation frame. Keep temporary paths in evergreen.

A shared move waits for Discard (quiet) or Apply move (action). Say which marks will move.
Finish that choice before switching drawings. A missing mark calls for reconnection.
A changed plan calls for another look before trying again.
