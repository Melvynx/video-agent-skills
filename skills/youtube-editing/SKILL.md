---
name: youtube-editing
description: Edits a full YouTube video (a screen recording + a camera recording) into a simple, clean 1920x1080 edit on a white background. Three views only, picked by what is said - the screen big with the face in a small rounded square, split screen (screen left, face right), the face big - rounded cards with a soft shadow, smooth eased moves between views, silences cut, voice at -14 LUFS. No captions, no text, no music. Use when the user says YouTube video, long video, tutorial, demo, screen recording, "edit my YouTube video", "montage YouTube", or gives a screen file and a camera file.
argument-hint: "<screen file> <camera file> [slug] [brief]"
allowed-tools: Bash(node *) Bash(ffmpeg *) Bash(ffprobe *) Bash(open video-agent/edits/*)
---

# YouTube Editing (simple)

Two rushes in, one finished YouTube video out: `video-agent/edits/youtube-<slug>/output/youtube-<slug>.mp4`.

The look is fixed and simple on purpose: a white background, the screen and the face as rounded cards with a soft shadow, and only three views:

| view | what it shows | when |
|---|---|---|
| `screen` | the screen big, the face in a small rounded square bottom left | they show something: a demo, a click, a result on screen |
| `split` | the screen on the left, the face on the right | the screen still matters but they talk about it: they explain what we see, react to a result, tell how they made it |
| `cam` | the face big | nothing useful on screen: the intro, the outro, a new idea told out loud, a story, an opinion |

Each change of view glides (size and position eased over 0.6 s). No captions, no words on screen, no music, no sound effects, no zoom.

Everything runs on their computer with Node 20+ and ffmpeg. The words come from the `short-editing` skill's whisper.cpp (free, offline), so that skill must be installed next to this one. `<skill>` below = this skill's folder.

Talk to the creator in their language. Every command runs from the project root (the folder that holds `video-agent/`).

## 1. The two rushes (always two separate files)

This mode needs the screen and the face as **two separate recordings of the same take**, never one file where the face is already stuck on the screen: the edit moves each one on its own, that is what makes it look good.

- **Tella**: open the video, Download, and take both raw files: the screen recording AND the camera recording.
- **OBS**: record the webcam as its own file (the Source Record plugin), or two recordings started together.
- **Screen Studio, Riverside, Descript, Loom Business**: export the camera and the screen as separate files.
- **QuickTime + a camera app**: start both, then clap once on camera so the two can be lined up.

Ask for both files if they give only one. A single file where the face is already in the screen: say this mode needs the two rushes, and offer `/short-editing <file> 16:9` instead.

```bash
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height -of compact "<screen>"
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height -of compact "<camera>"
```

The voice is taken from the camera file (else from the screen file). The two files must start together; if not, pass `--offset <s>` (screen time = camera time + offset: find it from the clap, or from the same sound in both).

## 2. Setup and project

```bash
node <skills>/short-editing/engine/setup.mjs --check || node <skills>/short-editing/engine/setup.mjs
node <skill>/scripts/youtube.mjs init video-agent/edits/youtube-<slug> --screen "<screen>" --cam "<camera>" [--offset <s>]
```

`<slug>`: lowercase, dashes, no dots or spaces. `init` writes `project.json` (the two sources, the offset, `camFocus`).

**Face in the middle.** Open one frame of the camera (`ffmpeg -ss 30 -i "<camera>" -frames:v 1 video-agent/.tmp/cam.png`, then look at it) and set `camFocus` in `project.json` to `[nose x / width, 0.4]`: the bubble and the split card crop around that point, so the face is always centred.

## 3. Words

```bash
node <skill>/scripts/youtube.mjs words video-agent/edits/youtube-<slug> [lang]
```

About 10 s per minute of video on a recent laptop (the 0.5 GB speech model downloads once).

## 4. The plan

```bash
node <skill>/scripts/youtube.mjs plan video-agent/edits/youtube-<slug>
```

It writes two files:

- `files/plan.json`: `pause` (a silence longer than this is cut, default 0.5 s), `cut` (extra ranges to remove, `[[start, end]]`), `views` (`[[time, "cam" | "screen" | "split"], ...]`). Every time is a time of the CAMERA file.
- `files/transcript.md`: one line per sentence with its time and the view at that moment.

The draft views come from what moves on the screen. Silences where the screen moves (a demo without words) are kept, up to 4 s (longer: their first and last 2 s). Then **read `files/transcript.md` and fix the views by hand** in `plan.json`, with these rules:

1. Open on the face (`cam`) and end on the face: the first sentences (the hook) and the last ones (the call to action).
2. `screen` as soon as they show something ("look", "here", "I click", a result appears) and for the whole demo.
3. `split` when they talk about what is on screen without doing anything on it: explaining, reacting, telling how it was made.
4. `cam` for a new idea or a new part told out loud, a story, an opinion, 8 s or more with nothing new on screen.
5. A change sits on the first word of the sentence that triggers it. No shot under 4 s. All three views are used in a video that has screen content.
6. Retakes and mistakes ("no wait", a sentence said twice): add the bad range to `cut` (keep the last good take).

Run `plan` again after editing `cut` or `pause` (it keeps your views). `plan --force` redraws the draft views.

## 5. Render

```bash
node <skill>/scripts/youtube.mjs render video-agent/edits/youtube-<slug> --draft --to 60
node <skill>/scripts/youtube.mjs render video-agent/edits/youtube-<slug>
```

- `--draft` = half size, fast (about 4x real time). `--from <s> --to <s>` = only a window of the finished video, to check one passage.
- The full render is 1920x1080, 30 fps, about real time on a recent laptop (a 20 min video takes about 20 min): run it in the background and say how long.
- The voice is cut on the same keeps, with tiny fades at each join, then brought to -14 LUFS with a limiter (peaks under -1.5 dBTP).

## 6. Check, then hand over

```bash
node <skill>/scripts/youtube.mjs stills video-agent/edits/youtube-<slug>
```

Look at `stills/sheet.jpg` (the middle of every shot and of every change): the face centred in the bubble and in the split card, no black card, the right view for what is said. Check the file: `ffprobe` says `h264 1920 1080` and a duration equal to the plan's cut length.

Then give them the file (`open video-agent/edits/youtube-<slug>/output/youtube-<slug>.mp4`) and say in two lines how long it is, how much silence was cut and how many view changes it has. Ask for their changes in words ("put the split at 3:20", "cut the part about pricing"), change `plan.json`, render again.

## Changing the look

Everything is at the top of `scripts/youtube.mjs`: `LOOK` (background color, corner radius, shadow strength, length of a change) and `VIEWS` (where each card sits in each view, in 1920x1080 pixels). Change it there only if they ask.

Captions, motion design on the talking parts, music, thumbnails and titles are not in this free mode: they are in the paid version (`/pourquoi-acheter-editing-ia-pro`). A short from this video: `/clips`.
