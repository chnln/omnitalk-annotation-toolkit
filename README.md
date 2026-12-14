# OmniTalk Annotation Toolkit

A frontend toolkit for video clip annotation: load YouTube videos, mark time ranges, design multiple-choice questions with modality labels, and export portable JSON. A separate **Browse** view opens OmniTalk QA submission files (JSONL), checks them against the [JSONL format](JSONL_FORMAT.md), plays each question's clip, and exports an edited copy. Each participant can run it locally without renting a server or creating an account.

**[Try the browser demo](https://chnln.github.io/omnitalk-annotation-toolkit/)** · **[Source code](https://github.com/chnln/omnitalk-annotation-toolkit)**

The GitHub Pages demo supports annotation, browser storage, and JSON import/export. It has no Python backend: **video downloads and native folder selection require the local app**. Projects are not shared automatically between the demo and the local app; transfer them with JSON.

<a id="run-locally"></a>

## Install with a coding agent

Copy this prompt into your coding agent:

```text
Install and launch https://github.com/chnln/omnitalk-annotation-toolkit on my computer.

1. Clone the repository into a suitable local folder. If it already exists,
   inspect it without overwriting my changes.
2. Use uv for Python and project-local dependencies. Run uv sync from the
   repository root. Do not install packages into global or system Python.
3. For video downloads, ensure FFmpeg and ffprobe plus Node.js 22+ or Deno 2.3+
   are available on PATH. Reuse existing installations where possible.
   These external tools are not Python packages and are not installed by uv.
4. Launch uv run annotation-toolkit, verify the local server responds, and
   open http://127.0.0.1:8765. If the port is occupied, choose another with --port.
5. Tell me where the repository is and how to start and stop the app next time.
   Do not download media until I select a video and destination in the UI.
```

## Manual local installation

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) and Git, then run:

```bash
git clone https://github.com/chnln/omnitalk-annotation-toolkit.git
cd omnitalk-annotation-toolkit
uv sync
uv run annotation-toolkit
```

The app opens at **http://127.0.0.1:8765** and listens only on this computer. Keep the terminal running; press `Ctrl+C` to stop it. Python 3.11+ is supported; `.python-version` selects 3.12. `uv` manages the isolated environment and Python dependencies, including yt-dlp.

For video downloads, also install [FFmpeg](https://ffmpeg.org/download.html), including `ffprobe`, and either [Node.js 22+](https://nodejs.org/en/download) or [Deno 2.3+](https://docs.deno.com/runtime/getting_started/installation/). Restart the app after making these available on `PATH`. Annotation and JSON export work without these download tools.

```bash
uv run annotation-toolkit --no-browser
uv run annotation-toolkit --port 9000
uv run annotation-toolkit --download-dir "/absolute/path/to/output"
```

## Annotate

The player stays in view on the left. Beside it are three panels, one shown at a time: **Clip** (the clip form), **Questions** (the questions of the current clip) and **All clips** (every clip of the video). The bar above the panels names the current clip; its selector and the ‹ › buttons change it, and so does a click on a clip in the **Video library**, where the current video's clips are listed under it. When the view has less than about 900 px of width (a narrow window, or a medium one with the library open), the panels come under the player; collapsing the library gives the room back. In that one-column layout, with a video loaded and a window more than 720 px wide, the video card stays at the top while the panels scroll, as long as at least about 200 px of the panels stay in view under it. A low window, a storage warning, or a player or link message in the card can take that room; then the player scrolls away with the page.

1. Set a project name. **Annotator ID** and **Display name** are optional; they identify the author in exported JSON, not a login. Each new clip records the annotator entered when it is added, so one project can hold videos collected by several people; the **Video library** shows each video's annotator under its title. Changing these fields later does not reassign existing clips.
2. Paste a YouTube link or video ID and click **Load video**. Switch between videos in **Video library**; each keeps its clips and unfinished draft.
3. Set **Start time** and **End time**: type them, or move the player to the moment and click **Set start here** / **Set end here**, which take the player's position (see [Moving the player to an exact moment](#moving-the-player-to-an-exact-moment)). Optionally enter a **Reference ID** from your own catalog (such as `R4-C06`). Add **Note** and **Tags**, pick the clip's **Scenario category** (usually one: the dominant scenario; if none fits, leave it empty and describe the scenario in the note), then click **Add clip**. The saved clip becomes the current clip, and the form is ready for the next one. **Edit clip** above the form puts the current clip into the form.
4. Preview, edit, download or delete clips in **All clips**, which also searches notes, tags, scenarios and questions. **Download all** applies to every saved clip of the selected video, including clips hidden by search, but excludes unfinished drafts and other videos.
5. Narrow the **Video library** with the filters under its heading: title or YouTube ID, annotator (anyone who added a clip to the video), question status (has Draft questions, all questions Ready, clips without questions, or no clips yet), and scenario category (a clip with that category, or clips without one). Filters combine, only change what the sidebar shows, and are not saved in the project.
6. Use **Export JSON** to keep a backup or share annotations. **Import JSON** accepts several files at once. Each file stays a separate project: use the file selector at the top of the sidebar to switch between them, or the trash button beside it to remove one from browser storage.

| Shortcut | Action |
| --- | --- |
| `I` / `O` | Mark start / end |
| `Space` | Play / pause |
| `Ctrl+Enter` / `⌘+Enter` | Add clip or save changes |

Playback shortcuts do not activate while typing. The save shortcut works inside clip fields. `I`, `O` and the save shortcut act only while the **Clip** panel is shown; in the **Questions** panel, use the **Set start here** / **Set end here** buttons of the time span. If the YouTube player has keyboard focus, click outside it first.

### Moving the player to an exact moment

Under the video, beside play and the time, six buttons move the player from where it is:

| Button | Step | |
| --- | --- | --- |
| **−5s** / **+5s** | 5 seconds | Playback goes on as it was. |
| **−0.1s** / **+0.1s** | 0.1 second | Pauses the video first. |
| **−1f** / **+1f** | about one frame (0.04 s) | Pauses the video first. |

The YouTube player does not report a frame rate, so the frame step is a fixed 0.04 s, one frame at 25 fps. At 30 fps it sometimes skips a frame, and at 24 fps it sometimes stays on the same one. A step ends at the start or the end of the video, not at the limits of a clip. All six buttons can be reached with Tab.

To set a time exactly: play, pause near the moment, step to the exact picture, then click **Set start here** or **Set end here**. The buttons are in the **Clip** panel beside the two time fields and in the **Questions** panel under the two fields of each time span; their tooltip shows the position they would take. A click right after a step takes the stepped position, also when the player has not yet reported it.

Deleting a library video requires confirmation and removes its clips and draft from the workspace. Downloaded files, previous JSON exports, and running downloads are unaffected.

## Design questions

1. Save a clip, then open the **Questions** panel, or use a clip row's **Design QA** button in **All clips**. The panel shows the questions of the current clip. While a saved clip is being edited it is the current clip; choosing another clip ends the edit, after a question if it has unsaved changes.
2. Click **Add question**. Edit the prompt, add/remove answer options, and select the circle next to the correct answer. Each clip can contain multiple questions.
3. Under **Annotation · evidence with time spans**, add one line per piece of evidence: pick its cue (which also selects the cue and its modality under **Required modalities**), describe what is said or seen, set one or more time spans with **Set start here** / **Set end here** under the span's two fields (they take the player's position; the [step buttons](#moving-the-player-to-an-exact-moment) under the video bring it to the exact moment) or by typing original-video times, and for non-speech evidence note its function in the communication, at a more abstract level than the description. **Insert a function category…** adds one of the guideline's categories, such as *Indicates an object referent*, to edit further. **Copy as team text** produces the team document's rows, `[MM:SS.mmm–MM:SS.mmm] (label): description`, followed by the Function and Scenario Category lines, in original-video or clip time; **Copy in time_span format** gives the older `(label): … [time_span: MM:SS ~ MM:SS]` text.
   While the panel is open, the **Evidence timeline** under the player shows the question's rows over the clip, one lane per row with the row's number and the two-letter code of its modality (the codes of the Browse view). A click on a bar plays that span, a click elsewhere on the timeline moves the player there, and the line across the lanes is the player position. A bar and its row are marked together while the player is inside the span and while either is pointed at. A question with many rows scrolls inside the timeline, so the player keeps its place.
   **Required modalities**, below the rows, is filled in from them and folded to one line. Open it to select **Audio**, **Visual**, and/or **Text** and optional cues by hand, for a question that needs a label without a row. The cues follow the guideline's Modality Elements; hover a cue for its definition (for example Action vs Event vs Body Gesture). Turning off a parent modality also clears its cues. Record a short rationale if useful.
4. Questions autosave immediately as **Draft** and are included in JSON exports, even when incomplete. **Mark Ready** checks completeness; editing a Ready question returns it to Draft. Export regularly for a file backup.
5. Record the clip's subtitle status in the **Clip** panel, in the block that names the current clip. Visible subtitles do not automatically make Text a required modality. No masking or subtitle processing is performed by this field.

## Browse QA files (JSONL)

The switch at the top of the page shows **Annotate** (everything above) or **Browse**. Browse works on OmniTalk QA submission files: one multiple-choice question per line, with `video_clip_id`, `url`, `start_time`, `end_time`, `duration`, `question_id`, `scenario`, `question`, `choices` and `correct_answer`. The fields and checks are specified in **[JSONL_FORMAT.md](JSONL_FORMAT.md)** (format v1.1) and shown in Browse's **Format** tab; a small invented sample is in [`examples/omnitalk-qa-example.jsonl`](examples/omnitalk-qa-example.jsonl). This format is separate from the annotation project JSON below.

To open Browse directly, add `/browser` to the address: <https://chnln.github.io/omnitalk-annotation-toolkit/browser> on the demo, `http://127.0.0.1:8765/browser` locally (`/browse` and `?view=browse` work too).

1. Click **Import JSONL**, or drop `.jsonl` files onto the Browse view. Each file becomes its own dataset; the selector beside **Import JSONL** switches between them and the trash button removes the open one from browser storage. Lines that are not JSON objects are kept, listed with their line numbers after import, and can be fixed with **Edit line text**.
2. The list on the left searches clip IDs, question IDs, question and choice text, and filters by scenario or by problems (errors, warnings only, no problems, edited). **Hide answers** hides the correct-answer marks. The arrow at the top of the list collapses it to a narrow rail, as the sidebar of Annotate does, so the question and its video use the width; the same arrow opens it again, and the choice is remembered in this browser. The **↑** and **↓** buttons at the right of the question's heading go to the previous and next listed question, with the position (`3 / 12`) beside them.
3. The panel on the right edits every field. Problems appear under the field and in a summary for the whole file; clicking a rule in the summary filters the list. When `duration` disagrees with the times, **Set to … (end − start)** recomputes it (a `duration` that is only rounded, such as 12.35 for 12.345 s, is a warning, not an error); **Re-letter A, B, C…** fixes choice keys. A choice longer than its box wraps onto more lines; it stays one line of text in the file, and Enter finishes the edit. Text fields apply when you leave them (Tab or click elsewhere). **Undo last edit** steps back through this session's edits; **Revert line** restores the imported text of one line. Edited lines are marked.
4. **Export JSONL** downloads the open dataset through the browser. Unedited lines are written exactly as imported, so exporting an unedited file reproduces it byte for byte (a missing final newline is added). Edited lines keep the original text of unchanged fields, the key order, unknown keys and the `", "` / `": "` separators; see [how Browse writes files](JSONL_FORMAT.md#how-browse-reads-and-writes-files).

Browse never reads or writes the Annotate view's storage: its files, Drive mapping, evidence file and preferences live under their own `omnitalk.browse.*` keys, and switching views keeps unsaved work in both. Annotation shortcuts (`I`, `O`, `Space`, `?`, `⌘/Ctrl+Enter`) are off while Browse is shown, and the Annotate player pauses when you switch away.

### Playing clips in Browse

Each question can play from three sources; the choice is remembered per question. By default Browse uses a local file if one is loaded for the clip, otherwise Drive if the mapping has the clip, otherwise YouTube. A plain link to the YouTube video at `start_time` is always shown.

| Source | How | Limits |
| --- | --- | --- |
| **Drive** | Click **Drive mapping** and choose a JSON file mapping clip IDs to Drive file IDs: either `{ "Demo-001": "<file ID>", … }` or a Drive listing `[{ "title": "Demo-001.mp4", "id": "<file ID>" }, …]` (entries that are not `.mp4` files are skipped). Browse then embeds `https://drive.google.com/file/d/<file ID>/preview`. | Plays the cut clip, so 0:00 is `start_time`. Drive serves it only to a browser that is **signed in to a Google account with access to the file**, or when the file is shared with anyone who has the link. Blocking third-party cookies (Safari, Firefox strict mode, Chrome with third-party cookies off) can make the embed ask for sign-in even when you are signed in; use **Open in Drive** then. The page cannot start, seek or read the Drive player. |
| **YouTube** | Embeds the original video from `url` with `start` and `end`. | YouTube's embed takes whole seconds, so the range is rounded outward, and after seeking the end is no longer enforced. The owner must allow embedding. |
| **Local file** | Click **Local clips** (or drop video files) and choose files named `<video_clip_id>.mp4`; a single file can be assigned to the selected question. | Plays from this computer; files are not uploaded or stored and must be chosen again after a reload. |

With an evidence file loaded (below), the YouTube and local-file sources can also play single evidence spans; Drive cannot.

What was tested for Drive (November 2026): on the local app, the embed of a clip shared with anyone who has the link rendered Drive's player (poster and play button) inside the page in a Chromium-based test browser whose Google sign-in state was not checked. Playback inside the frame, files restricted to specific accounts, and browsers that block third-party cookies were not tested. Neither the local app nor the GitHub Pages demo sends a Content-Security-Policy or other header that would block the Drive or YouTube frames.

### Evidence annotations

An evidence annotation file lists, for each question, the evidence rows that answer it: a modality (such as Speech Content, Gaze or Action), a description, one or more time spans in the clip, and for non-speech rows function codes such as `F2.1 Speaker Resolution`. Its format is in **[EVIDENCE_FORMAT.md](EVIDENCE_FORMAT.md)**; [`examples/omnitalk-evidence-example.jsonl`](examples/omnitalk-evidence-example.jsonl) belongs to the QA example. Browse only shows evidence; it does not edit or export it.

1. Click **Evidence annotations** in the toolbar, or drop the file (or pick it with **Import JSONL**): a `.jsonl` file whose lines have `evidence_annotations` and no `video_clip_id` is taken as evidence, not opened as a QA file. Browse keeps one evidence file for all QA files, like the Drive mapping; importing another replaces it, and **Clear** removes it.
2. It is joined to the open QA file by `question_id`, compared exactly. The import report gives the lines read, the lines that are not valid, how many ids match the open QA file, the ids that do not, and ids that differ only in case, `-` or `_` (for example `Demo_001_Q1` against `Demo-001_Q1`; ids are never rewritten), plus the rows with problems and the spans that reach past their clip. The status beside the button shows how many questions of the open file have evidence.
3. Questions with evidence carry an **Evidence · n** badge in the list, and a filter shows those with or without evidence.
4. For the selected question, the rows appear beside the player, sorted by their first span: the row's number in the file and the two-letter code of its modality, a modality chip coloured by group (audio darker, visual lighter; an unknown name in grey), the span times in clip time (hover for the original-video times), a bar of the row's spans over the clip, the description, and the function chips (code and name). Under the player, an **Evidence timeline** shows every row in the same order, one lane per row, with the same number and code before each lane and a legend of the modalities this question uses. The codes are listed in [EVIDENCE_FORMAT.md](EVIDENCE_FORMAT.md). A span that reaches past the clip end is hatched in red and marked **Outside clip**. On wide screens the player column stays in view while the rows scroll. **Hide answers** does not hide the evidence, which often points at the answer.
5. With the **YouTube** source, click a bar or a row's ▶ to play that span: the player moves to `start_time` + the span start and pauses at the span end, to within the 50 ms the page polls at. **Loop** plays the span again; **Replay span** repeats the last one; clicking an empty part of a bar moves the player there; a playhead runs over the bars. **Play clip**, or moving the player elsewhere, cancels the stop at the span end. A span that runs past the clip end stops at the clip end, and one that starts at or after it is not played. The **Local file** source works the same way, with clip time as file time.
6. The **Drive** player cannot be started or stopped by the page: the bars and rows are still shown, and a button switches the question to YouTube (or the local file) for span playback.

## Display options in the address

Options added to the page address change what the page shows, in both views. They never change stored data, imported files or exports, and they apply only while they are in the address.

| Option | Effect |
| --- | --- |
| `?functions=off` | Function labels are left out: in **Annotate**, the function field, its category list and its help text, and the Function block of copied text; in **Browse**, the function chips and the warnings about function codes. Function text that is already stored stays in the project and in exports. |
| `?ids=off` | In **Browse**, neutral labels stand in for IDs and file names: a question is `Clip 3 · Q1` (clips numbered in file order, questions within their clip), a QA file is `QA file 1`. The two ID fields and **Edit line text** are not shown, a problem about IDs shows its rule instead of quoting the ID, and the import report gives only its outcome. Evidence, Drive and local clips are still matched by the real IDs, and the search box still finds them. |

Join several options with `&`, for example `?view=browse&functions=off`.

## Download videos locally

Use **Download video** for a full video or a selected range, a clip row’s download button for one saved clip, or **Download all** for a batch. Each request requires a destination: **Choose folder**, enter an existing absolute folder path, or explicitly select **Use default folder**. A batch chooses one folder and resolution, then queues all clips in time order.

- The default folder is `Downloads` inside the current computer account’s home directory, resolved separately on each participant’s computer. `--download-dir` overrides it.
- A full video or single clip is saved as an **MP4 file with source audio, directly in the selected folder**. **Download all** creates one new batch folder inside the selected folder and saves all clip MP4s directly inside it. Conversion and clip cutting can take extra time.
- **Resolution** defaults to a 1080p maximum. Choose **Best available**, 2160p, 1440p, 1080p, 720p, 480p, or 360p. Source availability limits actual quality; lower-resolution sources are never upscaled. Completed jobs show **Actual resolution** when valid file dimensions are available.
- The list of downloads appears under the player, whichever panel is open.
- Progress updates automatically every 1.5 seconds while jobs are active. **Refresh downloads** only checks progress; it does not restart or retry downloads. Keep the local server running until jobs finish. Restarting it clears task history, but completed files remain.

Download only content you have permission to use. The toolkit does not import login cookies or bypass access restrictions. YouTube or network restrictions can prevent playback or downloads.

## Annotation JSON schema

For generated datasets, use the **[standalone import specification](SCHEMA.md)** and the **[importable example with a complete question](examples/annotation-project-1.5.json)**. The specification includes exact field limits, enum values, source-time conversion, and a command that runs the app's actual import validator. Research catalogs and flat QA arrays require conversion before import; QA submission files in JSONL open in the Browse view instead (see [JSONL_FORMAT.md](JSONL_FORMAT.md)).

The current format is **schema `1.5`**, shared by the local app and browser edition. It describes one project containing videos, each with its saved clip annotations. The schema version is separate from the app's release version, such as `v0.3.0`. Version 1.5 adds per-clip scenario categories (`scenarios`) and aligns the evidence cues with the team guideline's Modality Elements (new `voice_characteristics`; `action_event` split into `action` and `event`, `object_scene` into `object` and `scene`); 1.4 added per-question evidence with time spans (`annotations`) and the audio cue `vocalization`; 1.3 added an optional per-clip `ref_id`. Older releases cannot import newer schemas. See [schema versions](SCHEMA.md#schema-versions) for each version's changes and how older files migrate. The English interface accepts Unicode text in names, notes, and tags.

### Project fields

| Field | Type | Meaning |
| --- | --- | --- |
| `schema_version` | string | Exports use `"1.5"`; legacy `"1.0"` to `"1.4"` files are migrated on import. |
| `project_id` | UUID string | Identifies this project. |
| `project_name` | string | User-entered project name. |
| `annotator` | object | The current annotator: contains `id` and `name`, both strings. Either may be empty (`""`); neither creates an account. New clips copy it as their own `annotator`. |
| `created_at`, `updated_at` | timestamp strings | Project creation and last recorded modification. |
| `exported_at` | timestamp string | When this file was exported. Included in exports, optional on import, and regenerated on the next export. |
| `videos` | array | All video records in the project, including videos with no saved clips. |

### Video fields (`videos[]`)

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | UUID string | Internal video record ID, distinct from the YouTube ID. |
| `source` | string | Currently always `"youtube"`. |
| `video_id` | string | YouTube's 11-character video ID. |
| `url` | string | Exported as the canonical `https://www.youtube.com/watch?v=VIDEO_ID` URL, matching `video_id`. |
| `title` | string | Video title; it can be edited in the workspace. |
| `duration_seconds` | number or `null` | Original video duration in seconds, or `null` when unknown. |
| `created_at` | timestamp string | When the video record was added to the project, not its YouTube upload date. |
| `clips` | array | Saved clip annotations for this video. |

### Clip fields (`videos[].clips[]`)

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | UUID string | Annotation record ID, preserved when editing the clip. It is not a download job ID. |
| `ref_id` | string | Optional reference ID from your own catalog, such as `R4-C06`; `""` when there is none. |
| `start_seconds`, `end_seconds` | numbers | Boundaries measured from the beginning of the **original video**, not from a downloaded clip. |
| `annotator` | object | Who created the clip: `id` and `name` strings, copied from the project annotator when the clip was added. Editing the clip keeps it. Both may be empty for an unattributed record. |
| `note` | string | Free-text observation; may be empty (`""`). |
| `tags` | array of strings | Labels such as `"conversation"`; may be empty (`[]`). |
| `scenarios` | array of strings | Scenario category IDs from the team guideline, such as `"food_dining"`; `[]` when none is chosen or none fits. See [scenario categories](SCHEMA.md#scenario-categories). |
| `created_at`, `updated_at` | timestamp strings | Clip creation and last recorded modification. These are not an edit history. |

All fields above are required for schema 1.5 on import except `exported_at`; optional user input is represented by empty strings or arrays, rather than missing fields. Project, video record, and clip UUIDs must be unique across the file. Timestamps are ISO 8601 strings and are exported in UTC (`Z`). Clip boundaries are numeric seconds rounded to milliseconds: `0 <= start_seconds < end_seconds`, with the end no later than the video duration when known. Clip duration is calculated as `end_seconds - start_seconds`; it is not a separate field. Millisecond storage does not guarantee frame-accurate playback or cutting.

### Questions (`videos[].clips[].questions[]`)

Each clip adds `subtitle_status` (`unknown`, `none`, `present`, or `masked`) and a `questions` array, which may be empty. Subtitle status is descriptive: choosing `masked` records an already-masked version; it does not alter the video.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | UUID string | Stable question ID. Q1/Q2 are display positions only. |
| `prompt` | string | Question text; may be empty in a draft. |
| `options` | array | Up to 26 objects with stable UUID `id` and string `text`. Display letters are derived from order. |
| `correct_option_id` | UUID string or `null` | References one existing option. Deleting that option clears the answer. |
| `required_modalities` | array | Any combination of `audio`, `visual`, `text`. |
| `evidence_cues` | array | Required field; use `[]` when no optional cues are selected. Each cue must belong to a selected modality; see below. |
| `annotations` | array | Evidence lines, each `{ id, cue, content, spans: [{ start_seconds, end_seconds }], function }`. Spans are original-video seconds inside the clip; several spans may describe one line. Use `[]` when there are none. See [Evidence](SCHEMA.md#evidence-videosclipsquestionsannotations). |
| `rationale` | string | Why these sources are needed; may be empty. |
| `status` | string | `draft` or `ready`; Ready means author-complete, not peer-reviewed. |
| `created_at`, `updated_at` | timestamp strings | Question creation and modification times. |

Audio cues: `speech_content`, `prosody`, `environmental_sounds`, `voice_characteristics`, `vocalization`. Visual cues: `scene`, `action`, `event`, `gesture` (Body Gesture), `facial_expression`, `gaze`, `person_appearance` (Human Appearance & State), `object` (Object & Entity). Text cues: `subtitles`, `scene_text` (Written Language, which the guideline lists with the Visual signals; it stays a Text cue so earlier files keep their modality). These describe the author's intended evidence requirements, not a verified ablation result. Question/option text itself does not count as a Text requirement.

Drafts can be incomplete. Ready requires a nonempty prompt, at least two options with no blank option among them, one correct answer, at least one modality, and content plus a time span on every evidence line. Audio-only integration (such as speech plus prosody) is valid. All question fields are required in schema 1.5. IDs must be unique across project, video, clip, question, option and evidence records. Each clip supports up to 100 questions.

Legacy schema 1.0 imports preserve existing notes and tags, add `questions: []` and `subtitle_status: "unknown"`, and export as 1.5. Notes are never automatically interpreted as questions. Schema 1.1 imports have no per-clip annotators, so each clip is attributed to the file's project `annotator`, then exported as 1.5. Schema 1.2 imports gain an empty `ref_id` on every clip; notes and tags are not parsed for one. Questions from 1.3 and earlier gain `annotations: []`. Clips from 1.4 and earlier gain `scenarios: []`, and their cues `action_event` and `object_scene` become `action` and `object`; review those, since some are really an Event or a Scene. Older app releases cannot import newer schemas; keep original exports if you need to return to an older release.

### Complete example

This example can be saved as a UTF-8 `.json` file and imported. It describes one saved clip from 10 to 14.25 seconds; the IDs and annotation text are illustrative.

```json
{
  "schema_version": "1.5",
  "project_id": "11111111-1111-4111-8111-111111111111",
  "project_name": "Conversation pilot",
  "annotator": {
    "id": "P001",
    "name": ""
  },
  "created_at": "2026-08-31T09:00:00.000Z",
  "updated_at": "2026-08-31T09:05:00.000Z",
  "exported_at": "2026-08-31T09:06:00.000Z",
  "videos": [
    {
      "id": "22222222-2222-4222-8222-222222222222",
      "source": "youtube",
      "video_id": "M7lc1UVf-VE",
      "url": "https://www.youtube.com/watch?v=M7lc1UVf-VE",
      "title": "Example video",
      "duration_seconds": null,
      "created_at": "2026-08-31T09:01:00.000Z",
      "clips": [
        {
          "id": "33333333-3333-4333-8333-333333333333",
          "ref_id": "",
          "start_seconds": 10,
          "end_seconds": 14.25,
          "annotator": {
            "id": "P001",
            "name": ""
          },
          "subtitle_status": "unknown",
          "questions": [],
          "note": "Review the opening exchange.",
          "tags": ["conversation", "pilot"],
          "scenarios": ["social_personal"],
          "created_at": "2026-08-31T09:05:00.000Z",
          "updated_at": "2026-08-31T09:05:00.000Z"
        }
      ]
    }
  ]
}
```

**What is not included:** unfinished clip-range drafts (question drafts are included), the selected video, playback position, search/sidebar preferences, video/audio files, subtitles/transcripts, download status, resolution settings, or local file paths. Downloading a video does not itself create an annotation; use **Add clip** first to record a range.

The project `annotator` is whoever is annotating now; each clip keeps its own `annotator`, so changing the project field affects only clips added afterwards. Downloaded MP4 filenames contain the YouTube ID and time range for clip downloads, but JSON does not yet provide a direct clip-ID-to-file mapping.

## Export and import annotations

### Export JSON

1. Click **Add clip** for new annotations, or save changes to an existing clip. Unfinished drafts are not exported; the app warns before continuing if any remain.
2. Click **Export JSON**. This exports **every video and every saved clip in the project**, regardless of the selected video or search filter. In contrast, **Download all** applies only to clips of the selected video.
3. Save or locate the file according to the edition:

| Edition | Where the JSON goes |
| --- | --- |
| Local app | The Python server writes a new file under `annotations/` in its configured output directory. By default this is your account's `Downloads/annotations/`; `--download-dir` changes the output root. The export dialog shows the actual saved path. The video download dialog's chosen folder does not change this export destination. |
| Browser edition (Pages) | The browser handles the file download and destination according to its settings. The app cannot confirm whether the browser saved it. |

The export dialog also offers **Download a copy** and **Copy JSON**. If the browser blocks downloads or local saving fails, copy the JSON into a plain-text file and save it with a `.json` extension in UTF-8. Confirm that you have a saved file before closing the workspace or clearing browser data.

### Import JSON

1. Click **Import JSON** and choose one or more project `.json` files, such as exports from other computers or editions. Files larger than 20 MB require confirmation before reading.
2. The app validates every file before changing anything: supported schema version, required fields/types, unique record UUIDs, matching YouTube links/IDs, timestamps, and valid clip boundaries. If any file is invalid, nothing is imported.
3. Each file is loaded as its own project and is **not merged** with the others. The first imported file opens; the rest wait in the file selector at the top of the sidebar, which appears once a file with videos is loaded. Files already loaded (same project ID) are skipped. Loading into a workspace with no videos or drafts replaces that empty workspace; otherwise the current project stays loaded.
4. Pick a file in the selector to show its **Video library**, clips, and drafts. The trash button beside the selector removes the open file (its videos, clips, and drafts) from browser storage after confirmation, including the last one; downloaded media and JSON files are unaffected.
5. Importing does not download videos automatically or affect running download jobs.

Imports currently allow up to 1,000 videos, 10,000 clips per video, 50,000 clips per project, and 50 tags per clip. Unsupported extra fields are discarded rather than preserved, so keep a separate original if another tool adds metadata. Exact validation rules, including text-length limits, are implemented in [`core.js`](src/annotation_toolkit/static/core.js).

Both editions use the same format. A participant can annotate on Pages, export JSON, and send it to a project lead who imports it into the local app to download clips. Several files can be loaded side by side, but there is no shared project synchronization.

## Data and limitations

Projects and drafts autosave to browser `localStorage`, separately for each browser, host, and port. Clearing browser data removes them. Browse's QA files, Drive mapping and evidence file use their own keys and at most about 1.5 million characters of that space, so the Annotate view keeps room; an import that does not fit is refused. All loaded files share the browser's storage quota for this site (often about 5 MB); an import that does not fit is refused and leaves the workspace unchanged. Data saved by v0.2.0 is migrated automatically on first load. Autosave is not a JSON file backup: export regularly, and avoid editing the same project in multiple tabs. Annotations are not uploaded to a project server.

YouTube playback still connects to YouTube/Google and requires internet access and an embeddable video. The [official embedded player](https://developers.google.com/youtube/iframe_api_reference) avoids the website’s comments and recommendation sidebar, but YouTube controls its branding, ads, and end recommendations. These cannot all be hidden through [player parameters](https://developers.google.com/youtube/player_parameters).

Audio-only extraction, subtitle import/alignment, and collaborative synchronization are not implemented. Local media playback exists only in Browse, for clip files you choose.

## Development

```bash
uv run python -m unittest discover -s tests
node --test tests/*.test.mjs
uv build
uv run python scripts/build_pages.py
```

Node.js is needed for the frontend tests, not for annotation itself. The frontend uses plain HTML, CSS, and JavaScript without a JavaScript bundler. `scripts/build_pages.py` prepares the static demo in `dist/pages`.

### Change review and release

Documentation-only changes (README, SCHEMA.md, AGENTS.md, examples) may be committed directly to `main`. New website functionality, and changes to how existing features behave, go through a pull request, which is merged only after the project owner explicitly approves it. For small improvements to existing features, the project owner decides case by case between a PR and a direct commit. Approval for one change does not carry over to later fixes or follow-up requests.

The live demo is kept in sync with `main`: whenever browser-app code lands on `main`, publish it from `main`:

```bash
uv run python scripts/publish_pages.py
```

This rebuilds the static assets and pushes them to the repository’s `gh-pages` branch. It requires repository push rights and normal Git authentication. In GitHub **Settings → Pages**, choose **Deploy from a branch**, then **gh-pages** and **/ (root)**. Pushing to `main` alone does not update the demo, so run this after every app change lands. Documentation-only commits need no publishing, because the Pages build contains no Markdown. Run it only from `main`, never from an unmerged branch.
