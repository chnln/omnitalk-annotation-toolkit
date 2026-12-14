/**
 * Evidence annotations for OmniTalk QA files: the team's export with one question per line, its evidence rows,
 * their time spans in clip time and their function codes. Browse joins it to the open QA file by question_id.
 * Pure helpers: no network, storage, or DOM access. EVIDENCE_FORMAT.md describes the same file and a test checks
 * it against the tables below.
 */
import { CUE_HELP } from "./core.js";
import { parseClock, formatClock } from "./jsonl.js";

/**
 * The fourteen modality names (the Doc's Annotation Labels), each with its two-letter code for the timeline, its
 * audio/visual group, the matching Annotate cue whose definition the hover shows, and `aliases`: other spellings
 * files use for the same entry. Written language is a Visual signal here, as in the Doc, although the Annotate view
 * keeps it under Text.
 */
export const EVIDENCE_MODALITIES = [
  { name: "Speech Content", code: "SC", group: "audio", cue: "speech_content" },
  { name: "Prosody", code: "PR", group: "audio", cue: "prosody", aliases: ["Prosodic & Paralinguistic Cues"] },
  { name: "Environmental Sound", code: "ES", group: "audio", cue: "environmental_sounds" },
  { name: "Voice Characteristics & Voice Source", code: "VC", group: "audio", cue: "voice_characteristics" },
  { name: "Vocalization", code: "VO", group: "audio", cue: "vocalization", aliases: ["(Non-Verbal) Vocalization"] },
  { name: "Scene", code: "SN", group: "visual", cue: "scene" },
  { name: "Action", code: "AC", group: "visual", cue: "action" },
  { name: "Event", code: "EV", group: "visual", cue: "event" },
  { name: "Body Gesture", code: "BG", group: "visual", cue: "gesture", aliases: ["Gesture"] },
  { name: "Facial Expression", code: "FE", group: "visual", cue: "facial_expression" },
  { name: "Gaze", code: "GZ", group: "visual", cue: "gaze" },
  { name: "Human Appearance & State", code: "HA", group: "visual", cue: "person_appearance" },
  { name: "Object & Entity", code: "OE", group: "visual", cue: "object" },
  { name: "Written Language", code: "WL", group: "visual", cue: "scene_text" },
];
/**
 * Names that stand for two entries written as one. A row with such a name is known and belongs to the group, but it
 * is not a fifteenth modality: Action and Event stay separate entries.
 */
export const COMBINED_MODALITIES = [
  { name: "Action & Event", code: "AE", group: "visual", cues: ["action", "event"] },
];
export const SPEECH_MODALITY = "Speech Content";
export const GROUP_LABELS = { audio: "Audio", visual: "Visual" };
const BY_NAME = new Map([
  ...EVIDENCE_MODALITIES.flatMap((item) => [item.name, ...(item.aliases ?? [])].map((name) => [name.toLowerCase(), item])),
  ...COMBINED_MODALITIES.map((item) => [item.name.toLowerCase(), item]),
]);

/** Function codes and names, as in the Summary list of the Doc's Function_Label tab. */
export const FUNCTION_NAMES = {
  "F1.1": "Identify Human Referent", "F1.2": "Identify Object Referent",
  "F1.3": "Identify Action, Event, or Activity Referent", "F1.4": "Identify Location or Spatial Referent",
  "F2.1": "Speaker Resolution", "F2.2": "Addressee Resolution", "F2.3": "Other Participant and Entity Grounding",
  "F2.4": "Establish Participant Configuration",
  "F3.1": "Establish Situational Context", "F3.2": "Reveal Interpersonal Relationships",
  "F3.3": "Establish Information Source", "F3.4": "Establish Communication Channel",
  "F3.5": "Establish Knowledge and Information Access", "F3.6": "Establish Rules and Constraints",
  "F4.1": "Reveal Emotional State", "F4.2": "Reveal Attitude or Stance", "F4.3": "Reveal Physical State",
  "F4.4": "Reveal Intention or Purpose", "F4.5": "Reveal Attention or Engagement",
  "F5.1": "Enact or Advance an Activity", "F5.2": "Fulfil an Instruction or Request", "F5.3": "Reveal an Activity Outcome",
  "F6.1": "Provide Response", "F6.2": "Make Request", "F6.3": "Provide Guidance or Demonstration",
  "F6.4": "Provide Interpersonal Acts", "F6.5": "Complete or Supplement Speech", "F6.6": "Deliberately Solicit Subsequent Behaviour",
  "F7.1": "Trigger an Immediate Reaction", "F7.2": "Prompt Subsequent Behaviour", "F7.3": "Provide Context for Explain Subsequent Behaviour",
  "F8.1": "Reveal Discrepancies", "F8.2": "Expectation Violation",
};

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * A modality name as written: its table entry (found by name or alias, without regard to case), or a neutral entry
 * when the name is not in the tables. `name` is the table's name, `written` the text in the file.
 */
export function modalityInfo(name) {
  const written = (typeof name === "string" ? name : name === undefined ? "" : JSON.stringify(name)).trim();
  const item = BY_NAME.get(written.toLowerCase());
  if (!item) return { name: written || "(no modality)", written, code: null, group: null, cue: null, help: "", known: false };
  const help = item.cues ? item.cues.map((cue) => CUE_HELP[cue]).filter(Boolean).join(" ") : CUE_HELP[item.cue] ?? "";
  return { name: item.name, written, code: item.code, group: item.group, cue: item.cue ?? null, help, known: true };
}

/** One function label: its leading code (F5.1), the table name for that code, and the text as written. */
export function parseFunction(text) {
  const written = typeof text === "string" ? text.trim() : JSON.stringify(text);
  const match = /^(F\d+\.\d+)\b\s*(.*)$/.exec(written);
  if (!match) return { code: null, name: "", written, known: false, nameMatches: false };
  const [, code, rest] = match;
  const known = Object.hasOwn(FUNCTION_NAMES, code);
  return { code, name: known ? FUNCTION_NAMES[code] : rest, written, known, nameMatches: known && (!rest || rest === FUNCTION_NAMES[code]) };
}

/** Clip time "HH:MM:SS.mmm" to milliseconds; null when the text does not follow the format. */
export const parseSpanTime = parseClock;
export const formatSpanTime = formatClock;

/** A short reading of an evidence file's shape: true when its first readable line has evidence_annotations and no video_clip_id. */
export function looksLikeEvidence(text) {
  for (const raw of String(text).replace(/^﻿/, "").split(/\r?\n/)) {
    if (!raw.trim()) continue;
    try {
      const value = JSON.parse(raw);
      if (isObject(value)) return Array.isArray(value.evidence_annotations) && !Object.hasOwn(value, "video_clip_id");
    } catch { /* look at the next line */ }
  }
  return false;
}

function parseRow(value, position) {
  const problems = [];
  const label = `row ${position}`;
  if (!isObject(value)) return { position, modality: modalityInfo(""), description: "", spans: [], functions: [], problems: [`${label} is not an object.`], functionProblems: [] };
  const modality = modalityInfo(value.modality);
  if (typeof value.modality !== "string" || !value.modality.trim()) problems.push(`${label} has no modality.`);
  else if (!modality.known) problems.push(`${label}: unknown modality “${modality.name}”.`);
  const description = typeof value.evidence_description === "string" ? value.evidence_description : "";
  if (!description.trim()) problems.push(`${label} has no evidence_description.`);
  const spans = [];
  if (!Array.isArray(value.evidence_spans) || !value.evidence_spans.length) problems.push(`${label} has no evidence_spans.`);
  else {
    value.evidence_spans.forEach((span, index) => {
      const where = `${label} span ${index + 1}`;
      const start = parseSpanTime(span?.start);
      const end = parseSpanTime(span?.end);
      if (!isObject(span) || start === null || end === null) {
        problems.push(`${where}: start and end must be HH:MM:SS.mmm (got ${JSON.stringify(span?.start)} – ${JSON.stringify(span?.end)}).`);
        return;
      }
      if (end < start) { problems.push(`${where} ends before it starts.`); return; }
      if (end === start) problems.push(`${where} has no length.`);
      spans.push({ startMs: start, endMs: end });
    });
  }
  // Problems that only concern function labels are also listed on their own, so a page that hides the labels can hide them.
  const functionProblems = [];
  let functions = [];
  if (value.functions !== undefined) {
    if (!Array.isArray(value.functions)) functionProblems.push(`${label}: functions is not a list.`);
    else functions = value.functions.map(parseFunction);
  }
  for (const item of functions) {
    if (!item.code) functionProblems.push(`${label}: function “${item.written}” has no code such as F5.1.`);
    else if (!item.known) functionProblems.push(`${label}: unknown function code ${item.code}.`);
    else if (!item.nameMatches) functionProblems.push(`${label}: function “${item.written}”; ${item.code} is “${FUNCTION_NAMES[item.code]}”.`);
  }
  if (modality.name === SPEECH_MODALITY && functions.length) functionProblems.push(`${label} is Speech Content but has functions.`);
  problems.push(...functionProblems);
  return { position, modality, description, spans, functions, problems, functionProblems };
}

/** Rows in time order: by the earliest span start, then end; rows without spans keep their order at the end. */
export function sortRows(rows) {
  const first = (row) => row.spans.reduce((best, span) => (best === null || span.startMs < best.startMs || (span.startMs === best.startMs && span.endMs < best.endMs) ? span : best), null);
  return rows.map((row, index) => ({ row, index, first: first(row) }))
    .sort((a, b) => (!a.first - !b.first) || (a.first && b.first && (a.first.startMs - b.first.startMs || a.first.endMs - b.first.endMs)) || a.index - b.index)
    .map((item) => item.row);
}

/**
 * Read an evidence JSONL text. Each valid line is a question record; lines that are not JSON objects with a
 * question_id and an evidence_annotations list are `invalid`. Row problems (bad spans, unknown names) are kept on
 * the record, not thrown. When a question_id appears twice, the first line is used and the others are `duplicates`.
 */
export function parseEvidenceJsonl(text) {
  const body = String(text).replace(/^﻿/, "");
  const pieces = body.split(/\r?\n/);
  if (pieces.length && pieces.at(-1) === "") pieces.pop();
  const records = [];
  const byId = new Map();
  const invalid = [];
  const duplicates = [];
  let read = 0;
  pieces.forEach((raw, index) => {
    const number = index + 1;
    if (!raw.trim()) return;
    read += 1;
    let value;
    try { value = JSON.parse(raw); } catch (error) { invalid.push({ number, error: `not valid JSON (${error.message})` }); return; }
    if (!isObject(value)) { invalid.push({ number, error: "not a JSON object" }); return; }
    if (typeof value.question_id !== "string" || !value.question_id.trim()) { invalid.push({ number, error: "no question_id" }); return; }
    if (!Array.isArray(value.evidence_annotations)) { invalid.push({ number, error: "evidence_annotations is not a list" }); return; }
    const id = value.question_id;
    if (byId.has(id)) { duplicates.push({ number, question_id: id, first: byId.get(id).number }); return; }
    const rows = value.evidence_annotations.map((row, position) => parseRow(row, position + 1));
    const record = { number, question_id: id, question: typeof value.question === "string" ? value.question : "", rows: sortRows(rows), problems: rows.flatMap((row) => row.problems), functionProblems: rows.flatMap((row) => row.functionProblems) };
    records.push(record);
    byId.set(id, record);
  });
  return { read, records, byId, invalid, duplicates };
}

const looseId = (id) => id.toLowerCase().replace(/[-_\s]/g, "");

/**
 * Join an evidence file to QA lines by exact question_id. `unmatched` lists evidence ids with no QA line, each with
 * `similar`, a QA id that differs only in case, "-", "_" or spaces (shown as a hint; ids are never rewritten).
 */
export function joinEvidence(parsed, qaLines) {
  const qaIds = new Set();
  for (const line of qaLines || []) if (isObject(line.data) && typeof line.data.question_id === "string") qaIds.add(line.data.question_id);
  const loose = new Map([...qaIds].map((id) => [looseId(id), id]));
  const matched = [];
  const unmatched = [];
  for (const record of parsed.records) {
    if (qaIds.has(record.question_id)) matched.push(record.question_id);
    else unmatched.push({ question_id: record.question_id, similar: loose.get(looseId(record.question_id)) ?? null });
  }
  return { matched, unmatched, qaQuestions: qaIds.size };
}

/** Clip length in milliseconds of a QA line: end_time − start_time, else duration, else null. */
export function clipLengthMs(data) {
  const start = parseClock(data?.start_time);
  const end = parseClock(data?.end_time);
  if (start !== null && end !== null && end > start) return end - start;
  return typeof data?.duration === "number" && Number.isFinite(data.duration) && data.duration > 0 ? Math.round(data.duration * 1000) : null;
}

/** Original-video milliseconds of a clip-time moment: the QA line's start_time plus the clip time. */
export const toOriginalMs = (startTimeMs, clipMs) => startTimeMs + clipMs;

/** True when a span reaches outside [0, clip length], compared in whole milliseconds with no tolerance. */
export const spanOutside = (span, lengthMs) => lengthMs !== null && (span.startMs < 0 || span.endMs > lengthMs);

/**
 * Where a span sits on a bar that shows the clip, as percentages; the part outside the clip is cut off. `scaleMs`
 * is the clip length (or, when it is unknown, the latest span end). A very short span keeps a visible width.
 */
export function placeSpan(span, scaleMs, minWidth = 0.6) {
  if (!(scaleMs > 0)) return { left: 0, width: 100 };
  const clamp = (value) => Math.min(100, Math.max(0, value));
  const left = clamp((span.startMs / scaleMs) * 100);
  const right = clamp((span.endMs / scaleMs) * 100);
  return { left: Math.min(left, 100 - minWidth), width: Math.max(minWidth, right - left) };
}

/** The time a bar shows for a record: the clip length, or the latest span end when the QA line has no usable times. */
export function timelineScaleMs(record, lengthMs) {
  if (lengthMs !== null) return lengthMs;
  return Math.max(0, ...record.rows.flatMap((row) => row.spans.map((span) => span.endMs)));
}

/** Spans of matched records that reach outside their clip, as [{ question_id, row, span }]. */
export function spansOutsideClips(parsed, qaLines) {
  const lengths = new Map();
  for (const line of qaLines || []) if (isObject(line.data) && typeof line.data.question_id === "string" && !lengths.has(line.data.question_id)) lengths.set(line.data.question_id, clipLengthMs(line.data));
  const found = [];
  for (const record of parsed.records) {
    const length = lengths.get(record.question_id);
    if (length === undefined || length === null) continue;
    for (const row of record.rows) for (const span of row.spans) if (spanOutside(span, length)) found.push({ question_id: record.question_id, row: row.position, span });
  }
  return found;
}

/**
 * Playback range of a span in clip seconds, kept inside the clip: a span that runs past the clip end stops at it,
 * and a span without length plays one second, or up to the clip end if that is nearer. A span that starts at or
 * after the clip end has nothing to play: null.
 */
export function playRange(span, lengthMs) {
  const limit = lengthMs ?? Infinity;
  if (span.startMs >= limit) return null;
  const start = Math.max(0, span.startMs);
  let end = Math.min(span.endMs, limit);
  if (end <= start) end = Math.min(start + 1000, limit);
  return { start: start / 1000, end: end / 1000 };
}

/**
 * Whether a reading of the player (clip seconds) shows that our own seek to `target` has arrived. A player seeks
 * asynchronously and can go on reporting where it was. When the seek goes back to the start of a span that stops at
 * `stopAt`, a reading at or past `stopAt` is that old position, not an arrival: it is refused while it equals the
 * reading before the seek (`before`), and in any case for the first 300 ms. After 2 s any reading is accepted.
 */
export function seekLanded({ now, target, stopAt = null, before = null, waitedMs }) {
  if (waitedMs > 2000) return true;
  if (Math.abs(now - target) >= 0.6) return false;
  const pastStop = stopAt !== null && target < stopAt && now >= stopAt;
  return !(pastStop && (waitedMs < 300 || (before !== null && Math.abs(now - before) < 0.0005)));
}
