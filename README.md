# Screen Cat

A pixel-art cat sits on top of your desktop and quietly watches your screen. When it spots a real
bug in code you have open, it leans in and tells you about it in a speech bubble. The rest of the
time it says nothing.

It runs entirely on Google's free Gemini tier. No credit card, no subscription.

![the cat, idle](assets/cat/idle.png)

## Getting started

```bash
npm install
npm start
```

The settings window opens on first run because there is no API key yet.

### Get a free API key

1. Open [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and sign in with a Google
   account.
2. Click **Create API key** and pick or create a project. No credit card is required and the free
   tier does not expire.
3. Copy the key and paste it into the settings window, then press **Save**. The key is checked
   against Google's model list immediately, so you find out right away if it is wrong.
4. Press **Watch my screen**.

That is it. The cat wakes up and starts looking.

## How it decides when to look

The free tier allows roughly 10 to 15 requests per minute and 1,500 per day. Sending a screenshot
every second would burn a whole day's quota in under half an hour, so the work is split into two
loops:

- **Locally, every 2 seconds.** A screenshot is captured and reduced to a 64x64 grid of grayscale
  cells. Comparing that grid against the previous one gives the fraction of the screen that
  actually changed. This costs nothing but a little CPU.
- **Against the API, at most every 25 seconds.** A request goes out only when the screen changed
  past the threshold, the cooldown has elapsed, and the daily budget still has room.

```mermaid
flowchart TD
  Timer["Poll timer, every 2s"] --> Capture["Capture screen"]
  Capture --> Compare["Compare 64x64 grid<br/>against previous frame"]
  Compare --> Changed{"Enough changed?"}
  Changed -- no --> Timer
  Changed -- yes --> Limiter{"Cooldown passed and<br/>budget available?"}
  Limiter -- no --> Timer
  Limiter -- yes --> Gemini["Send one JPEG to Gemini"]
  Gemini --> Verdict{"A real bug,<br/>confidently?"}
  Verdict -- no --> Timer
  Verdict -- yes --> Bubble["The cat speaks up"]
```

At the default 25 second floor that is at most 144 checks an hour, so the default cap of 1,200
covers roughly eight hours of watching. The settings window shows this figure and updates it as you
move the sliders.

In practice the cat triggers on the moments worth looking at, like scrolling, switching files, or
switching windows. Individual keystrokes do not move the needle far enough, which is deliberate:
reviewing a half-typed line is how a companion app becomes annoying.

## Keeping it quiet

A cat that comments on everything is worse than no cat. Three things keep it restrained:

- **The prompt makes silence the default.** It has to see legible source code and point at a
  specific, checkable defect. Style preferences, half-written lines, and anything it would be
  guessing about are explicitly out of scope.
- **A confidence floor.** Gemini returns a structured verdict including its own confidence, and
  anything below the threshold, 70% by default, is discarded rather than shown.
- **Ten minute deduplication.** Findings are keyed on their text with the digits collapsed, so
  staring at the same bad line does not produce the same advice over and over, and neither does the
  same mistake appearing on a different line number.

## Using it

| Action | How |
| --- | --- |
| Pause or resume | `Ctrl` + `Shift` + `C`, the tray menu, or the cat's own menu |
| Open the controls | Click the cat |
| Open settings | Double-click the cat, or the tray menu |
| Move the cat | Drag it anywhere; the position is remembered |
| Check right now | The tray menu, or the cat's menu |
| See the whole explanation | **Tell me more** on a finding |
| Dismiss and snooze | **Not now**, or just ignore it for 15 seconds |

The cat's pose tells you what it is doing: curled up asleep when paused, sitting and bobbing when
watching, leaning forward while a check is in flight, and up on its paws with an exclamation mark
when it has something to say.

### If `Ctrl` + `Shift` + `C` is already taken

Registering a global shortcut takes that combination away from every other application, and this
one clashes with copy in Windows Terminal and with DevTools in some browsers. If that bothers you,
change `hotkey` in `settings.json` to any
[Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator), for example
`CommandOrControl+Alt+K`, and restart. The file lives in:

```
%APPDATA%\screen-cat\settings.json
```

If the shortcut cannot be registered because another app already owns it, the reason is printed to
the terminal rather than silently ignored.

## Privacy, plainly

This app takes pictures of your screen and sends them to Google. That is the deal, and it is worth
being clear about what it means.

- **Every check uploads one JPEG of your entire primary display.** Not just your editor. Whatever
  else is visible goes too.
- **Google's terms allow free-tier data to be used to improve their models.** The paid tier and
  Vertex AI do not carry that clause, but the free tier does. Pause the cat before anything
  sensitive is on screen.
- **Nothing is written to disk.** Screenshots exist in memory for the duration of one request and
  are never saved or logged.
- **Your API key is encrypted at rest** using the OS keyring through Electron's `safeStorage`. If
  the keyring is unavailable the key is still saved so the app remains usable, but it is stored in
  plain text and you are told.
- **The cat is invisible to screen capture.** The overlay sets content protection, which keeps it
  out of the screenshots the app itself takes, so it never reviews its own speech bubble or hides
  the code it is trying to read. A side effect is that it will not appear in screen shares or
  recordings either.

Pausing genuinely stops capture. The polling loop is torn down, not merely ignored.

One thing to be aware of: the cat resumes whatever state you left it in. If it was watching when you
quit, it starts watching again the next time you launch it, without asking. The tray icon and the
cat's pose always show which state it is in.

## Settings worth knowing

Everything below is adjustable in the settings window and persisted to `settings.json`.

| Setting | Default | What it does |
| --- | --- | --- |
| Model | `gemini-3.1-flash-lite` | Populated live from your key, so a renamed model does not strand you. Flash and Flash-Lite are the free-tier ones. |
| Seconds between checks | 25 | The main lever on how fast the daily budget is spent. |
| Daily check limit | 1,200 | A hard stop below the 1,500 free-tier ceiling, leaving headroom. |
| Confidence floor | 70% | Higher means a quieter cat that is more often right. |
| Screen change needed | 6% | Lower reacts to smaller edits; higher waits for bigger changes. |

Quota accounting resets at midnight Pacific time, matching Gemini's own reset, and survives
restarts. A `429` from the API triggers exponential backoff up to fifteen minutes.

## Development

```bash
npm run dev        # build and launch with renderer logs in the terminal
npm run smoke      # 112 checks, no API key or network needed
npm run typecheck  # main, preload, and renderer projects
npm run sprites    # regenerate sprites from assets/raw
```

The smoke suite covers the Gemini request shape and every error path against a stub server, the
quota and deduplication logic, the whole watch loop end to end, and both renderers driven through a
stub bridge. Nothing in it needs a real key or reaches the network.

### Layout

```
src/main/            Electron main process
  supervisor.ts        the watch loop: change detection, quota gating, filtering
  capture/             screen polling and change detection
  ai/                  Gemini client, prompt, rate limiter, deduplication
  windows/             the transparent overlay and the settings window
src/preload.ts       context-isolated bridge, bundled to a single file
src/renderer/cat/    the overlay: sprite states, speech bubble, dragging
src/renderer/settings/
tools/               sprite pipeline and the smoke suites
```

A few decisions that are easy to trip over later:

- **The preload is bundled separately** by `vite.preload.config.mts`. Electron's sandbox does not
  resolve relative `require` calls, so it has to be one self-contained file. This is why it shares
  channel constants with the main process without importing them at runtime.
- **Sprites are inlined as data URLs** into `src/renderer/sprites.generated.ts` by
  `npm run sprites`. Resolving image paths from a nested HTML entry behaves differently in the dev
  tree and in a packaged asar, and at 50KB each it is not worth the breakage.
- **`src/main/paths.ts` owns all path resolution** into `dist`, because the window modules compile
  one directory deeper than the rest of the main process.
- **The image model returns opaque PNGs.** `tools/processSprites.mjs` removes the white backdrop by
  flood-filling inwards from the border, so the cat's own cream chest and white paws survive. It is
  dependency-free, which is why the whole project installs four packages.

### Packaging

`npm run package` expects electron-builder, which is not installed by default because it is large
and unnecessary for running the app:

```bash
npm install -D electron-builder
npm run package
```

## License

MIT
