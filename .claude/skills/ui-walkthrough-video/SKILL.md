---
name: ui-walkthrough-video
description: Make short, polished walkthrough videos of an app or website (zooming camera, large smooth mouse, dark green background, matching thumbnail) from screenshots Claude takes itself, with no screen recording needed. Use when the user asks for an instruction, setup, how-to or demo video of a UI such as Claude, ChatGPT, Cursor or a WordPress admin, a video "like the ChatGPT and Claude ones", a new version of one, or a poster for one.
---

# UI walkthrough videos

You walk through the real UI, capture one still per state, describe the clicks in a storyboard, and a renderer animates it. Result: 1920x1080, 30fps, silent MP4, usually 15 to 25 seconds, plus a poster.

`SKILL` below is this file's folder, `.claude/skills/ui-walkthrough-video` in the repo root. Use its absolute path, since you work from another folder.

## 1. Set up

    SKILL/scripts/new.sh <repo root>/.video-studio

Creates the workspace or reuses it. Git ignores that folder, because raw captures can show private data and this repo is public: never commit anything from it except a finished poster. Use another folder if the user names one. Run everything after this from there. Needs ffmpeg, cwebp, node and Xcode's swift.

## 2. Plan the states

List each click and what the screen shows after it. One capture per state: start screen, each page, open menu, empty dialog, filled dialog, result. For typed text capture before and after, never each letter. Skip loading screens.

Agree with the user first only on what you cannot tell: which client, which route, where it should end. Real clicks can have real effects. Ask before any step that creates, connects, authorizes, sends or deletes something in the user's account, unless they already asked for that step. Never type a password: the user signs in.

## 3. Capture

Rules for both routes:
- **Private things stay out.** Collapse chat lists and sidebars first, use a demo account or incognito if the user has one, and type example values: `My Site`, `https://mysite.com/wp-json/mcp/mcp-adapter-default-server`, `my_username`, `abcd 1234 efgh 5678`. Never use a real key, not even to blur it later.
- Light mode, unless asked otherwise. Put the user's setting back afterwards.
- Same window size for every state. About 1450 to 1512 points wide on a Retina screen.
- If a step needs a real site to respond (OAuth, "Connected"), use the user's test site, then mask or replace its address.

**Websites: Claude in Chrome (preferred).** Works in the background and sees only its own tab. For a page of W x H (`innerWidth`, `innerHeight`), in one `browser_batch`:
1. do the click that opens the state, wait until it settles
2. `hover` at `[W-1, H-1]` and `wait` 1 second. The extension draws its own pointer, this parks it in the corner that the rounded window hides. Do not hide the pointer with scripts.
3. four `zoom` calls with `save_to_disk`, one per quarter: `[0,0,W/2,H/2]`, `[W/2,0,W,H/2]`, `[0,H/2,W/2,H]`, `[W/2,H/2,W,H]`

Then join the four saved PNGs. The result should be 2W x 2H; a plain `screenshot` is a blurry JPEG, don't use it.

    SKILL/scripts/capture.sh join captures/<name>/<state>.png TL TR BL BR

If parking the pointer closes a menu, rest it on the menu's edge or on the button that opened it, never on an item, and use `clean` below to remove it.

**Two captures per button.** A button must only light up when the video's mouse is on it, so capture each state with nothing highlighted (`menu.png`), then the button the video clicks next with the pointer on it (`menu-hover.png`). The extension's pointer shows in that one, so take the button's quarter three times with the pointer at its left, middle and right, not overlapping, and combine them:

    SKILL/scripts/capture.sh clean <quarter.png> A B C

Then `join` it with the other three quarters. In desktop apps, move the pointer off every control before the plain capture and onto the button for the second; `shot` never shows the pointer.

**Desktop apps: one window.** Ask for access through computer use and drive the app with it. Then:

    SKILL/scripts/capture.sh list ChatGPT
    SKILL/scripts/capture.sh shot <window id> captures/<name>/<state>.png [top] [bottom]

- Never use `shot` on the user's browser: it photographs whichever tab is in front, which may be theirs.
- Look at the first capture. An app covered by other windows can return an old picture; if two states look identical, bring it to the front.

View every capture before going on. A wrong or private one is cheapest to fix now.

## 4. Storyboard

Write `storyboards/<name>.json`. `SKILL/example-storyboard.json` is a complete one. All positions are 0 to 1 from the top left of the capture. Get them from the text, don't estimate:

    node scripts/find.mjs captures/<name>/menu.png "Add custom"

| Step | Fields |
| --- | --- |
| `click` | `at`, `to` (capture shown after), optional `cursor`: `hand` (default), `text`, `arrow`, and `hover` (capture with the button highlighted, shown only while the video's mouse is on it; only the button is taken from it) |
| `type` | `text`, `region` (the tight box around the typed text in the `to` capture), `to`; `paste: true` makes it appear at once |
| `scroll` | `region` (the part that scrolls), `by` (distance, 0 to 1), `to`. When a whole dialog scrolls under its own rounded or faded top edge: `radius` (its corner, as a share of the capture's width) and `inset` (height of that edge, as a share of the capture's height) |
| `wait`, `look` | `seconds`, optional `to` |

- Every step takes `label`, `hold` (seconds), `focus` ([x, y]) and `zoom`. The camera already goes to each click by itself and stays still while the next target is comfortably in view.
- Set `focus` and `zoom` once per dialog, on its centre, so it is framed whole: about 1.6 for a tall form, 1.9 for a small one. Default is 1.85.
- `browser` draws a clean browser bar with a `title` and `url` per capture. Keep addresses short: no ids or codes. Leave `browser` out for desktop apps.
- `masks`: `[{ "region": [x,y,w,h], "screens": ["home"] }]` paints over an area with the colour beside it. For text that should read differently, change it in the page before capturing instead.
- `end`: `focus`, `zoom`, `seconds`. Stay zoomed on the success message. Never zoom back out.
- `poster`: `title` (three short lines), `icon` (file in `public/brand/`), `screen`, `crop`, `cursor`.

## 5. Make it

    node scripts/make.mjs <name> --check     # seconds: layout and privacy only
    node scripts/make.mjs <name>             # about 30 seconds

It lists buttons without a `hover` capture; leave one out only if the real button doesn't change under the mouse. It stops if a plain capture already has its button highlighted, a click is out of frame, a capture is missing or has another size, or private text is readable. Private means the Mac owner's name, username and email, any email address, any long code, and every line of `private-words.txt`. Add the user's real site address, company and client names there. `--allow "text"` passes something the user has approved.

The scan cannot recognise names it was never given, or faces. Look for those yourself.

## 6. Check, then deliver

View `output/<name>-sheet.jpg` (a frame per click plus the ending), the poster, and a flow sheet:

    ffmpeg -v error -y -i output/<name>.mp4 -vf "fps=3,scale=480:-1,tile=8x8:padding=6" -frames:v 1 .cache/flow.png

- no button is highlighted before the mouse reaches it
- the mouse tip is on the button at every click, and the camera is on that button, not on whatever else changed
- dialogs are framed whole, no doubled text cursor, no real mouse in a capture
- the ending rests on the result, with the mouse gone
- nothing private anywhere

Fix, render again, look again. Then send the MP4 and poster with SendUserFile. Say that you checked still frames and did not watch it play.

Afterwards undo what you changed in the app: demo connections (ask before deleting anything you did not create), theme, sidebar, open tabs.

For the Connect screen (`plugin/admin/src/pages/Connect.jsx`): videos are hosted on wpagentconnector.com, not shipped in the plugin, and the user uploads them. Only the poster ships, as `plugin/assets/images/connect/<client>/video-poster.webp`. Give a changed poster a new filename or browsers keep showing the old one.

## Already decided

Don't bring these back: buttons highlighted with no mouse on them, zooming to things that merely changed on screen, the recorded mouse instead of the large smooth one, zooming out at the end, real names or addresses, long codes in the address bar, autoplay. Long pauses are cut.
