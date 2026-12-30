# Yink design system

How Yink looks, for any agent: Claude, Codex, Antigravity. The design system is the Paper file
**"Yink design system"**: its page Foundations shows every token, Components holds every part of
the app as a component, Screens shows every screen at iPad wide, iPad upright, phone and Mac,
built only from those components, and Drafts holds designs being made. Each component says in
its comment what it is for and when to use it, and takes the props its code takes; one an
export draws links to it. `src/client/design_components.json` lists every component with its
Paper id and the code that draws it. Each Paper token's description names its place in
`src/client/styles.css` (`:root`) or `src/client/type.css`. This page keeps the rules, a line
per token, and the words.

Our own style comes first. Borrow structure from other systems, never their look.

## How to work with it

1. **Look first.** Photograph the screen you are changing, at iPad and phone sizes, before you
   draw (the design pack: `bun <pack>/scripts/look.mjs`). Most rejected designs were drawn from
   memory of the app.
2. **Build from the components.** In Paper, place them from `paper:components` and change them
   by their props; in code, use what each one links to. A part a design needs and the system
   lacks is added to it in the same change as its code: a component on Components, with its
   comment, its states as props, its link (`set_component_link`) and its line in
   `design_components.json`; a new token in `:root` and in Paper, with its description.
3. **Ask for tokens by name.** Never a raw colour, size of type, corner or font. A colour or
   corner the palette lacks is added to `:root` with a line here saying what it is for.
4. **Draw every size.** iPad wide 1180 by 820, upright 820 by 1180, phone 390 by 844, Mac 1440
   by 900. The phone is drawn with the iPad, never after.
5. **Check.** The tests below; the design pack's `scripts/check.mjs` on the design, on the
   file's tokens (`check.mjs --tokens`) and on its components (`check.mjs --components`);
   then a fresh reviewer for taste (the pack's `reviewer.md`).
6. **Leave the file as you found it, or better.** Draw on its Drafts page, never a page of your
   own: an agent cannot delete a page. When the person has chosen, fold what is new into
   Foundations, Components and Screens, and delete your drafts. No scratch artboards, no loose
   layers, no copies of a part.

## What this person wants, always

- **A herbarium.** A quiet page of squared paper; instruments are smooth stones resting on it,
  softly lifted, with no outlines. One evergreen says what is the person's or chosen. Rosehip is
  a live recording, or a press that cannot be undone.
- **The canvas is the point.** Controls never cover the drawing.
- **Lines, not boxes.** No boxed cards round things. A list is lines. Space separates before a
  rule does, and rules are rare.
- **Fewer fills and pills.** An action is a word, green where it is the one to take. A chosen
  row has a tick or pale moss, never a solid fill.
- **Plain words.** A label says what the thing is, in words said aloud. No dot separators,
  typed or drawn (space sets a row of words apart), no dashes joining clauses, no slashes.
- **No decoration by blur.** No glow, soft shadow or fade for its own sake. A hard cut sideways;
  a fade only where more waits.
- **A finger.** Every target is 44 points. An icon-only control has a spoken name.
- **Corners turn a little.** Never round, but for discs, pills and badges.
- **Real content.** A believable name, one very long title, an empty state, and the failure.

## Tokens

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

Green for the one action to take, lead for labels, ink for words. Never a second accent for
headings, a colour picked by eye, `white` or `#fff` where `--white` or `--sheet` means it, a mix
that is already a token (`--rule` is ink at 12%), or words on evergreen in `--sheet`.

### Type

The font says who is speaking. Only `type.css` names a face or a size; everything else asks for a
role, `font: var(--text-body)`, and may change only its weight (400, 600, 700) or line height.
Sizes are in rem, so the reader's text size scales them.

| Role | Face | For |
|---|---|---|
| `--text-title` | Figtree 700, 28/34 | A page's name. |
| `--text-heading` | Figtree 600, 20/26 | A section, a sheet's title. |
| `--text-waits` | Newsreader 400, 19/26 | What waits on the person, three kinds of line only: an answer to check or an agent asking first, an agent's question, a board's About line. |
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

One scale. Every step but the hair turns with `--turn` (a squircle needs a longer radius to look
as soft); `--corner` is round, or squircle where the browser draws one. Circles are `50%`.
A part that takes a step takes its shape too, `corner-shape: var(--corner)`: the longer radius
without it is a corner far too round. A pill, `--round`, stays round.

| Token | Value | For |
|---|---|---|
| `--corner-hair` | 2 | The round end of a bar, a grabber, a focus ring. |
| `--corner-2xs` | 6 | Code in words, a slip's tail corner. |
| `--corner-xs` | 8 | A firm button, Stop's edged mark, a small field. |
| `--corner-s` | 10 | Stop's stone, a thumbnail, the invite sheet, the guest bar. |
| `--corner-m` | 12 | A field, a video on the canvas, a chip. |
| `--corner-l` | 14 | A row, the place you are in the list, a take's thumb. |
| `--corner-xl` | 16 | A sheet in the middle, every menu, every notice, a picture in the viewer. |
| `--corner-2xl` | 20 | The person's slip, a tile, an agent's marks. |
| `--corner-3xl` | 22 | A take, a talk card, a draft, the chat's tray. |
| `--corner-card` | 26 | A card on the canvas, the chat's card, the views' list. |
| `--corner-sheet` | 28 | A sheet's top corners, risen from the foot. |
| `--round` | full | A pill, a disc, a count, a stone that stands alone. |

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
| `--count` | 22: a count on a part, as unread messages. |
| `--edge` | 16: a screen's edge to its content. |
| `--space-under` | 12: the least room between a box and words under it. |
| `--rail-width` | 288: the list of boards. |
| `--drawer-width` | 440: the chat beside the board. |
| `--lane` | 720: the chat's column. |
| `--measure` | 31em: an answer's line, about 66 letters. |

Room (padding, margin, gap) is a step of one scale: 2px steps to 16, then 4px steps (0, 2, 4,
6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 36, 40, 48 and on). Nothing between. Phone layouts begin
under 720 wide; a few parts fold sooner (760 for a sheet at the side, 640, 520).

The room at an edge belongs to the outermost part on it. A part held by another stands on its
holder's edges and adds none of its own: a chat in a sheet lines up with the sheet's title
(bottom_sheet.css), where beside the board it keeps its own room.

### Lines

| Token | For |
|---|---|
| `--stroke-hair` | 1: a rule, a well's edge, a frame in forced colours. |
| `--stroke` | 1.5: a ring, an empty tick, a disc's edge. |
| `--stroke-firm` | 2: focus, what is chosen, a drop's edge. |

Paper takes no token for a border's width: a component writes the px these name.

### Layers

One ordered list, lowest first; within a part, 0, 1, 2 or -1.

| Token | For |
|---|---|
| `--layer-talk-marks` | 320: marks a talk leaves on the drawing. |
| `--layer-lasso` | 325: the lasso. |
| `--layer-on-drawing` | 330: what lies on the drawing: scripts, a line found, talk threads. |
| `--layer-sketch` | 335: a living sketch's marks and its controls. |
| `--layer-agent-marks` | 340: agents' marks. |
| `--layer-talk-strip` | 390: the talk strip. |
| `--layer-tools` | 400: tools over the drawing, a floating notice, the undo log. |
| `--layer-board-home` | 450: the board's home, over the drawing and its tools, under the top row. |
| `--layer-headline` | 500: the board's top row, and a guest's pill in it. |
| `--layer-scrim` | 590: the shade under the rail. |
| `--layer-rail` | 600: the rail, the guest's bar. |
| `--layer-drawer` | 650: the chat beside the board. |
| `--layer-corner` | 700: the corner's controls. |
| `--layer-pages` | 900: the pages, over all. |

### Lift

| Token | For |
|---|---|
| `--lift` | A panel or menu opened over the drawing. A menu in a list is edged by a rule instead. |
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
The creatures keep their own time (`cast.css`). What is drawn moving, rather than coming or
going, keeps its own motions too: the creatures, the lasso's trail, the wash over a place, a
living sketch, the talk strip under a held pen, the strokes of a board's tally as they draw,
and a place in an answer reached with the keys, which hops as a sprout swipes under it; and a
line swiped to be checked, or the microphone flicked to record, which spring with the finger's
speed, as a camera is moved.

Everything moves by five rules, so that the same kind of change looks the same everywhere:

1. **A panel comes in from its edge and goes back to it.** A side panel, a sheet from the foot,
   the chat beside the board and the list of boards slide the whole way in at `--open` with
   `--ease`, and out at `--standard` with `--ease-away` (`from-right`/`to-right`,
   `from-foot`/`to-foot`, `from-left`/`to-left`); a shade fades with them
   (`fade-in`/`fade-out`). A dialog is a sheet: from the foot on a phone, popped in at the
   centre elsewhere. What opens from a control (a menu, a list, a notice) pops at `--quick`
   (`pop-in`/`pop-out`); what covers the whole screen (a picture or video, the pages on a
   phone) fades in and out whole. Each leaves through `Presence` or `use_presence`, as it
   came: nothing vanishes in a frame.
2. **Turned in place, the place stands.** Turned to another of what it shows (another chat,
   tab, page, item, or another sheet of the same panel), what it holds rises in (`use_turn`,
   `rise_in`; `turned` on `BottomSheet`); the panel or page holding it does not come in again,
   and is never empty between the two.
3. **Room for a panel is taken once it is in, and given back as it goes.** What a panel stands
   beside (the page, the drawing) keeps still while the panel moves: it gives up its room when
   the panel has come in, and takes it back at once as the panel starts to go, under it.
   Pages are the exception: Home, a project's page, a board's home and Settings lie behind the
   chat and a side panel at their full width, and give up no room, so no line wraps anew.
   Only the list of boards takes room from them, and folded away or brought back by hand, the page glides with it at `--standard`.
4. **What appears among other things folds open, and lists glide.** A row, a picker or a line
   that comes or goes among others opens and closes with `Fold`; a region whose words change
   glides to its height with `Grow`; rows that change place glide there with `reflow`. Nothing
   pushes what is beside it in a frame.
5. **One clock.** Only the tokens above, with the shared motions in `styles.css`; in code,
   `motion_ms`, `motion_ease` and `motion_curve` (for what moves a frame at a time, as the
   camera), which also keep still where the reader asks for stillness. No part has a motion, a
   timing or a stillness check of its own; `tokens.test.ts` holds every sheet and script to it.

## Parts

Every part is a component on the Paper file's Components page; its comment is its description,
its props its states. `src/client/design_components.json` names, for each, its Paper id and the
export or class in `src/client` that draws it. Use them; do not rebuild them.

Every button is `<Button kind>` or `<ButtonLink kind>`, and `buttons.css` alone gives it size,
shape, type and resting colour. Its kinds:

| Kind | For |
|---|---|
| `main` | The one to take on a sheet. One per sheet. |
| `firm` | The one deed a screen waits on, as letting a guest in. |
| `action` | Anything else to do. |
| `quiet` | Leave, go elsewhere, fold; Done where the deed is elsewhere. |
| `danger` | What cannot be undone. Asks once. |
| `pill` | A word that never changes. Never a name or a count: they grow. |
| `pill-quiet` | The same, quieter. |
| `yes` | A thumb: yes to what an agent asks. Full on pale moss once said. |
| `no` | A grey thumb down: no to it. Full in ink on the blotter once said. |
| `icon` | An icon alone, with an `aria-label`. |
| `disc` | An icon in a top row: the way back, the chat's agents. |
| `close` | Closes a sheet. |
| `send` | Sends. Only that. |
| `stop` | Ends what an agent does. |
| `stop-edged` | Stop, where there is no room for the stone. |
| `play-edged` | Play on a line, where Stop will stand while it runs. |
| `row` | A row of a list or menu. |
| `word` | Green underlined words in a sentence, pressed; they wrap and space as the sentence does: the When sheet's days, time, first day and how it stops; an answer's places, linked on its words, each with its pin's number; reached with the keys, a place hops and settles askew on a pale sprout swipe, in place of the ring. |
| `day` | A day of the week to paint; painted, pale moss, a run of days one stroke. |
| `date` | A day of a month on a disc, to choose; chosen, pale moss. |

Not drawn as components: motion (`Fold`, `Presence`, `Grow` in `motion.tsx`), and a board's own
menu items, which it offers with `use_board_menu` (`board_menu.ts`), each with an icon.

## Patterns

- **A list**: a column of rows, 48 tall or more, no boxes, no dividers between rows. A row is an
  optional icon in lead, a name in ink, an optional value in lead at the right, and a chevron
  where it opens something or a green tick where it is chosen. A row whose trailing control is
  an action, as Play, opens with no chevron: all of it but the action opens. Under the pointer,
  a wash.
- **Boards and projects**: what a project holds stands one step in from the project's name. A
  new board or project is named in a field where it will stand, before it is made; a board left
  unnamed is a Scratch pad.
- **Home and project overviews** share `HomeOverview` for recent pages, waiting answers
  and agents at work. A project shows only its boards, including nested projects, with the
  board list below. Only Home advances the last visit across all boards.
- **A board's home** (`BoardHome`): the board's name in the top row opens it, over the drawing
  on the vellum, and shuts it again, as Escape does; the chat steps aside while it is open. On an
  iPad two columns: the name, About, Waiting for you, At work, and the two newest files with All
  N files on the left; Pages, with New folder and New page discs, on the right. On a phone one
  column: name, About, Waiting, Pages, At work, Files. A page touched turns to the front and the
  home goes; a line or an agent opens the chat on its page.
- **Folders of pages** (`PageFolder`, `PageRow`): a board's pages are filed as boards are in
  projects, one level deep, with the same caret, tally, count and gestures: held to move, held
  and let go for Rename and Delete. A page is a board's row; the page in front is pale moss.
  Pages in no folder stand under the folders with no heading. Deleting a folder deletes no page.
  The folders are the board's, kept with its document, the same on every screen.
- **A board's tally** (`RailMark`): right after a board's name in the list, and a folded
  project's, summed over its boards, a short slanted stroke for each thing waiting, in the order
  it came: an answer not yet read in evergreen, a question an agent waits on the person to
  answer in amber. Every fifth is tied across the four before it. Past ten, their number in
  `--text-label`, amber while a question waits, else evergreen. While an agent works, one sprout
  stroke follows: its nib lands, it draws itself, fades and draws again, a `--pulse` apart, and
  the answer takes its place in evergreen; a question draws itself in once and then stays
  still. Still for a reader who asked for stillness. The name cuts itself short for it; it never
  shrinks. Nothing on the row turns bold: the tally alone says something is new. Its words are
  the row's: agent working, 2 questions, 3 new answers.
- **A waiting line** (`WaitLine`): a line of a list that waits on the person, with no stroke or
  bar beside it: the words say the kind (asks, answered), questions come first, and one opened
  here turns to lead. The words never turn bold. An answer swipes right to be checked, as iOS
  does it (`swipe_check.ts`): a round evergreen action grows in the gap and its tick draws; past
  the line it rides the edge; let go, the line is thrown, folds, and "Checked … Undo" stands for
  five seconds. A question only gives. A tap still opens the ask's sheet.
- **An agent's questions** (`YesWaiting`, `YesTold`): the last lines of its answer, in
  `--text-waits`, each with a thumb down and a green thumb up at its right, up outermost. A
  question with choices has its words to press in their place. One question alone is sent as it is
  pressed; several wait for the green Send disc under the thumbs, with **Yes to all** across from
  it. Said, the thumb is full on pale moss, or in ink on the blotter for no, and the time stands
  under it, with no slip of the person's. On Home a line with one yes or no question has the thumb
  up at its end.
- **A question left behind** (`QuestionWaiting`): once anything follows an agent's question in the
  chat, the question stands over the message field on moss, with its thumbs, or **Answer** where it
  needs more than one. Its words lead back to it. It goes only when the person writes to that
  agent, never for what agents say to each other. Asked inside a reply to another agent, that
  reply stands open until then. Home lists it before the agent's later answers.
- **An agent at work** (`AgentLine`): a quiet line with the time since its last step. One with no
  step for a quarter of an hour (`agent_pace`) comes first and says, in ink, that it may be stuck.
- **A live plot** (`PlotWidget`, on the canvas): its heading names what is measured, with its
  unit, and the line under it says how to read it; neither counts on the reader knowing more. Few
  columns bear their values, of many the tallest does. Ink, stone and one evergreen carry the marks; rosehip marks trouble alone. No look
  tells marks apart by colour only: lines are named at their ends, dots are filled or hollow.
  Words stay in ink and lead, on faint level rules with no box or frame. A mouse at rest or a
  tap reads the nearest mark; a drag still moves the paper. A dashboard opens on its home view,
  which fits one screen and answers what to do next; the rest is a word away in its bar.
- **A visual in an answer** (`VisualBlock`): parts an agent composes where seeing beats reading:
  figures, a meter, steps, a table, a chart, a drawing, and a choice between them. It stands
  straight in the answer with no box or fill, its parts 24 apart. A chart is the canvas's own
  plot; of a few columns each keeps its name, in two lines where one is too narrow. A drawing
  stretches to the answer's width while its words keep their size. A choice changes that screen
  alone. One that does not read shows as code.
- **A visual an agent builds** (`chat_builds`): boxes, a grid, words by role, icons, rules and
  pictures, laid out as the question needs. Yink gives them their look and the agent none of its
  own: a ground is a well or a tone's wash, never an outline. Something to choose is a well that
  turns pale moss with a tick; every control says what it is of. What is set is kept on that device
  and tells nobody. Only a question reaches the agent, in the serif of whatever waits on a person:
  thumbs for a yes or no, or a send with the very words it would say above or beside it, in the
  person's own face, or what is still to be set. One press answers the visual, and what was said
  then stands there in evergreen. A half-written one grows by its whole parts. A picture or drawing
  of a piece of the canvas is pressed whole to go there, the canvas's mark in lead under its end.
- **Dials** (`DialsWidget`, on the canvas): what is left or in use, a figure inside three quarters of
  a ring. A few whole things, such as machines, are steps of the ring. A bound stone is a
  flat cell with square corners, as every panel of a dashboard is: no pill, no lift. The one where
  work goes on now wears the sprout's ring, the chosen one an ink line.
- **Work going on** (`TrackWidget`, `CodeWidget`, `LeafWidget`, on the canvas): one step moves, the
  one being done, in the sprout's green with a clock beside it; a step done is evergreen, one that
  failed is rosehip. A file is a leaf, line 1 at the stem: a vein is a large function, a hole a
  place a claim points at, a stitched hole a fix. The beetle walks while the file is read and sits
  by the hole after that. It never points at a line the data does not name.
- **A block from a newer Yink** (`WidgetNewer`, on the canvas): an app too old to draw it says
  "Reopen Yink to see this", in lead at body size, where the block would be. Never a blank.
- **A sheet**: one thing. A choice from a list closes on the choice, with no button. Several
  things to set end with Done.
- **Chosen**: one of a few has a green tick; where you are in a list of places is pale moss.
  Never a solid fill, a ring or a bold word.
- **Open**: an open or pressed stone (Chat, Pages, the agents' plus) is pale moss, its icon
  green. Rose stays for recording and what cannot be undone.
- **Empty**: says what will be here and how it comes, in one line. In a pane a heading and a
  line under it; in a section one line in small lead. An empty area that earns nothing goes.
- **A field**: a well, `--blotter`, `--corner-m`, at least 44 tall. A name typed where it stands
  keeps its place, face and weight, and what is beside it: in a list the row is its well; under
  a page's picture it has no box, only a green rule.
- **Failure**: says what went wrong and what to do, in the place it went wrong.
- **Phone**: a side panel becomes a sheet from the foot; a row of controls becomes a list. Never
  shrink the iPad design.
- **A mark hung off a part** (a status at a disc's corner, a count on an icon) shows whole: the
  words in its row cut themselves short, not the row.
- **Living sketches**: the drawing is the control. A first tap or drag starts its sketch and
  reaches the mark; a dense drawing names only its entry marks, so the rest still pans. Tapping
  the caption starts or finishes it, as does a tap on empty paper. Touching a mark keeps the
  camera still. Only decisions and notices get a surface, reachable while panning. Each control
  covers its mark, a control wide and high, with a spoken name, a focus ring and the same action
  on Enter. Temporary paths are evergreen. A shared move waits for Discard (quiet) or Apply move
  (action) and says which marks will move.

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
| `src/client/design.test.ts` | This page names every token and button kind and none that is gone; every component in `design_components.json` names code that still draws it. |
| `src/client/words.test.ts` | No dot separator in anything the client or shared code says. |
| `tests/layout_faults.ts` | No screen with boxes over one another, words closer than 6px, a page that pans sideways, or a hung mark cut off. |
| The design pack's `check.mjs` | A Paper design uses only these tokens; the Paper file's tokens are the code's (`check.mjs --tokens`); its components and their links are the manifest's (`check.mjs --components`). |

To change the system, change the code, its component, the manifest and this page together; the
tests and the checks say what is missing. The design pack's `tokens.mjs --paper` prints the
tokens for a Paper file.

## Live components

An agent places the component on request. Its controls belong on the component.
A LiveComponent uses the board's existing rectangle, file label and actions. Its header is one
`--module` tall on `--sheet`. The file name uses `--text-label` and gives way to the controls.
Import uses the icon button, Code and Done use quiet words, and Play and Stop share a spot with
their edged buttons. Interact hands input to a running preview. Source uses `--text-code`.
The title and source travel with the board. Play is local and always explicit. Done releases
input while keeping the preview alive. Stop shows a local still of the first frame if available.
A source change or leaving the page ends the run.
