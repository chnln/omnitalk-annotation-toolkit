/** Pure annotation data helpers. No network, storage, or DOM access. */
export const SCHEMA_VERSION = "1.5";
const LEGACY_VERSIONS = ["1.0", "1.1", "1.2", "1.3", "1.4"];
export const STORAGE_KEY = "omnitalk.annotation.project.v1";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YOUTUBE_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
  "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com",
]);
export const LIMITS = { videos: 1000, clipsPerVideo: 10000, totalClips: 50000, tags: 50, evidencePerQuestion: 50, spansPerEvidence: 20 };
const now = () => new Date().toISOString();
const uuid = () => globalThis.crypto.randomUUID();

function seconds(value, label = "Time") {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER / 1000) {
    throw new Error(`${label} must be a finite number of seconds greater than or equal to 0.`);
  }
  return Math.round(value * 1000) / 1000;
}

/** Accept seconds, mm:ss[.mmm], or hh:mm:ss[.mmm]. */
export function parseTime(input) {
  if (typeof input === "number") return seconds(input);
  if (typeof input !== "string" || !input.trim()) throw new Error("Enter a time, such as 72.5, 01:12.500, or 01:02:03.");
  const value = input.trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) return seconds(Number(value));
  if (!/^\d+:\d{2}(?::\d{2})?(?:\.\d{1,3})?$/.test(value)) {
    throw new Error("Use seconds, mm:ss, or hh:mm:ss, with up to three decimal places in clock notation.");
  }
  const parts = value.split(":").map(Number);
  if (parts.at(-1) >= 60 || (parts.length === 3 && parts[1] >= 60)) {
    throw new Error("Seconds must be below 60; minutes in hh:mm:ss must also be below 60.");
  }
  return seconds(parts.reduce((total, part) => total * 60 + part, 0));
}

export function formatTime(value, { milliseconds = false } = {}) {
  const ticks = Math.round(seconds(value) * 1000);
  const whole = Math.floor(ticks / 1000);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const secs = whole % 60;
  const pad = (n) => String(n).padStart(2, "0");
  const clock = hours ? `${pad(hours)}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
  return milliseconds ? `${clock}.${String(ticks % 1000).padStart(3, "0")}` : clock;
}

/**
 * Steps of the player's buttons, in seconds. The frame step is a fixed length: the YouTube player does not report a
 * frame rate, so it is one frame at 25 fps. At 30 fps it sometimes skips a frame, at 24 fps it sometimes stays on one.
 */
export const PLAYER_STEPS = { skip: 5, fine: 0.1, frame: 0.04 };

/** Where a step from `from` leads: a whole millisecond, not before 0 and not past the end of the video when its length is known. */
export function steppedTime(from, step, duration = null) {
  const to = Math.round((from + step) * 1000) / 1000;
  return Math.max(0, Math.min(duration ?? Infinity, to));
}

/**
 * The position to go by while our own seek may still be on its way. A player seeks asynchronously and goes on
 * reporting where it was for a moment, so a time read right after a seek would be the old one. `pending` is the seek:
 * the time asked for, whether the video was playing (`moving`), and the player's reading when it was asked (`from`).
 * The time asked for is used until the player reports it. A paused video has arrived when it reports that very time;
 * a playing one, when its reading is within a quarter of a second before that time or no further on than playback
 * (at most 2×) can have taken it. A seek of under a quarter of a second fits that while the player still reports
 * the old position, so for the first quarter of a second a reading that playback from `from` explains is taken for
 * the old position. After 2 s the player's reading is used whatever it is. Returns the position and whether the
 * seek has arrived.
 */
export function positionAfterSeek({ reported, pending, waitedMs }) {
  if (!pending) return { time: reported, arrived: true };
  if (!Number.isFinite(reported)) return { time: pending.time, arrived: false };
  const ahead = reported - pending.time;
  const playedOn = waitedMs / 1000 * 2;
  const sinceAsked = reported - pending.from;
  const maybeOld = waitedMs <= 250 && Number.isFinite(sinceAsked) && sinceAsked > -0.0005 && sinceAsked <= playedOn + 0.05;
  const arrived = waitedMs > 2000 || (pending.moving ? !maybeOld && ahead > -0.25 && ahead <= playedOn + 0.25 : Math.abs(ahead) < 0.0005);
  return { time: arrived ? reported : pending.time, arrived };
}

function parseLinkTime(value) {
  if (value === null) return 0;
  if (/^\d+(?:\.\d+)?$/.test(value)) return seconds(Number(value), "Link start time");
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(value);
  if (!match || !match.slice(1).some((part) => part !== undefined)) {
    throw new Error("Invalid start time in the YouTube link. Use t=90 or t=1m30s, for example.");
  }
  return seconds(Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0), "Link start time");
}

export function parseYouTubeUrl(input) {
  if (typeof input !== "string" || input.length > 2048) throw new Error("Enter a valid YouTube link or an 11-character video ID.");
  let value = input.trim();
  if (VIDEO_ID.test(value)) return { video_id: value, url: `https://www.youtube.com/watch?v=${value}`, start_seconds: 0 };
  if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(value)) value = `https://${value}`;
  let link;
  try { link = new URL(value); } catch { throw new Error("Invalid link. Paste a YouTube video URL."); }
  if (!YOUTUBE_HOSTS.has(link.hostname) || !["http:", "https:"].includes(link.protocol) || link.username || link.password || link.port) {
    throw new Error("Only HTTP or HTTPS video links on official YouTube domains are supported.");
  }
  const path = link.pathname.split("/").filter(Boolean);
  const shortHost = link.hostname === "youtu.be" || link.hostname === "www.youtu.be";
  let videoId;
  if (shortHost && path.length === 1) videoId = path[0];
  else if (!shortHost && path.length === 1 && path[0] === "watch") videoId = link.searchParams.get("v");
  else if (!shortHost && path.length === 2 && ["shorts", "embed", "live"].includes(path[0])) videoId = path[1];
  if (!VIDEO_ID.test(videoId || "")) throw new Error("No valid YouTube video ID found. Use a video link, not a channel or playlist link.");
  const fragment = new URLSearchParams(link.hash.slice(1));
  const time = link.searchParams.get("t") ?? link.searchParams.get("start") ?? fragment.get("t") ?? fragment.get("start");
  return { video_id: videoId, url: `https://www.youtube.com/watch?v=${videoId}`, start_seconds: parseLinkTime(time) };
}

export function createProject() {
  const timestamp = now();
  return {
    schema_version: SCHEMA_VERSION,
    project_id: uuid(),
    project_name: "OmniTalk corpus",
    annotator: { id: "", name: "" },
    created_at: timestamp,
    updated_at: timestamp,
    videos: [],
  };
}

export function createVideo(parsed) {
  object(parsed, "Video source");
  const source = parseYouTubeUrl(parsed.url);
  if (source.video_id !== parsed.video_id) throw new Error("The video ID does not match the link.");
  return {
    id: uuid(), source: "youtube", video_id: source.video_id, url: source.url,
    title: `YouTube · ${source.video_id}`, duration_seconds: null, created_at: now(), clips: [],
  };
}

function text(value, label, max, allowEmpty = true) {
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim())) {
    throw new Error(`${label} must be ${allowEmpty ? "text" : "nonempty text"} with at most ${max} characters.`);
  }
  return value;
}

function tags(value) {
  if (!Array.isArray(value) || value.length > LIMITS.tags) throw new Error(`Tags must be an array with at most ${LIMITS.tags} entries.`);
  return value.map((tag) => text(tag, "Tag", 100, false));
}

/** Optional external reference such as "R4-C06": one line, surrounding spaces removed, "" when absent. */
function refId(value) {
  const ref = text(value, "Reference ID", 100).trim();
  if (/[\r\n]/.test(ref)) throw new Error("Reference ID must be a single line.");
  return ref;
}

/** The team's Scenario Category labels (Annotation Labels tab), in the Doc's table order. */
export const SCENARIOS = {
  social_personal: "Social & Personal Interactions",
  everyday_problems: "Everyday Problems & Unexpected Situations",
  food_dining: "Food & Dining",
  household_domestic: "Household & Domestic Activities",
  travel_navigation: "Travel & Navigation",
  education_training: "Education & Training",
  work_professional: "Work & Professional Activities",
  entertainment_recreation_media: "Entertainment, Recreation & Media",
  health_wellbeing: "Health & Well-being",
  public_service: "Public & Service Interactions",
  institutional_formal: "Institutional & Formal Interactions",
  safety_emergency: "Safety & Emergency Situations",
};

/** Distinct known scenario IDs, in the given order; [] when no label applies or none was chosen yet. */
function scenarios(value) {
  if (!Array.isArray(value)) throw new Error('Clip scenarios must be an array of scenario categories; use [] when none applies.');
  for (const item of value) {
    if (typeof item !== "string" || !Object.hasOwn(SCENARIOS, item)) throw new Error(`Unknown scenario category: ${JSON.stringify(item)}.`);
  }
  if (new Set(value).size !== value.length) throw new Error("A clip lists the same scenario category twice.");
  return [...value];
}

function clipFields({ ref_id = "", start_seconds, end_seconds, note = "", tags: clipTags = [], scenarios: clipScenarios = [] }, duration) {
  const start = seconds(start_seconds, "Clip start");
  const end = seconds(end_seconds, "Clip end");
  if (end <= start) throw new Error("The clip must end at least 1 millisecond after its start.");
  if (duration !== null && end > seconds(duration, "Video duration")) throw new Error("The clip end cannot exceed the video duration.");
  return { ref_id: refId(ref_id), start_seconds: start, end_seconds: end, note: text(note, "Note", 20000), tags: tags(clipTags), scenarios: scenarios(clipScenarios) };
}

/** Clips keep a copy of the annotator who created them; later profile edits do not rewrite authorship. */
const annotatorCopy = (annotator = {}) => ({ id: annotator.id ?? "", name: annotator.name ?? "" });

function annotatorRecord(value, label) {
  object(value, label);
  return { id: text(value.id, `${label} ID`, 200), name: text(value.name, `${label} name`, 200) };
}

/** Display label: "Name (ID)", either part alone, or "" when unattributed. */
export function annotatorLabel(annotator) {
  const name = annotator?.name?.trim() ?? "";
  const id = annotator?.id?.trim() ?? "";
  return name && id ? `${name} (${id})` : name || id;
}

export function createClip(input, duration_seconds = null, annotator = {}) {
  object(input, "Clip");
  const fields = clipFields(input, duration_seconds);
  const timestamp = now();
  return { id: uuid(), ...fields, annotator: annotatorCopy(annotator), subtitle_status: "unknown", questions: [], created_at: timestamp, updated_at: timestamp };
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be a JSON object.`);
}

function timestamp(value, label) {
  if (typeof value !== "string") throw new Error(`${label} must be a valid ISO date and time.`);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) throw new Error(`${label} must be a valid ISO date and time.`);
  const [, year, month, day, hour, minute, second, zone] = match;
  const leap = Number(year) % 4 === 0 && (Number(year) % 100 !== 0 || Number(year) % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const invalidZone = zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59);
  if (+month < 1 || +month > 12 || +day < 1 || +day > days[+month - 1] || +hour > 23 || +minute > 59 || +second > 59 || invalidZone || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} contains an invalid date or time.`);
  }
  return new Date(value).toISOString();
}

/** Validate untrusted JSON and return only the supported schema, with fresh objects. */
export function validateProject(data) {
  object(data, "Project");
  if (![...LEGACY_VERSIONS, SCHEMA_VERSION].includes(data.schema_version)) throw new Error(`Unsupported file version. Expected schema_version: "${SCHEMA_VERSION}".`);
  const ids = new Set();
  function recordId(value, label) {
    if (typeof value !== "string" || !UUID.test(value)) throw new Error(`${label} must be a valid UUID.`);
    const normalized = value.toLowerCase();
    if (ids.has(normalized)) throw new Error("The file contains duplicate project, video, or clip IDs.");
    ids.add(normalized);
    return normalized;
  }
  object(data.annotator, "Annotator");
  if (!Array.isArray(data.videos) || data.videos.length > LIMITS.videos) throw new Error(`videos must be an array with at most ${LIMITS.videos} videos.`);
  const project = {
    schema_version: SCHEMA_VERSION,
    project_id: recordId(data.project_id, "Project ID"),
    project_name: text(data.project_name, "Project name", 200),
    annotator: { id: text(data.annotator.id, "Annotator ID", 200), name: text(data.annotator.name, "Annotator name", 200) },
    created_at: timestamp(data.created_at, "Project creation time"),
    updated_at: timestamp(data.updated_at, "Project update time"),
    videos: [],
  };
  if (data.exported_at !== undefined) timestamp(data.exported_at, "Export time");
  // Before 1.2 only the project had an annotator, so it is the best available author for older clips.
  const legacyAuthor = ["1.0", "1.1"].includes(data.schema_version) ? project.annotator : null;
  let totalClips = 0;
  project.videos = data.videos.map((video) => {
    object(video, "Video");
    if (video.source !== "youtube") throw new Error("Video source must be youtube.");
    if (typeof video.url !== "string" || !/^https?:\/\//i.test(video.url)) throw new Error("The video URL must be a full YouTube HTTP or HTTPS link.");
    const parsed = parseYouTubeUrl(video.url);
    if (typeof video.video_id !== "string" || !VIDEO_ID.test(video.video_id) || video.video_id !== parsed.video_id) throw new Error("The video ID is invalid or does not match the link.");
    if (video.duration_seconds !== null && (typeof video.duration_seconds !== "number" || !Number.isFinite(video.duration_seconds) || video.duration_seconds <= 0)) throw new Error("Video duration must be greater than 0 seconds, or null if unknown.");
    const duration = video.duration_seconds === null ? null : seconds(video.duration_seconds, "Video duration");
    if (duration === 0) throw new Error("Video duration must be at least 1 millisecond.");
    if (!Array.isArray(video.clips) || video.clips.length > LIMITS.clipsPerVideo) throw new Error(`clips must be an array with at most ${LIMITS.clipsPerVideo} clips per video.`);
    totalClips += video.clips.length;
    if (totalClips > LIMITS.totalClips) throw new Error(`A project can contain at most ${LIMITS.totalClips} clips.`);
    return {
      id: recordId(video.id, "Video record ID"),
      source: "youtube", video_id: parsed.video_id, url: parsed.url,
      title: text(video.title, "Video title", 500),
      duration_seconds: duration,
      created_at: timestamp(video.created_at, "Video creation time"),
      clips: video.clips.map((clip) => {
        object(clip, "Clip");
        if (clip.note === undefined || clip.tags === undefined) throw new Error("Each clip must contain note text and a tags array.");
        // Reference IDs arrived in 1.3; older clips have none, and notes are never parsed for one.
        const hasRefId = ["1.3", "1.4", SCHEMA_VERSION].includes(data.schema_version);
        if (hasRefId && clip.ref_id === undefined) throw new Error('Each clip must contain ref_id text; use "" when there is none.');
        // Scenario categories arrived in 1.5; older clips start unlabelled.
        const hasScenarios = data.schema_version === SCHEMA_VERSION;
        if (hasScenarios && clip.scenarios === undefined) throw new Error("Each clip must contain a scenarios array; use [] when none applies.");
        return {
          id: recordId(clip.id, "Clip ID"),
          ...clipFields({ ...clip, ref_id: hasRefId ? clip.ref_id : "", scenarios: hasScenarios ? clip.scenarios : [] }, duration),
          annotator: legacyAuthor ? annotatorCopy(legacyAuthor) : annotatorRecord(clip.annotator, "Clip annotator"),
          ...validateClipQA(clip, data.schema_version, recordId),
          created_at: timestamp(clip.created_at, "Clip creation time"),
          updated_at: timestamp(clip.updated_at, "Clip update time"),
        };
      }),
    };
  });
  return project;
}


/**
 * Evidence taxonomy: broad sources first, optional specific cues second. Cue labels and order follow the Doc's
 * "Modality Elements" list. Written language (scene_text) stays under Text, as in earlier schemas, although the Doc
 * lists it with the Visual signals; subtitles are a toolkit cue the Doc's list does not have.
 */
export const MODALITIES = {
  audio: { label: "Audio", cues: { speech_content: "Speech Content", prosody: "Prosody", environmental_sounds: "Environmental Sound", voice_characteristics: "Voice Characteristics & Voice Source", vocalization: "Vocalization" } },
  visual: { label: "Visual", cues: { scene: "Scene", action: "Action", event: "Event", gesture: "Body Gesture", facial_expression: "Facial Expression", gaze: "Gaze", person_appearance: "Human Appearance & State", object: "Object & Entity" } },
  text: { label: "Text", cues: { subtitles: "Subtitles", scene_text: "Written Language" } },
};
/** One-line definitions from the Doc's Modality Elements list, shown as tooltips. */
export const CUE_HELP = {
  speech_content: "What is said.",
  prosody: "How it is said: rate (how fast or slow people speak), loudness, etc.",
  environmental_sounds: "Sound from objects or animals, e.g. a car, a tree, a bottle, a cat.",
  voice_characteristics: "Voice characteristics or voice source: whose voice it is, usually to tell speakers apart.",
  vocalization: "Non-verbal vocalization, e.g. laughter, “hmm”, “um”, “ah”, a whisper, non-verbal exclaiming.",
  scene: "The broader physical or situational context of the communication, e.g. a conference, a roundtable discussion, a living room, a classroom. A single thing in it is an Object.",
  action: "An activity or behavior, usually by a person and typically intentional or goal-directed, e.g. picking up a phone, opening a door, handing over an object.",
  event: "An occurrence or change in the environment that need not be intentional, e.g. someone tripping, an object falling, a plane flying overhead.",
  gesture: "Body gesture: primarily serves a communicative function and typically does not change the physical world, unlike an Action.",
  facial_expression: "Facial expression.",
  gaze: "The direction, target and movement of a person's attention, shown by eye orientation and gaze shifts; includes head movement closely related to gaze.",
  person_appearance: "Human appearance and state.",
  object: "An object or entity; the setting as a whole is a Scene.",
  subtitles: "Subtitles or captions shown in the video, only when the answer needs them. Not in the Doc's list, which excludes transcription.",
  scene_text: "Written language in the video, e.g. a phone message or written notes; not transcription. The Doc lists it with the Visual signals.",
};
/**
 * Display options a link can set: ?functions=off leaves function labels out of the page, ?ids=off shows neutral
 * labels in place of clip and question IDs. Both default to shown; neither changes stored data, files or exports.
 */
export function pageOptions(search) {
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  return { functions: params.get("functions") !== "off", ids: params.get("ids") !== "off" };
}

/** Abstract function categories from the Doc; "…" marks a verb the annotator completes, e.g. "Elicits a question". */
export const FUNCTION_SUGGESTIONS = [
  ["Indicates a person referent", ""],
  ["Indicates an object referent", ""],
  ["Indicates an event/action referent", ""],
  ["Indicates a location or spatial referent", ""],
  ["Indicates the speaker", ""],
  ["Indicates the addressee", ""],
  ["Indicates the communication channel", "e.g. phone call, written notes, phone message, translation app"],
  ["Elicits …", "The action or signal invites or seeks a verbal response from another person, e.g. raising a hand for a question."],
  ["Triggers …", "An immediate reaction; need not be intentional."],
  ["Causes …", "Only when the causal relationship is particularly clear."],
  ["Explains …", "Provides contextual or motivational information, without implying that the signal directly caused the speech."],
  ["Prompts the subsequent speech", "The general term when Elicits, Triggers, Causes and Explains do not fit."],
];
/** Cues split in 1.5. Older files migrate to these defaults; an old action_event may be an Event, an old object_scene a Scene. */
export const LEGACY_CUE_RENAMES = { action_event: "action", object_scene: "object" };
export const SUBTITLE_STATUSES = { unknown: "Not reviewed", none: "No subtitles", present: "With subtitles", masked: "Subtitle masked" };
export function createQuestion() {
  const time = now();
  return { id: uuid(), prompt: "", options: [0, 1, 2].map(() => ({ id: uuid(), text: "" })), correct_option_id: null,
    required_modalities: [], evidence_cues: [], annotations: [], rationale: "", status: "draft", created_at: time, updated_at: time };
}

/** Category names used in the team document's Annotation sections. */
export const TEAM_CUE_LABELS = {
  speech_content: "speech content", vocalization: "vocalization", prosody: "prosody", environmental_sounds: "environmental sound",
  voice_characteristics: "voice characteristics", scene: "scene", action: "action", event: "event", gesture: "gesture",
  facial_expression: "facial expression", gaze: "gaze", person_appearance: "human appearance", object: "object",
  subtitles: "subtitles", scene_text: "written content",
};
const ALL_CUES = Object.fromEntries(Object.entries(MODALITIES).flatMap(([modality, group]) => Object.keys(group.cues).map(cue => [cue, modality])));
/** The modality a cue belongs to, e.g. "gesture" -> "visual". */
export const cueModality = (cue) => ALL_CUES[cue] ?? null;

/** One evidence line: a cue, what was said or seen, when (source-video seconds), and its communicative function. */
export function createEvidence(cue, span = null) {
  if (!cueModality(cue)) throw new Error("Unknown evidence cue.");
  const spans = span ? [{ start_seconds: seconds(span.start_seconds, "Span start"), end_seconds: seconds(span.end_seconds, "Span end") }] : [];
  if (spans.some(s => s.end_seconds <= s.start_seconds)) throw new Error("Span end must be after its start.");
  return { id: uuid(), cue, content: "", spans, function: "" };
}

/** Evidence spans of a clip's questions that would fall outside a new clip range. */
export function spansOutside(clip, start, end) {
  return (clip.questions || []).flatMap(q => (q.annotations || []).flatMap(e => e.spans)).filter(s => s.start_seconds < start || s.end_seconds > end).length;
}

/** Cue names as written in the team Doc's Annotation rows (Data_Leixin): mostly hyphenated, lower case. */
export const TEAM_ROW_LABELS = {
  speech_content: "speech-content", prosody: "prosody", environmental_sounds: "environmental-sound",
  voice_characteristics: "voice-characteristics", vocalization: "non-speech vocalization",
  scene: "scene", action: "action", event: "event", gesture: "gesture", facial_expression: "facial-expression",
  gaze: "gaze", person_appearance: "human-appearance", object: "object", subtitles: "subtitles", scene_text: "written-content",
};

/**
 * Render a question's evidence as the team Doc's Annotation rows, "[MM:SS.mmm–MM:SS.mmm] (label): description":
 * one row per evidence line in temporal order, its spans side by side, then a Function block for the non-speech
 * lines that have one (left out with `functions: false`) and the clip's Scenario Category. A non-speech label used on several lines is numbered
 * ("action 1", "action 2") so each Function line names its row.
 */
export function formatAnnotationRows(question, clip, { clipTime = false, functions: withFunctions = true } = {}) {
  const offset = clipTime ? clip.start_seconds : 0;
  const time = (value) => formatTime(Math.max(0, value - offset), { milliseconds: true });
  const speech = (e) => e.cue === "speech_content";
  const rows = question.annotations.map((e, index) => ({ e, index, spans: [...e.spans].sort((a, b) => a.start_seconds - b.start_seconds || a.end_seconds - b.end_seconds) }));
  // Earliest span first; lines without spans keep their order at the end.
  rows.sort((a, b) => (!a.spans.length - !b.spans.length) || (a.spans.length && (a.spans[0].start_seconds - b.spans[0].start_seconds || a.spans[0].end_seconds - b.spans[0].end_seconds)) || a.index - b.index);
  const totals = {};
  for (const { e } of rows) if (!speech(e)) totals[e.cue] = (totals[e.cue] || 0) + 1;
  const seen = {};
  for (const row of rows) {
    const base = TEAM_ROW_LABELS[row.e.cue] ?? row.e.cue;
    row.label = !speech(row.e) && totals[row.e.cue] > 1 ? `${base} ${seen[row.e.cue] = (seen[row.e.cue] || 0) + 1}` : base;
  }
  const lines = ["Annotation:", ...rows.map(({ e, spans, label }) => [...spans.map((s) => `[${time(s.start_seconds)}–${time(s.end_seconds)}]`), `(${label}):`, e.content.trim()].filter(Boolean).join(" "))];
  const functions = withFunctions ? rows.filter(({ e }) => !speech(e) && e.function.trim()) : [];
  if (functions.length) lines.push("Function of Non-Speech Content Modalities:", ...functions.map(({ e, label }) => `(${label}): ${e.function.trim()}`));
  const scenarios = (clip.scenarios || []).map((id) => SCENARIOS[id] ?? id);
  if (scenarios.length) lines.push(`Scenario Category: ${scenarios.join("; ")}`);
  return lines.join("\n");
}

/** Render a question's evidence in the older time_span format: "(label): description [time_span: MM:SS ~ MM:SS]". */
export function formatAnnotation(question, clip, { clipTime = false, functions: withFunctions = true } = {}) {
  const offset = clipTime ? clip.start_seconds : 0;
  const label = (cue) => TEAM_CUE_LABELS[cue] ?? cue;
  const lowest = Math.ceil(Math.max(0, clip.start_seconds - offset) - 1e-6);
  const highest = Math.floor(Math.max(0, clip.end_seconds - offset) + 1e-6);
  // Whole seconds, widened outward so a short span never collapses to "00:10 ~ 00:10", but kept inside the clip.
  const span = (s) => {
    let from = Math.floor(Math.max(0, s.start_seconds - offset) + 1e-6);
    let to = Math.ceil(Math.max(0, s.end_seconds - offset) - 1e-6);
    if (lowest < highest) { // otherwise no whole-second interval fits in the clip, so the widened one is the only nonempty text
      from = Math.max(lowest, from); to = Math.min(highest, to);
      if (to <= from) { to = Math.min(highest, from + 1); from = Math.max(lowest, to - 1); }
    }
    return `[time_span: ${formatTime(from)} ~ ${formatTime(to)}]`;
  };
  const lines = ["Annotation:", ...question.annotations.map(e => `(${label(e.cue)}): ${e.content.trim()}${e.spans.length ? ` ${e.spans.map(span).join(" & ")}` : ""}`)];
  const functions = withFunctions ? question.annotations.filter(e => e.function.trim()) : [];
  if (functions.length) lines.push("Function of non-speech content to communication:", ...functions.map(e => `(${label(e.cue)}) ${e.function.trim()}`));
  return lines.join("\n");
}
export function questionReadyError(q) {
  if (!q.prompt.trim()) return "Enter a question before marking it Ready.";
  if (q.options.length < 2 || q.options.some(o => !o.text.trim())) return "Ready questions need at least two nonempty answer options.";
  if (!q.options.some(o => o.id === q.correct_option_id)) return "Select the correct answer.";
  if (!q.required_modalities.length) return "Select at least one required modality. Audio-only integration is allowed.";
  if ((q.annotations || []).some(e => !e.content.trim() || !e.spans.length)) return "Each evidence line needs content and at least one time span before Ready.";
  return "";
}
export function validateQuestion(q, recordId = (value) => {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error("Question and option IDs must be UUIDs.");
  return value.toLowerCase();
}, { version = SCHEMA_VERSION, bounds = null } = {}) {
  object(q, "Question");
  if (!["draft", "ready"].includes(q.status)) throw new Error("Question status must be draft or ready.");
  if (!Array.isArray(q.options) || q.options.length > 26) throw new Error("A question supports up to 26 options.");
  const id = recordId(q.id, "Question ID");
  const options = q.options.map(o => { object(o, "Option"); return { id: recordId(o.id, "Option ID"), text: text(o.text, "Option", 5000) }; });
  if (new Set(options.map(o => o.id)).size !== options.length) throw new Error("Duplicate option IDs.");
  const correct = q.correct_option_id === null ? null : typeof q.correct_option_id === "string" ? q.correct_option_id.toLowerCase() : undefined;
  if (correct !== null && !options.some(o => o.id === correct)) throw new Error("Correct answer must reference an existing option.");
  const selection = (value, allowed, label) => {
    if (!Array.isArray(value) || value.length > allowed.length || new Set(value).size !== value.length || value.some(v => !allowed.includes(v))) throw new Error(`Invalid ${label}.`);
    return [...value];
  };
  // Files before 1.5 may still use the cues that 1.5 split; they are renamed to the defaults and de-duplicated.
  const legacy = version !== SCHEMA_VERSION;
  const known = (cue) => Boolean(cueModality(cue)) || (legacy && Object.hasOwn(LEGACY_CUE_RENAMES, cue));
  const migrate = (cue) => legacy && Object.hasOwn(LEGACY_CUE_RENAMES, cue) ? LEGACY_CUE_RENAMES[cue] : cue;
  const modalities = selection(q.required_modalities, Object.keys(MODALITIES), "required modalities");
  const allowed = Object.keys(ALL_CUES).concat(legacy ? Object.keys(LEGACY_CUE_RENAMES) : []).filter(cue => modalities.includes(cueModality(migrate(cue))));
  const listed = selection(q.evidence_cues, allowed, "evidence cues or parent modality");
  const cues = [...new Set(listed.map(migrate))];
  // Evidence spans arrived in 1.4; older questions migrate with none.
  const annotations = ["1.4", SCHEMA_VERSION].includes(version)
    ? validateEvidence(q.annotations, listed, bounds, recordId, known).map(e => ({ ...e, cue: migrate(e.cue) })) : [];
  const result = { id, prompt: text(q.prompt, "Question", 10000), options, correct_option_id: correct,
    required_modalities: modalities, evidence_cues: cues, annotations, rationale: text(q.rationale, "Rationale", 20000), status: q.status,
    created_at: timestamp(q.created_at, "Question creation time"), updated_at: timestamp(q.updated_at, "Question update time") };
  const error = questionReadyError(result);
  if (result.status === "ready" && error) throw new Error(error);
  return result;
}
function validateEvidence(value, cues, bounds, recordId, known = cueModality) {
  if (!Array.isArray(value) || value.length > LIMITS.evidencePerQuestion) throw new Error(`Question annotations must be an array with at most ${LIMITS.evidencePerQuestion} evidence lines.`);
  return value.map((e) => {
    object(e, "Evidence");
    if (!known(e.cue)) throw new Error("Invalid evidence cue.");
    if (!cues.includes(e.cue)) throw new Error("Each evidence line's cue must also be selected in the question's evidence cues.");
    if (!Array.isArray(e.spans) || e.spans.length > LIMITS.spansPerEvidence) throw new Error(`Evidence spans must be an array with at most ${LIMITS.spansPerEvidence} spans.`);
    const spans = e.spans.map((s) => {
      object(s, "Evidence span");
      const start = seconds(s.start_seconds, "Span start");
      const end = seconds(s.end_seconds, "Span end");
      if (end <= start) throw new Error("Each evidence span must end after it starts.");
      if (bounds && (start < bounds.start || end > bounds.end)) throw new Error("Evidence spans must lie within their clip.");
      return { start_seconds: start, end_seconds: end };
    });
    return { id: recordId(e.id, "Evidence ID"), cue: e.cue, content: text(e.content, "Evidence content", 5000), spans, function: text(e.function, "Evidence function", 2000) };
  });
}
function validateClipQA(clip, version, recordId) {
  if (version === "1.0") return { subtitle_status: "unknown", questions: [] };
  if (!Object.hasOwn(SUBTITLE_STATUSES, clip.subtitle_status)) throw new Error("Invalid clip subtitle status.");
  if (!Array.isArray(clip.questions) || clip.questions.length > 100) throw new Error("A clip supports up to 100 questions.");
  const bounds = { start: seconds(clip.start_seconds, "Clip start"), end: seconds(clip.end_seconds, "Clip end") };
  return { subtitle_status: clip.subtitle_status, questions: clip.questions.map(q => validateQuestion(q, recordId, { version, bounds })) };
}

/* Library filters: pure helpers so the sidebar and tests share one definition. */
const annotatorKey = (annotator) => JSON.stringify([annotator?.id ?? "", annotator?.name ?? ""]);

/** Distinct clip annotators (video collectors), sorted by label; unattributed clips get label "". */
export function projectAnnotators(videos) {
  const found = new Map();
  for (const video of videos) {
    for (const clip of video.clips) found.set(annotatorKey(clip.annotator), annotatorLabel(clip.annotator));
  }
  return [...found].map(([key, label]) => ({ key, label }))
    .sort((a, b) => (a.label === "") - (b.label === "") || a.label.localeCompare(b.label));
}

export const QUESTION_STATUS_FILTERS = {
  "has-drafts": "Has Draft questions",
  "all-ready": "All questions Ready",
  "missing-questions": "Clips without questions",
  "no-clips": "No clips yet",
};

/** Distinct nonempty clip reference IDs of a video, in clip time order. */
export function videoRefIds(video) {
  const clips = [...video.clips].sort((a, b) => a.start_seconds - b.start_seconds || a.end_seconds - b.end_seconds);
  return [...new Set(clips.map((clip) => clip.ref_id).filter(Boolean))];
}

/** Other clips in the project already using this reference ID (case-insensitive). */
export function refIdConflicts(videos, ref, exceptClipId = null) {
  const needle = ref.trim().toLocaleLowerCase();
  if (!needle) return [];
  return videos.flatMap((video) => video.clips).filter((clip) => clip.id !== exceptClipId && clip.ref_id.toLocaleLowerCase() === needle);
}

/** Library scenario filter value for videos with a clip that has no scenario category yet. */
export const NO_SCENARIO = "none";

/**
 * Keep videos matching every active filter: title/YouTube ID/reference ID text, annotator key, question status,
 * and scenario (a clip with that category, or NO_SCENARIO for a clip with none).
 */
export function filterVideos(videos, { query = "", annotator = "", status = "", scenario = "" } = {}) {
  const needle = query.trim().toLocaleLowerCase();
  return videos.filter((video) => {
    if (needle && !`${video.title} ${video.video_id} ${videoRefIds(video).join(" ")}`.toLocaleLowerCase().includes(needle)) return false;
    if (annotator && !video.clips.some((clip) => annotatorKey(clip.annotator) === annotator)) return false;
    if (scenario && !video.clips.some((clip) => scenario === NO_SCENARIO ? !clip.scenarios.length : clip.scenarios.includes(scenario))) return false;
    const questions = video.clips.flatMap((clip) => clip.questions);
    if (status === "has-drafts") return questions.some((q) => q.status === "draft");
    if (status === "all-ready") return questions.length > 0 && questions.every((q) => q.status === "ready");
    if (status === "missing-questions") return video.clips.some((clip) => !clip.questions.length);
    if (status === "no-clips") return !video.clips.length;
    return true;
  });
}
