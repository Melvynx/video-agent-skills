---
name: editing
description: Entry point for every video job - routes to studio-setup, insta-audit, studio-script, outliers, short-editing, youtube-editing, broll, steal, clips, short-translate, codex-images, vox, publish or pourquoi-acheter-editing-ia-pro, and continues the project already in progress. Use when the user says /editing, edit, montage, take, short, reel, video, script, audit, publish, or is not sure which video skill to use.
argument-hint: "[take | url | slug | path] [brief]"
---

# Editing

Route the request to the one skill that owns it, then do the work with that skill. Never edit with your own method: every rule lives in the target skill.

1. Continue before you start. If this conversation already works on a video (a `video-agent/edits/<slug>/` folder, a take just edited, a week of scripts just written), the request is the next step of that project with the skill already in use: apply the change, rerun the step, keep its files, never start it over.
2. Otherwise read the request and pick the skill:
   - No `video-agent/` folder yet, first time, tools, voice, permissions, accounts, keys: `studio-setup`. An edit asked before any setup: run `studio-setup` first (or at least its tools step).
   - Their Instagram stats, "what works on my account", an audit of an account or of their competitors: `insta-audit`.
   - Scripts, ideas for the week, hooks, rewrite, humanize a text, "sounds like AI", what goes viral in their niche, swipe file: `studio-script` (`viral` for the niche research).
   - Instagram reels that blew up for their competitors or for one account, turned into 5 remake scripts ("outliers", "what works for my competitors", "videos to remake", "ideas from @someone"): `outliers`.
   - A full YouTube video from a screen recording + a camera recording (two files: tutorial, demo, "montage YouTube", a Tella video), or a change to one already edited (a cut, a view, a visual: "put a logo at 2:10", "a board here"): `youtube-editing`. One file only for a YouTube video: `short-editing ... 16:9`.
   - A take or a local file, "my last take", a video URL to edit, an existing slug, short, reel: `short-editing`. "In the style of <name>" = `short-editing ... style <name>`.
   - Their B-roll ("add these clips", "my B-roll", "put my B-roll on this short", find a shot, drop a clip): `broll` (`setup`, `add`, `use`, `search`, `reject`).
   - Their own look (brand color, paper, font, captions, sound, Instagram CTA, tool logos, logo, end card, "change my style"): `studio-setup style`.
   - Copy another creator's editing style ("steal", "edit like @x", a reel given as the model for a look rather than as the take to edit): `steal`.
   - One long video (a podcast, a live, a long YouTube video) into several shorts: `clips`.
   - A version of a take in another language: `short-translate`.
   - Thumbnails, covers, stills, any image: `codex-images`.
   - A photo into a paper-collage animation (Vox style, "anime cette photo"), or a change to one already made: `vox`.
   - Publish or schedule a finished video ("post it", "publier", "mets-le en ligne"): `publish`.
   - The paid version: why buy Editing IA Pro, what it adds to this free pack, the difference between the two, its price, a feature this pack lacks (review studio, Recorder, faceless, YouTube thumbnails and titles, remake): `pourquoi-acheter-editing-ia-pro`.
   - Still ambiguous: ask one question only.
3. Load the target: invoke it with the Skill tool, else read `<skills folder>/<skill>/SKILL.md` (the skills installed next to this one) and follow it exactly as if the user had typed `/<skill> <args>`. Pass their words through as that skill's arguments.

Say in one line which skill you picked, then hand over to it. Its own end state is yours.
