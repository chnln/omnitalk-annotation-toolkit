# OmniTalk evidence annotations (JSONL)

The evidence file says, for each question, which pieces of audio and visual evidence answer it and when they happen in the clip. **Browse** opens it beside a [QA submission file](JSONL_FORMAT.md) and joins the two by `question_id`; it only reads the evidence file and never changes or exports it. Adding evidence does not change the QA format (v1.1).

The tables below are defined in [`evidence.js`](src/annotation_toolkit/static/evidence.js) (`EVIDENCE_MODALITIES`, `FUNCTION_NAMES`); a test checks this document against them.

## File

- UTF-8 text, one JSON object per line, one line per question. A byte order mark is ignored; blank lines are skipped.
- A line is **not valid** when it is not a JSON object, has no non-empty `question_id` string, or has no `evidence_annotations` list. Browse counts and lists such lines and ignores them.
- When a `question_id` appears on more than one line, the first line is used and the others are reported.
- Unknown keys are allowed and ignored.

## Fields

| Field | Type | Meaning |
| --- | --- | --- |
| `question_id` | string | The `question_id` of a line in the QA file, compared exactly: `Demo_001_Q1` does not match `Demo-001_Q1`. |
| `question` | string | The question text, for reading the file on its own; may be empty. Browse shows the QA file's text instead. |
| `evidence_annotations` | array | Evidence rows, in any order; Browse sorts them by their earliest span. May be empty. |
| `evidence_annotations[].modality` | string | One of the 14 modality names below, another spelling listed there, or a combined name, matched without regard to case. Any other name is shown in grey and reported. |
| `evidence_annotations[].evidence_description` | string | What is said or seen. Speech rows usually quote the words: `Speaker: "words"`. |
| `evidence_annotations[].evidence_spans` | array | One or more `{ "start": "HH:MM:SS.mmm", "end": "HH:MM:SS.mmm" }` objects in **clip time**: `00:00:00.000` is the QA line's `start_time`, so the original-video time is `start_time` + span time. |
| `evidence_annotations[].functions` | array of strings | Only on rows that are not Speech Content: each string starts with a function code such as `F5.1`, usually followed by its name, `"F5.1 Enact or Advance an Activity"`. Usually one, sometimes two. |

Rows with problems are still shown, and the problems are listed with the question: a missing description, a span whose times are not `HH:MM:SS.mmm` or that ends before it starts (left out of the bars), a span with no length, a function without a code or with an unknown code (shown as written), a code whose written name differs from the table, functions on a Speech Content row. A span that reaches past the clip's end (`end_time` − `start_time`, compared to the millisecond) is drawn with a red "outside clip" mark, cut off at the clip edge, and plays only up to the clip end; a span that starts at or after the clip end is not played.

### Example line

From [`examples/omnitalk-evidence-example.jsonl`](examples/omnitalk-evidence-example.jsonl), which belongs to [`examples/omnitalk-qa-example.jsonl`](examples/omnitalk-qa-example.jsonl). Both are invented for documentation, not benchmark data.

```json
{"question_id": "Demo-001_Q1", "question": "Which person orders the soup?", "evidence_annotations": [{"modality": "Speech Content", "evidence_description": "Woman by the window: \"The soup for me, please.\"", "evidence_spans": [{"start": "00:00:06.200", "end": "00:00:08.900"}]}, {"modality": "Gaze", "evidence_description": "The waiter looks at the woman by the window while she speaks.", "evidence_spans": [{"start": "00:00:06.000", "end": "00:00:09.500"}], "functions": ["F2.1 Speaker Resolution"]}, {"modality": "Action", "evidence_description": "The waiter writes on his pad, then sets a bowl in front of the woman by the window.", "evidence_spans": [{"start": "00:00:09.000", "end": "00:00:11.000"}, {"start": "00:00:27.400", "end": "00:00:30.100"}], "functions": ["F5.3 Reveal an Activity Outcome"]}]}
```

## Modalities

The names of the Doc's Annotation Labels, the two-letter code the Browse timeline shows for each, the group Browse colours them by, and the Annotate cue whose definition appears on hover. Names are matched without regard to case. Written language is a Visual signal here, as in the Doc; the Annotate view keeps it under Text.

| Modality | Code | Group | Annotate cue | Also read as |
| --- | --- | --- | --- | --- |
| Speech Content | SC | Audio | `speech_content` | |
| Prosody | PR | Audio | `prosody` | Prosodic & Paralinguistic Cues |
| Environmental Sound | ES | Audio | `environmental_sounds` | |
| Voice Characteristics & Voice Source | VC | Audio | `voice_characteristics` | |
| Vocalization | VO | Audio | `vocalization` | (Non-Verbal) Vocalization |
| Scene | SN | Visual | `scene` | |
| Action | AC | Visual | `action` | |
| Event | EV | Visual | `event` | |
| Body Gesture | BG | Visual | `gesture` | Gesture |
| Facial Expression | FE | Visual | `facial_expression` | |
| Gaze | GZ | Visual | `gaze` | |
| Human Appearance & State | HA | Visual | `person_appearance` | |
| Object & Entity | OE | Visual | `object` | |
| Written Language | WL | Visual | `scene_text` | |

A name in the last column is read as the entry on its row; Browse shows the entry's name and keeps the file's own text on hover. Files are never rewritten.

Some files write Action and Event as one label. Such a row is read as known and shown as written, with its own code; Action and Event remain two separate entries.

| Combined name | Code | Group | Stands for |
| --- | --- | --- | --- |
| Action & Event | AE | Visual | Action, Event |

## Function codes

The Summary list of the Doc's Function_Label tab. Browse shows the code with this name and the text as written on hover.

| Code | Name |
| --- | --- |
| F1.1 | Identify Human Referent |
| F1.2 | Identify Object Referent |
| F1.3 | Identify Action, Event, or Activity Referent |
| F1.4 | Identify Location or Spatial Referent |
| F2.1 | Speaker Resolution |
| F2.2 | Addressee Resolution |
| F2.3 | Other Participant and Entity Grounding |
| F2.4 | Establish Participant Configuration |
| F3.1 | Establish Situational Context |
| F3.2 | Reveal Interpersonal Relationships |
| F3.3 | Establish Information Source |
| F3.4 | Establish Communication Channel |
| F3.5 | Establish Knowledge and Information Access |
| F3.6 | Establish Rules and Constraints |
| F4.1 | Reveal Emotional State |
| F4.2 | Reveal Attitude or Stance |
| F4.3 | Reveal Physical State |
| F4.4 | Reveal Intention or Purpose |
| F4.5 | Reveal Attention or Engagement |
| F5.1 | Enact or Advance an Activity |
| F5.2 | Fulfil an Instruction or Request |
| F5.3 | Reveal an Activity Outcome |
| F6.1 | Provide Response |
| F6.2 | Make Request |
| F6.3 | Provide Guidance or Demonstration |
| F6.4 | Provide Interpersonal Acts |
| F6.5 | Complete or Supplement Speech |
| F6.6 | Deliberately Solicit Subsequent Behaviour |
| F7.1 | Trigger an Immediate Reaction |
| F7.2 | Prompt Subsequent Behaviour |
| F7.3 | Provide Context for Explain Subsequent Behaviour |
| F8.1 | Reveal Discrepancies |
| F8.2 | Expectation Violation |
