/**
 * Browse view: OmniTalk QA submission files (JSONL). It keeps its own state and its own localStorage keys and never
 * reads or writes the Annotate view's project storage. Format rules live in jsonl.js.
 */
import * as J from "./jsonl.js";
import * as E from "./evidence.js";
import { pageOptions } from "./core.js";

const $ = (id) => document.getElementById(id);
export const BROWSE_KEYS = { datasets: "omnitalk.browse.datasets.v1", prefs: "omnitalk.browse.prefs.v1", drive: "omnitalk.browse.drive.v1", evidence: "omnitalk.browse.evidence.v1" };
/** Characters the Browse keys may use together, so the Annotate view keeps most of the browser's ~5 MB quota. */
export const STORAGE_BUDGET = 1_500_000;
const SOURCES = { drive: "Drive", youtube: "YouTube", local: "Local file" };
const VIDEO_EXTENSIONS = /\.(mp4|m4v|mov|webm|mkv)$/i;
// Display options from the address (core.js): ?functions=off and ?ids=off. They change what the page shows, never the data.
const OPTIONS = pageOptions(typeof location === "undefined" ? "" : location.search);

let datasets = [];
let activeId = null;
let prefs = { view: "annotate", tab: "questions", hide_answers: false, list_collapsed: false, active_id: null, sources: {} };
let drive = { map: {}, name: "", imported_at: null };
// One evidence annotation file for all QA files, joined to the open one by question_id. The text is stored as read.
const NO_EVIDENCE = { name: "", imported_at: null, text: "", parsed: null };
let evidence = NO_EVIDENCE;
let evidenceStamp = 0; // changes on every import or clear, so the player and the evidence panel are rebuilt
const localClips = new Map(); // video_clip_id -> { name, url }; object URLs only live as long as this page
const history = new Map(); // dataset ID -> [{ index, raw }], most recent last; not saved
const selection = new Map(); // dataset ID -> selected line index
const filters = { query: "", scenario: "", status: "", evidence: "" };
let validation = { problems: [], summary: { lines: 0, errorLines: 0, warningLines: 0, byRule: {} } };
let storageBlocked = false;
let datasetsUnsaved = ""; // the warning to keep showing while the QA files on this page are newer than the stored copy
const stored = new Map();
let rawEditing = false;
let formTarget = null; // { id, index } of the line the detail form was built for
let videoKey = null;
let toastTimer;

/* ---------- Small DOM helpers (same patterns as app.js) ---------- */

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(label, handler, className = "button secondary") {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}
function link(label, href) {
  const node = el("a", "subtle-link", label);
  node.href = href;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}
function toast(message, error = false) {
  clearTimeout(toastTimer);
  $("browse-toast-message").textContent = message;
  $("browse-toast").classList.toggle("error", error);
  $("browse-toast").hidden = false;
  toastTimer = setTimeout(() => { $("browse-toast").hidden = true; }, 5000);
}
function confirmAction(title, message, acceptLabel) {
  const dialog = $("browse-confirm");
  if (dialog.open) return Promise.resolve(false);
  $("browse-confirm-title").textContent = title;
  $("browse-confirm-message").textContent = message;
  $("browse-confirm-accept").textContent = acceptLabel;
  return new Promise((resolve) => {
    let accepted = false;
    $("browse-confirm-accept").onclick = () => { accepted = true; dialog.close(); };
    $("browse-confirm-cancel").onclick = () => dialog.close();
    dialog.addEventListener("close", () => resolve(accepted), { once: true });
    dialog.showModal();
  });
}
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/* ---------- Storage: only the Browse keys ---------- */

function warn(message) {
  $("browse-storage-warning").hidden = !message;
  $("browse-storage-warning-text").textContent = message || "";
}
/** A write that was not refused by its caller failed: say so, and remember it when it was the QA files. */
function unsaved(key, message) {
  if (key === BROWSE_KEYS.datasets) datasetsUnsaved = message;
  warn(message);
}
function readKey(key) {
  const raw = localStorage.getItem(key);
  stored.set(key, raw);
  return raw;
}
const browseSize = (key, raw) => Object.values(BROWSE_KEYS).reduce((total, name) => total + ((name === key ? raw : stored.get(name)) ?? "").length, 0);

/** Save one Browse key. With `soft`, a full quota or budget just returns false so the caller can refuse the change. */
function writeKey(key, value, { soft = false } = {}) {
  if (storageBlocked) return false;
  const raw = JSON.stringify(value);
  try {
    if (key !== BROWSE_KEYS.prefs && localStorage.getItem(key) !== (stored.get(key) ?? null)) {
      storageBlocked = true;
      warn("Another tab changed the Browse data. Saving is paused here so neither overwrites the other. Export your QA files, then reload.");
      return false;
    }
    if (key !== BROWSE_KEYS.prefs && browseSize(key, raw) > STORAGE_BUDGET) {
      if (!soft) unsaved(key, "QA files use all the browser space set aside for Browse. This change is kept on this page only: export the file, then remove a QA file you no longer need.");
      return false;
    }
    localStorage.setItem(key, raw);
    stored.set(key, raw);
    if (key === BROWSE_KEYS.datasets) datasetsUnsaved = "";
    if (!storageBlocked) warn(datasetsUnsaved); // a saved preference must not hide the warning about unsaved QA files
    return true;
  } catch {
    if (!soft) unsaved(key, "Browser storage is unavailable or full. Browse changes are kept on this page only; export your QA files.");
    return false;
  }
}

const storedLine = (line) => (line.raw === line.original ? { n: line.number, o: line.original } : { n: line.number, o: line.original, c: line.raw });
const datasetsPayload = (list = datasets) => ({ version: 1, datasets: list.map((item) => ({ id: item.id, name: item.name, imported_at: item.imported_at, eol: item.eol, lines: item.lines.map(storedLine) })) });
const persist = (options) => writeKey(BROWSE_KEYS.datasets, datasetsPayload(), options);
function savePrefs() {
  prefs.active_id = activeId;
  writeKey(BROWSE_KEYS.prefs, prefs, { soft: true }); // a view preference; losing it is harmless
}

function restoreDataset(item) {
  if (typeof item?.id !== "string" || typeof item.name !== "string" || !Array.isArray(item.lines)) throw new Error("Unreadable QA file entry.");
  const lines = item.lines.map(({ n, o, c }) => {
    if (!Number.isInteger(n) || typeof o !== "string" || (c !== undefined && typeof c !== "string")) throw new Error("Unreadable QA line.");
    const raw = c ?? o;
    return { number: n, original: o, raw, ...J.parseLine(raw) };
  });
  return { id: item.id, name: item.name, imported_at: item.imported_at ?? null, eol: item.eol === "\r\n" ? "\r\n" : "\n", lines, style: J.detectStyle(lines) };
}

function restore() {
  try {
    const raw = readKey(BROWSE_KEYS.prefs);
    if (raw) prefs = { ...prefs, ...JSON.parse(raw) };
    if (typeof prefs.sources !== "object" || !prefs.sources) prefs.sources = {};
  } catch { /* Preferences are optional. */ }
  try {
    const raw = readKey(BROWSE_KEYS.drive);
    if (raw) {
      const value = JSON.parse(raw);
      drive = { map: J.parseDriveMapping(value.map ?? {}).map, name: String(value.name ?? ""), imported_at: value.imported_at ?? null };
    }
  } catch { /* An unreadable mapping is left untouched; import it again. */ }
  try {
    const raw = readKey(BROWSE_KEYS.evidence);
    if (raw) {
      const value = JSON.parse(raw);
      if (typeof value?.text === "string" && value.text) evidence = { name: String(value.name ?? ""), imported_at: value.imported_at ?? null, text: value.text, parsed: E.parseEvidenceJsonl(value.text) };
    }
  } catch { /* An unreadable evidence entry is left untouched; import the file again. */ }
  try {
    const raw = readKey(BROWSE_KEYS.datasets);
    if (raw) {
      const value = JSON.parse(raw);
      if (value?.version !== 1 || !Array.isArray(value.datasets)) throw new Error("Unsupported Browse storage.");
      datasets = value.datasets.map(restoreDataset);
    }
  } catch {
    storageBlocked = true;
    warn("The saved QA files could not be read. Their browser data is untouched and saving is paused; import the original files again in another browser profile, or export what is on this page.");
  }
  activeId = datasets.some((item) => item.id === prefs.active_id) ? prefs.active_id : datasets[0]?.id ?? null;
}

/* ---------- State helpers ---------- */

const current = () => datasets.find((item) => item.id === activeId) ?? null;
const currentIndex = () => {
  const dataset = current();
  if (!dataset) return null;
  const index = selection.get(dataset.id);
  return Number.isInteger(index) && dataset.lines[index] ? index : null;
};
const currentLine = () => { const index = currentIndex(); return index === null ? null : current().lines[index]; };
const sourceKey = (dataset, line) => `${dataset.id}:${line.number}`;
const revalidate = () => { validation = J.validateDataset(current()?.lines ?? []); };

/* ---------- ?ids=off: neutral labels in place of IDs and file names (display only) ---------- */

const ID_RULES = new Set(["clip_id", "question_id", "question_id_form", "clip_consistent"]);

/** Per line of a dataset: the number of its clip in file order and of its question within that clip. */
function neutralNumbers(dataset) {
  const clips = new Map();
  const perClip = new Map();
  return dataset.lines.map((line) => {
    const clip = typeof line.data?.video_clip_id === "string" && line.data.video_clip_id ? line.data.video_clip_id : null;
    if (clip === null) return null;
    if (!clips.has(clip)) clips.set(clip, clips.size + 1);
    perClip.set(clip, (perClip.get(clip) ?? 0) + 1);
    return { clip: clips.get(clip), question: perClip.get(clip) };
  });
}
let neutralCache = { key: null, numbers: [] };
function neutralFor(dataset, line) {
  const key = `${dataset.id}:${dataset.lines.map((item) => item.data?.video_clip_id ?? "").join("\u0000")}`;
  if (neutralCache.key !== key) neutralCache = { key, numbers: neutralNumbers(dataset) };
  return neutralCache.numbers[dataset.lines.indexOf(line)] ?? null;
}
/** What the page calls a question: its question_id, or with ?ids=off "Clip 3 · Q1". */
function questionLabel(dataset, line) {
  if (OPTIONS.ids) return typeof line.data?.question_id === "string" && line.data.question_id ? line.data.question_id : `Line ${line.number}`;
  const numbers = neutralFor(dataset, line);
  return numbers ? `Clip ${numbers.clip} · Q${numbers.question}` : `Line ${line.number}`;
}
/** What the page calls a line's clip: its video_clip_id, or with ?ids=off "Clip 3". */
function clipLabel(dataset, line) {
  if (OPTIONS.ids) return typeof line.data?.video_clip_id === "string" ? line.data.video_clip_id : "";
  const numbers = neutralFor(dataset, line);
  return numbers ? `Clip ${numbers.clip}` : "";
}
const chooseLabel = (sources) => (OPTIONS.ids ? `Choose ${sources.clip || "clip"}.mp4` : "Choose the clip file");
const fileLabel = (dataset) => (OPTIONS.ids ? dataset.name : `QA file ${datasets.indexOf(dataset) + 1}`);
const evidenceLabel = () => (OPTIONS.ids ? evidence.name : "the evidence file");

/* ---------- Import, export, remove ---------- */

function uniqueName(name) {
  const names = new Set(datasets.map((item) => item.name));
  if (!names.has(name)) return name;
  const [, stem, ext] = /^(.*?)(\.[^.]*)?$/.exec(name);
  let n = 2;
  while (names.has(`${stem} (${n})${ext ?? ""}`)) n += 1;
  return `${stem} (${n})${ext ?? ""}`;
}

function fileReport(name, parsed) {
  const parts = [`${name}: ${plural(parsed.lines.length, "line")}`];
  if (parsed.malformed.length) parts.push(`not readable as a JSON object: ${parsed.malformed.map((item) => `line ${item.number} (${item.error})`).join("; ")}`);
  if (parsed.blank.length) parts.push(`blank ${parsed.blank.length === 1 ? "line" : "lines"} ${parsed.blank.join(", ")} skipped`);
  if (parsed.bom) parts.push("byte order mark removed");
  return parts.join(" · ");
}

function showReport(lines, error = false) {
  // The report names files and IDs, so with ?ids=off only its outcome is shown.
  if (!OPTIONS.ids && lines.length) lines = [`Import finished${error ? " with problems" : ""}. The report names files and IDs, so it is not shown while ids=off is in the address.`];
  $("browse-import-report").hidden = !lines.length;
  $("browse-import-report").classList.toggle("error", error);
  $("browse-import-report-text").replaceChildren(...lines.map((line) => el("p", "", line)));
}

async function importFiles(fileList, { localFallback = null } = {}) {
  const files = [...fileList || []];
  if (!files.length) return;
  const videos = files.filter((file) => VIDEO_EXTENSIONS.test(file.name) || file.type.startsWith("video/"));
  const mappings = files.filter((file) => !videos.includes(file) && /\.json$/i.test(file.name));
  const jsonl = files.filter((file) => !videos.includes(file) && !mappings.includes(file));
  const report = [];
  let error = false;
  if (jsonl.length) {
    if (jsonl.some((file) => file.size > 20 * 1024 * 1024) && !await confirmAction("Import a large file?", "A selected file is larger than 20 MB. Browse keeps QA files in browser storage, which usually holds only a few MB.", "Read files")) return;
    const fresh = [];
    const texts = new Map();
    for (const file of jsonl) texts.set(file, await file.text());
    // An evidence annotation file is recognised by its shape and joined to the QA files instead of opening as one.
    const evidenceFiles = jsonl.filter((file) => E.looksLikeEvidence(texts.get(file)));
    for (const file of jsonl.filter((item) => !evidenceFiles.includes(item))) {
      const parsed = J.parseJsonl(texts.get(file));
      if (!parsed.lines.length) { report.push(`${file.name}: no lines to import; skipped.`); error = true; continue; }
      fresh.push({ id: globalThis.crypto.randomUUID(), name: uniqueName(file.name), imported_at: new Date().toISOString(), eol: parsed.eol, lines: parsed.lines, style: J.detectStyle(parsed.lines) });
      report.push(fileReport(fresh.at(-1).name, parsed));
      if (parsed.malformed.length) error = true;
    }
    if (fresh.length) {
      if (!writeKey(BROWSE_KEYS.datasets, datasetsPayload([...datasets, ...fresh]), { soft: true })) {
        toast(storageBlocked ? "Import failed: saving is paused (see the warning above)." : "Import failed: the file does not fit in the browser space set aside for Browse. Remove a QA file first.", true);
        return;
      }
      datasets.push(...fresh);
      activeId = fresh[0].id;
      rawEditing = false;
      clearFilters();
      savePrefs();
      if (fresh.length > 1) report.push(`Loaded ${fresh.length} files; use the file selector to switch between them.`);
    }
    if (evidenceFiles.length) {
      const [file, ...rest] = evidenceFiles;
      const result = importEvidence(file.name, texts.get(file));
      report.push(...result.report);
      if (result.error) error = true;
      if (rest.length) { report.push(`Only one evidence file is kept at a time; skipped ${rest.map((item) => item.name).join(", ")}.`); error = true; }
    }
  }
  for (const file of mappings) {
    try { report.push(await importDrive(file)); } catch (problem) { report.push(`${file.name}: ${problem.message}`); error = true; }
  }
  if (videos.length) report.push(addLocalClips(videos, localFallback));
  showReport(report, error);
  renderAll();
}

async function importDrive(file) {
  let value;
  try { value = JSON.parse((await file.text()).replace(/^﻿/, "")); } catch { throw new Error("not valid JSON."); }
  const result = J.parseDriveMapping(value);
  const count = Object.keys(result.map).length;
  if (!count) throw new Error("no clip with a Drive file ID found. Expected { \"Demo-001\": \"<file ID>\" } or a Drive listing with Demo-001.mp4 titles.");
  const next = { map: { ...drive.map, ...result.map }, name: file.name, imported_at: new Date().toISOString() };
  if (!writeKey(BROWSE_KEYS.drive, next, { soft: true })) throw new Error("could not be saved in browser storage.");
  drive = next;
  const parts = [`Drive mapping ${file.name}: ${plural(count, "clip")}`];
  if (result.skipped.length) parts.push(`skipped ${result.skipped.length} ${result.skipped.length === 1 ? "entry" : "entries"} that are not .mp4 files or have no valid ID (${result.skipped.slice(0, 5).join(", ")}${result.skipped.length > 5 ? ", …" : ""})`);
  if (result.duplicates.length) parts.push(`listed more than once, last ID used: ${result.duplicates.join(", ")}`);
  return parts.join(" · ");
}

/** Store an evidence file (replacing the previous one) and describe how it joins the open QA file. */
function importEvidence(name, text) {
  const parsed = E.parseEvidenceJsonl(text);
  if (!parsed.records.length) return { error: true, report: [`${name}: no evidence record found (${plural(parsed.read, "line")} read, none with a question_id and an evidence_annotations list); nothing was changed.`] };
  const next = { name, imported_at: new Date().toISOString(), text };
  if (!writeKey(BROWSE_KEYS.evidence, next, { soft: true })) {
    return { error: true, report: [storageBlocked ? `${name}: not imported; saving is paused (see the warning above).` : `${name}: not imported; it does not fit in the browser space set aside for Browse. Remove a QA file first.`] };
  }
  const replaced = evidence.parsed && evidence.name ? evidence.name : "";
  evidence = { ...next, parsed };
  evidenceStamp += 1;
  const lines = evidenceReport();
  if (replaced) lines.push(`Replaced the evidence file ${replaced}.`);
  return { error: parsed.invalid.length > 0 || parsed.duplicates.length > 0, report: lines };
}

const listIds = (ids, limit = 40) => `${ids.slice(0, limit).join(", ")}${ids.length > limit ? `, … ${ids.length - limit} more` : ""}`;

/** Lines for the import report: what was read, what is not valid, and how the ids join the open QA file. */
function evidenceReport() {
  const { parsed, name } = evidence;
  if (!parsed) return [];
  const dataset = current();
  const parts = [`Evidence annotations ${name}: ${plural(parsed.read, "line")} read`, `${parsed.records.length} ${parsed.records.length === 1 ? "question" : "questions"}`];
  parts.push(parsed.invalid.length ? `${parsed.invalid.length} not valid: ${parsed.invalid.slice(0, 8).map((item) => `line ${item.number} (${item.error})`).join("; ")}${parsed.invalid.length > 8 ? "; …" : ""}` : "0 not valid");
  if (parsed.duplicates.length) parts.push(`question_id listed again, first line used: ${parsed.duplicates.map((item) => `${item.question_id} on line ${item.number}`).join(", ")}`);
  const lines = [parts.join(" · ")];
  if (!dataset) {
    lines.push("No QA file is open; questions are matched by question_id when you open one.");
    return lines;
  }
  const join = E.joinEvidence(parsed, dataset.lines);
  lines.push(`${join.matched.length} of ${parsed.records.length} question_ids match ${dataset.name} (${plural(join.qaQuestions, "question")} there; ids are compared exactly).`);
  if (join.unmatched.length) {
    lines.push(`Not in ${dataset.name}: ${join.unmatched.map((item) => item.question_id).join(", ")}.`);
    const similar = join.unmatched.filter((item) => item.similar);
    if (similar.length) lines.push(`Differ only in case, “-” or “_”: ${listIds(similar.map((item) => `${item.question_id} ≈ ${item.similar}`), 10)}. Ids are not changed; fix them in the file if they are the same question.`);
  }
  const problems = parsed.records.filter((record) => shownProblems(record).length);
  if (problems.length) lines.push(`${plural(problems.reduce((total, record) => total + shownProblems(record).length, 0), "problem")} in the rows of ${plural(problems.length, "question")} (${listIds(problems.map((record) => record.question_id), 10)}); each question lists its own.`);
  const outside = E.spansOutsideClips(parsed, dataset.lines);
  if (outside.length) lines.push(`${plural(outside.length, "span")} ${outside.length === 1 ? "reaches" : "reach"} past the clip end: ${listIds(outside.map((item) => `${item.question_id} row ${item.row}`), 10)}.`);
  return lines;
}

function addLocalClips(files, fallbackClip) {
  const clips = new Set(datasets.flatMap((item) => item.lines.map((line) => line.data?.video_clip_id).filter((id) => typeof id === "string")));
  const matched = [];
  const unmatched = [];
  for (const file of files) {
    const base = file.name.replace(/\.[^.]+$/, "");
    const clip = clips.has(base) ? base : files.length === 1 && fallbackClip ? fallbackClip : null;
    if (!clip) { unmatched.push(file.name); continue; }
    if (localClips.has(clip)) URL.revokeObjectURL(localClips.get(clip).url);
    localClips.set(clip, { name: file.name, url: URL.createObjectURL(file) });
    matched.push(clip === base ? clip : `${file.name} → ${clip}`);
  }
  videoKey = null;
  const parts = [`Local clips: ${matched.length ? matched.join(", ") : "none matched"}`];
  if (unmatched.length) parts.push(`no question uses ${unmatched.join(", ")} (name files <video_clip_id>.mp4)`);
  return parts.join(" · ");
}

async function exportCurrent() {
  const dataset = current();
  if (!dataset) return;
  const { errorLines } = validation.summary;
  if (errorLines && !await confirmAction("Export a file with errors?", `${plural(errorLines, "line")} still ${errorLines === 1 ? "has" : "have"} errors. The export keeps them as they are.`, "Export anyway")) return;
  const blob = new Blob([J.exportJsonl(dataset)], { type: "application/x-ndjson;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = /\.jsonl$/i.test(dataset.name) ? dataset.name : `${dataset.name.replace(/\.[^.]*$/, "")}.jsonl`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("JSONL prepared. Your browser handles the download location.");
}

async function removeCurrent() {
  const dataset = current();
  if (!dataset) return;
  const edited = dataset.lines.filter(J.isEdited).length;
  if (!await confirmAction("Remove this QA file?", `Remove “${fileLabel(dataset)}” (${plural(dataset.lines.length, "line")}) from browser storage?${edited ? ` Its ${plural(edited, "edited line")} will be lost unless you export first.` : ""} The Annotate view and files on your computer are not changed.`, "Remove file")) return;
  const rest = datasets.filter((item) => item !== dataset);
  if (!writeKey(BROWSE_KEYS.datasets, datasetsPayload(rest)) && !storageBlocked) return;
  datasets = rest;
  history.delete(dataset.id);
  selection.delete(dataset.id);
  for (const key of Object.keys(prefs.sources)) if (key.startsWith(`${dataset.id}:`)) delete prefs.sources[key];
  activeId = datasets[0]?.id ?? null;
  rawEditing = false;
  clearFilters();
  savePrefs();
  renderAll();
  toast("QA file removed from browser storage");
}

/* ---------- Editing ---------- */

function commit(change, { rebuild = false } = {}) {
  const dataset = current();
  const index = currentIndex();
  if (!dataset || index === null) return;
  if (formTarget?.id !== dataset.id || formTarget.index !== index) { renderDetail(); renderVideo(); return; } // never edit a line the form does not show
  const line = dataset.lines[index];
  const before = line.raw;
  try { J.editLine(line, change, dataset.style); } catch (problem) { toast(problem.message, true); return; }
  if (line.raw === before) return;
  remember(dataset, index, before);
  afterEdit(rebuild);
}

function remember(dataset, index, raw) {
  const list = history.get(dataset.id) ?? [];
  list.push({ index, raw });
  if (list.length > 200) list.shift();
  history.set(dataset.id, list);
}

function afterEdit(rebuild) {
  persist();
  revalidate();
  renderSummary();
  renderList();
  renderStats();
  if (rebuild) renderDetail(); else refreshDetail();
  renderVideo();
}

function undo() {
  const dataset = current();
  const entry = history.get(dataset?.id)?.pop();
  if (!entry) return;
  J.setLineRaw(dataset.lines[entry.index], entry.raw);
  selection.set(dataset.id, entry.index);
  rawEditing = false;
  afterEdit(true);
  toast(`Undid the last edit on line ${dataset.lines[entry.index].number}`);
}

function revertLine() {
  const dataset = current();
  const index = currentIndex();
  const line = currentLine();
  if (!line || !J.isEdited(line)) return;
  remember(dataset, index, line.raw);
  J.setLineRaw(line, line.original);
  rawEditing = false;
  afterEdit(true);
  toast(`Line ${line.number} reverted to the imported text`);
}

function saveRaw(text) {
  const dataset = current();
  const index = currentIndex();
  const line = currentLine();
  const value = text.replace(/\r?\n/g, " ").trim();
  if (!value) { toast("A line cannot be empty. Revert it instead.", true); return; }
  if (value !== line.raw) {
    remember(dataset, index, line.raw);
    J.setLineRaw(line, value);
  }
  rawEditing = line.data === undefined;
  afterEdit(true);
}

/* ---------- Rendering ---------- */

function renderStats() {
  $("browse-export").disabled = !current();
  $("browse-undo").disabled = !(history.get(activeId)?.length);
}

function renderPicker() {
  $("browse-dataset").hidden = !datasets.length;
  $("browse-remove-dataset").hidden = !current();
  $("browse-dataset").replaceChildren(...datasets.map((item) => {
    const option = el("option", "", `${fileLabel(item)} · ${plural(item.lines.length, "line")}`);
    option.value = item.id;
    return option;
  }));
  if (activeId) $("browse-dataset").value = activeId;
}

function renderSources() {
  const count = Object.keys(drive.map).length;
  const dataset = current();
  const clips = dataset ? [...new Set(dataset.lines.map((line) => line.data?.video_clip_id).filter((id) => typeof id === "string"))] : [];
  const matched = clips.filter((clip) => Object.hasOwn(drive.map, clip)).length;
  $("browse-drive-status").textContent = count ? `Drive: ${plural(count, "clip")}${dataset ? ` · ${matched} of ${plural(clips.length, "clip")} in this file` : ""}` : "No Drive mapping";
  $("browse-drive-status").title = drive.name && OPTIONS.ids ? `From ${drive.name}` : "";
  $("browse-drive-clear").hidden = !count;
  $("browse-local-status").textContent = localClips.size ? `${plural(localClips.size, "local clip")} (until reload)` : "No local clips";
  const records = evidence.parsed?.records.length ?? 0;
  const inFile = dataset && evidence.parsed ? E.joinEvidence(evidence.parsed, dataset.lines).matched.length : 0;
  $("browse-evidence-status").textContent = evidence.parsed ? `Evidence: ${plural(records, "question")}${dataset ? ` · ${inFile} in this file` : ""}` : "No evidence file";
  $("browse-evidence-status").title = evidence.name && OPTIONS.ids ? `From ${evidence.name}` : "";
  $("browse-evidence-clear").hidden = !evidence.parsed;
}

/** A record's row problems as the page lists them: without those about function labels when the labels are hidden. */
const shownProblems = (record) => (OPTIONS.functions ? record.problems : record.problems.filter((message) => !record.functionProblems.includes(message)));

/** The evidence record of a QA line, joined by exact question_id. */
const evidenceFor = (line) => (evidence.parsed && typeof line?.data?.question_id === "string" ? evidence.parsed.byId.get(line.data.question_id) ?? null : null);
const EVIDENCE_FILTERS = { "": "With or without evidence", with: "With evidence", without: "Without evidence" };

function renderFilters() {
  $("browse-scenario").replaceChildren(...[["", "All scenarios"], ...J.SCENARIO_NAMES.map((name) => [name, name])].map(([value, label]) => {
    const option = el("option", "", label);
    option.value = value;
    return option;
  }));
  $("browse-status").replaceChildren(...Object.entries(J.STATUS_FILTERS).map(([value, label]) => {
    const option = el("option", "", label);
    option.value = value;
    return option;
  }));
  $("browse-evidence-filter").replaceChildren(...Object.entries(EVIDENCE_FILTERS).map(([value, label]) => {
    const option = el("option", "", label);
    option.value = value;
    return option;
  }));
  $("browse-evidence-filter").hidden = !evidence.parsed;
  if (!evidence.parsed) filters.evidence = "";
  $("browse-evidence-filter").value = filters.evidence;
  $("browse-search").value = filters.query;
  $("browse-scenario").value = filters.scenario;
  $("browse-status").value = filters.status;
  $("browse-hide-answers").checked = !!prefs.hide_answers;
  $("browse-view").classList.toggle("answers-hidden", !!prefs.hide_answers);
}

function clearFilters() { Object.assign(filters, { query: "", scenario: "", status: "", evidence: "" }); }

function renderSummary() {
  const { summary } = validation;
  const dataset = current();
  const edited = dataset ? dataset.lines.filter(J.isEdited).length : 0;
  const parts = [
    el("strong", "", plural(summary.lines, "line")),
    el("span", summary.errorLines ? "summary-error" : "summary-ok", `${summary.errorLines} with errors`),
    el("span", summary.warningLines ? "summary-warning" : "summary-ok", `${summary.warningLines} with warnings only`),
    el("span", edited ? "summary-edited" : "", plural(edited, "edited line")),
  ];
  const rules = J.RULES.filter((rule) => summary.byRule[rule.id]).map((rule) => {
    const chip = button(`${rule.id} × ${summary.byRule[rule.id]}`, () => { filters.status = rule.level === "error" ? "errors" : "warnings"; renderFilters(); applyFilters(); }, `rule-chip ${rule.level}`);
    chip.title = `${rule.level === "error" ? "Error" : "Warning"}: ${rule.text}`;
    return chip;
  });
  $("browse-summary").replaceChildren(el("div", "summary-counts"), ...(rules.length ? [el("div", "summary-rules")] : []));
  $("browse-summary").children[0].append(...parts);
  if (rules.length) $("browse-summary").children[1].append(...rules);
}

function lineBadges(line, problems) {
  const errors = problems.filter((item) => item.level === "error").length;
  const warnings = problems.length - errors;
  const badges = [];
  if (errors) badges.push(el("span", "line-badge error", plural(errors, "error")));
  if (warnings) badges.push(el("span", "line-badge warning", plural(warnings, "warning")));
  if (J.isEdited(line)) badges.push(el("span", "line-badge edited", "Edited"));
  return badges;
}

/**
 * Render the question list. The selection only moves when `reselect` is set (the user changed a filter) or nothing
 * is selected; otherwise a selected line that no longer matches stays listed, so an edit never moves the selection
 * away from the form being edited. Returns true when the selection changed.
 */
function renderList({ reselect = false } = {}) {
  const dataset = current();
  if (!dataset) { $("browse-list").replaceChildren(); return false; }
  const matching = J.filterLines(dataset.lines, validation.problems, filters)
    .filter((lineIndex) => !filters.evidence || (filters.evidence === "with") === !!evidenceFor(dataset.lines[lineIndex]));
  const before = currentIndex();
  let index = before;
  if (index === null || (reselect && !matching.includes(index))) {
    index = matching[0] ?? null;
    if (index === null) selection.delete(dataset.id); else selection.set(dataset.id, index);
  }
  const shown = index !== null && !matching.includes(index) ? [...matching, index].sort((a, b) => a - b) : matching;
  const total = dataset.lines.length;
  $("browse-count").textContent = matching.length === total ? plural(total, "question") : `${matching.length} of ${plural(total, "question")}`;
  $("browse-list").replaceChildren(...shown.map((lineIndex) => {
    const line = dataset.lines[lineIndex];
    const data = line.data ?? {};
    const item = el("button", "browse-item");
    item.type = "button";
    item.dataset.index = String(lineIndex);
    if (lineIndex === index) item.setAttribute("aria-current", "true");
    const title = el("span", "browse-item-title", questionLabel(dataset, line));
    const meta = el("span", "browse-item-meta", line.data === undefined ? `Line ${line.number} · not readable` : [`Line ${line.number}`, Array.isArray(data.scenario) ? data.scenario.join(" + ") : ""].filter(Boolean).join(" · "));
    const text = el("span", "browse-item-text", line.data === undefined ? line.raw.slice(0, 120) : String(data.question ?? "").slice(0, 160));
    const badges = el("span", "browse-item-badges");
    badges.append(...lineBadges(line, validation.problems[lineIndex] ?? []));
    const record = evidenceFor(line);
    if (record) {
      const badge = el("span", "line-badge evidence", `Evidence · ${record.rows.length}`);
      badge.title = `${plural(record.rows.length, "evidence row")} in ${evidenceLabel()}`;
      badges.append(badge);
    }
    item.append(title, meta, text, badges);
    item.addEventListener("click", () => select(lineIndex));
    return item;
  }));
  if (!matching.length) $("browse-list").append(el("p", "browse-list-empty", "No matching questions. Try another search or filter."));
  renderListBar();
  return index !== before;
}

/* The question list is a sidebar that collapses to a narrow rail; two arrows in the question's heading move through
   the listed questions whether the list is open or not. */
const listedIndexes = () => [...$("browse-list").querySelectorAll(".browse-item")].map((item) => Number(item.dataset.index));
let stepper = null; // the arrows and position text of the question on screen; rebuilt with the detail

function renderListBar() {
  const collapsed = !!prefs.list_collapsed;
  $("browse-grid").classList.toggle("list-collapsed", collapsed);
  $("browse-list-body").hidden = collapsed;
  const toggle = $("browse-list-toggle");
  const label = collapsed ? "Show the question list" : "Collapse the question list";
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.setAttribute("aria-label", label);
  toggle.title = label;
  if (!stepper) return;
  const listed = listedIndexes();
  const position = listed.indexOf(currentIndex());
  const total = current()?.lines.length ?? 0;
  stepper.position.textContent = position < 0 ? "" : `${position + 1} / ${listed.length}`;
  stepper.position.title = position < 0 ? "" : `Question ${position + 1} of ${listed.length}${listed.length === total ? "" : ` listed (${total} in the file)`}`;
  stepper.prev.disabled = position <= 0;
  stepper.next.disabled = position < 0 || position >= listed.length - 1;
}

/** The arrows that go to the listed question before and after this one, with "3 / 12" beside them. */
function buildStepper() {
  const root = el("div", "browse-step");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Move through the listed questions");
  const position = el("span", "browse-step-position");
  position.id = "browse-position";
  position.setAttribute("role", "status");
  const arrow = (id, text, label, direction) => {
    const node = button(text, () => step(direction));
    node.id = id;
    node.className = "browse-step-button";
    node.setAttribute("aria-label", label);
    node.title = label;
    return node;
  };
  const prev = arrow("browse-prev", "↑", "Previous question in the list", -1);
  const next = arrow("browse-next", "↓", "Next question in the list", 1);
  root.append(position, prev, next);
  return { root, position, prev, next };
}

function setListCollapsed(collapsed) {
  prefs.list_collapsed = collapsed;
  savePrefs();
  renderListBar();
  fitChoices(); // the columns changed width
}

/** Select the listed question before (-1) or after (+1) the shown one. */
function step(direction) {
  const listed = listedIndexes();
  const next = listed[listed.indexOf(currentIndex()) + direction];
  if (next !== undefined) select(next);
}

/** After a filter change: re-render the list and, only if the selection moved, the detail and player. */
function applyFilters() {
  if (renderList({ reselect: true })) { rawEditing = false; renderDetail(); renderVideo(); }
}

function select(index) {
  const dataset = current();
  if (!dataset) return;
  selection.set(dataset.id, index);
  rawEditing = false;
  for (const item of $("browse-list").querySelectorAll(".browse-item")) {
    if (item.dataset.index === String(index)) item.setAttribute("aria-current", "true"); else item.removeAttribute?.("aria-current");
  }
  renderListBar();
  renderDetail();
  renderVideo();
}

const fieldProblems = (field) => (validation.problems[currentIndex()] ?? []).filter((item) => item.field === field);

function errorsFor(field) {
  const box = el("div", "field-problems");
  box.dataset.errorsFor = field;
  return box;
}

function fillProblems(box, list) {
  // A message about IDs quotes them, so with ?ids=off it is replaced by the rule's own text.
  const text = (item) => (!OPTIONS.ids && ID_RULES.has(item.rule) ? `${J.RULES.find((rule) => rule.id === item.rule)?.text ?? "A problem with this line's IDs."} (rule ${item.rule})` : item.message);
  box.replaceChildren(...list.map((item) => el("p", `problem ${item.level}`, text(item))));
  box.hidden = !list.length;
}

function textField(label, key, { multiline = false, mono = false, hint = "" } = {}) {
  const line = currentLine();
  const value = line.data[key];
  const wrapper = el("div", `browse-field field-${key}`);
  const id = `browse-field-${key}`;
  const labelNode = el("label", "form-label", label);
  labelNode.htmlFor = id;
  if (hint) labelNode.append(el("span", "optional", hint));
  const input = el(multiline ? "textarea" : "input", mono ? "mono" : "");
  input.id = id;
  input.dataset.key = key;
  // Numbers show their text in the file (34.0 rather than 34).
  const written = typeof value === "number" ? J.scanMembers(line.raw)?.members.find((member) => member.key === key)?.rawValue : null;
  input.value = typeof value === "string" ? value : value === undefined ? "" : written ?? JSON.stringify(value);
  if (multiline) input.rows = 3;
  input.autocomplete = "off";
  input.spellcheck = !mono;
  input.addEventListener("change", () => {
    const text = multiline ? input.value : input.value.trim();
    commit((data) => {
      if (key === "duration") data[key] = /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : text;
      else data[key] = text;
    });
  });
  wrapper.append(labelNode, input, errorsFor(key));
  return wrapper;
}

function renderDetail() {
  const dataset = current();
  const line = currentLine();
  const detail = $("browse-detail");
  if (!dataset || !line) { stepper = null; detail.replaceChildren(el("p", "browse-list-empty", dataset ? "Select a question in the list." : "")); return; }
  const data = line.data;
  formTarget = { id: dataset.id, index: currentIndex() };
  const header = el("div", "browse-detail-heading");
  const titles = el("div");
  titles.append(el("span", "section-kicker", `Line ${line.number} of ${fileLabel(dataset)}`), el("h2", "browse-detail-title", questionLabel(dataset, line)));
  const badges = el("div", "browse-item-badges");
  badges.id = "browse-detail-badges";
  const actions = el("div", "browse-detail-actions");
  stepper = buildStepper();
  actions.append(stepper.root);
  renderListBar();
  const revert = button("Revert line", revertLine);
  revert.id = "browse-revert";
  revert.title = "Go back to the text this line had when the file was imported";
  actions.append(revert);
  // The line text shows the IDs, so with ?ids=off it is only offered for a line that cannot be read any other way.
  if (!OPTIONS.ids) rawEditing = false;
  if (data !== undefined && OPTIONS.ids) actions.append(button(rawEditing ? "Edit fields" : "Edit line text", () => { rawEditing = !rawEditing; renderDetail(); renderVideo(); }));
  header.append(titles, badges, actions);
  const lineProblems = el("div", "line-problems");
  lineProblems.id = "browse-line-problems";
  const video = el("div", "browse-video");
  video.id = "browse-video";
  // The video takes the left half; the question and its choices sit beside it; the line's other fields go below.
  const top = el("div", "browse-top");
  const qa = el("div", "browse-fields browse-qa");
  const body = el("div", "browse-fields");
  if (data === undefined || rawEditing) body.append(rawEditor(line));
  else {
    const fields = fieldEditors(data);
    qa.append(...fields.qa);
    const panel = el("div", "browse-field field-evidence");
    panel.id = "browse-evidence";
    qa.append(panel);
    body.append(...fields.info);
  }
  top.append(video, qa);
  const focusKey = document.activeElement?.dataset?.key;
  detail.replaceChildren(header, lineProblems, top, body);
  videoKey = null;
  refreshDetail();
  fitChoices();
  if (focusKey) detail.querySelector(`[data-key="${focusKey}"]`)?.focus();
}

function rawEditor(line) {
  const wrapper = el("div", "browse-raw");
  const label = el("label", "form-label", "Line text");
  label.htmlFor = "browse-raw-text";
  label.append(el("span", "optional", "One JSON object; saved as one line"));
  const input = el("textarea", "mono");
  input.id = "browse-raw-text";
  input.value = line.raw;
  input.rows = 8;
  input.spellcheck = false;
  const row = el("div", "browse-raw-actions");
  row.append(button("Save line text", () => saveRaw(input.value), "button primary"));
  if (line.data !== undefined) row.append(button("Cancel", () => { rawEditing = false; renderDetail(); renderVideo(); }));
  wrapper.append(label, input, row);
  return wrapper;
}

function fieldEditors(data) {
  const ids = el("div", "browse-row");
  ids.append(textField("Clip ID", "video_clip_id", { mono: true, hint: "video_clip_id" }), textField("Question ID", "question_id", { mono: true, hint: "question_id" }));
  const times = el("div", "browse-row three");
  const duration = textField("Duration", "duration", { mono: true, hint: "seconds" });
  const recompute = button("Recompute from times", () => {
    const value = J.expectedDuration(currentLine().data);
    if (value === null) return;
    commit((next) => { next.duration = value; });
    const input = $("browse-field-duration");
    if (input) input.value = J.scanMembers(currentLine().raw)?.members.find((member) => member.key === "duration")?.rawValue ?? String(currentLine().data.duration);
  }, "text-button recompute");
  recompute.id = "browse-recompute";
  duration.append(recompute);
  times.append(textField("Start time", "start_time", { mono: true, hint: "HH:MM:SS.mmm" }), textField("End time", "end_time", { mono: true, hint: "HH:MM:SS.mmm" }), duration);
  const scenario = el("div", "browse-field field-scenario");
  const scenarioLabel = el("span", "form-label", "Scenario");
  scenarioLabel.id = "browse-scenario-label";
  scenarioLabel.append(el("span", "optional", "1, at most 2"));
  const chips = el("div", "scenario-chips");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-labelledby", "browse-scenario-label");
  const known = Array.isArray(data.scenario) ? data.scenario : [];
  for (const name of [...J.SCENARIO_NAMES, ...known.filter((item) => !J.SCENARIO_NAMES.includes(item))]) {
    const chip = button(String(name), () => {
      commit((next) => {
        const list = Array.isArray(next.scenario) ? next.scenario : [];
        next.scenario = list.includes(name) ? list.filter((item) => item !== name) : [...list, name];
      });
      for (const other of chips.children) other.setAttribute("aria-pressed", String((currentLine().data.scenario ?? []).includes(other.dataset.scenario)));
    }, `scenario-chip${J.SCENARIO_NAMES.includes(name) ? "" : " unknown"}`);
    chip.dataset.scenario = name;
    chip.dataset.key = `scenario:${name}`;
    chip.setAttribute("aria-pressed", String(known.includes(name)));
    chips.append(chip);
  }
  scenario.append(scenarioLabel, chips, errorsFor("scenario"));
  return {
    qa: [textField("Question", "question", { multiline: true }), choicesEditor(data), errorsFor("correct_answer")],
    // With ?ids=off the two ID fields are left out: they would show the IDs, and a label must never be saved as one.
    info: [...(OPTIONS.ids ? [ids] : []), textField("YouTube URL", "url", { mono: true, hint: "url" }), times, scenario, extraKeys(data)],
  };
}

function choicesEditor(data) {
  const wrapper = el("div", "browse-field field-choices");
  const label = el("span", "form-label", "Choices");
  label.append(el("span", "optional answer-hint", "Select the correct answer"), el("span", "optional answer-hidden-note", "Answers hidden"));
  const list = el("div", "browse-choices");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", "Correct answer");
  const choices = data.choices !== null && typeof data.choices === "object" && !Array.isArray(data.choices) ? data.choices : null;
  if (!choices) {
    wrapper.append(label, el("p", "problem error", "choices is not an object. Use Edit line text to fix it."), errorsFor("choices"));
    return wrapper;
  }
  for (const [key, text] of Object.entries(choices)) {
    const row = el("div", "browse-choice");
    row.dataset.choice = key;
    if (key === data.correct_answer) row.classList.add("is-correct");
    const radio = el("input", "browse-answer");
    radio.type = "radio";
    radio.name = "browse-correct";
    radio.checked = key === data.correct_answer;
    radio.setAttribute("aria-label", `Choice ${key} is correct`);
    radio.dataset.key = `answer:${key}`;
    radio.addEventListener("change", () => {
      commit((next) => { next.correct_answer = key; });
      for (const other of list.children) other.classList.toggle("is-correct", other.dataset.choice === key);
    });
    const letter = el("span", "choice-letter", key);
    // A text area that grows with its text, so a long choice wraps and is read whole. It stays one line of text:
    // Enter finishes the edit and pasted line breaks become spaces.
    const input = el("textarea", "choice-text");
    input.rows = 1;
    input.value = typeof text === "string" ? text : JSON.stringify(text);
    input.dataset.key = `choice:${key}`;
    input.setAttribute("aria-label", `Choice ${key}`);
    input.addEventListener("input", () => fitTextarea(input));
    input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); input.blur?.(); } });
    input.addEventListener("change", () => {
      input.value = input.value.replace(/\s*\r?\n\s*/g, " ");
      fitTextarea(input);
      commit((next) => { next.choices[key] = input.value; });
    });
    const remove = button("", () => commit((next) => J.removeChoice(next, key), { rebuild: true }), "icon-button");
    remove.setAttribute("aria-label", `Remove choice ${key}`);
    remove.title = `Remove choice ${key}; later letters move up`;
    remove.innerHTML = '<svg class="icon"><use href="#i-close"/></svg>';
    row.append(radio, letter, input, el("span", "correct-tag", "Correct"), remove);
    list.append(row);
  }
  const add = button("+ Add choice", () => commit((next) => J.addChoice(next), { rebuild: true }), "text-button");
  add.disabled = Object.keys(choices).length >= 26;
  const actions = el("div", "browse-choice-actions");
  actions.append(add);
  if (!J.choicesInOrder(choices)) actions.append(button("Re-letter A, B, C…", () => commit((next) => J.reletterChoices(next), { rebuild: true }), "text-button"));
  wrapper.append(label, list, actions, errorsFor("choices"));
  return wrapper;
}

/** Make a text area as tall as its text. Needs the node in the page; does nothing where heights are not measured. */
function fitTextarea(node) {
  if (typeof node.scrollHeight !== "number" || !node.scrollHeight) return;
  node.style.height = "auto";
  node.style.height = `${node.scrollHeight}px`;
}
function fitChoices() {
  for (const node of $("browse-detail").querySelectorAll(".choice-text")) fitTextarea(node);
}

function extraKeys(data) {
  const extra = Object.keys(data).filter((key) => !J.FIELD_NAMES.includes(key));
  const wrapper = el("div", "browse-extra");
  if (!extra.length) return wrapper;
  wrapper.append(el("span", "form-label", "Other keys"));
  for (const key of extra) {
    const row = el("div", "browse-extra-row");
    row.append(el("span", "mono", key), el("span", "mono", JSON.stringify(data[key])));
    wrapper.append(row);
  }
  wrapper.append(el("p", "browse-note", "Kept unchanged on export. Use Edit line text to change them."));
  return wrapper;
}

/** Update problems, badges and buttons in place, without rebuilding inputs (so focus and typing are kept). */
function refreshDetail() {
  const line = currentLine();
  if (!line || !$("browse-line-problems")) return;
  const problems = validation.problems[currentIndex()] ?? [];
  $("browse-detail-badges")?.replaceChildren(...lineBadges(line, problems));
  if ($("browse-revert")) $("browse-revert").disabled = !J.isEdited(line);
  const general = problems.filter((item) => !item.field || !$("browse-detail").querySelector(`[data-errors-for="${item.field}"]`));
  fillProblems($("browse-line-problems"), general);
  for (const box of $("browse-detail").querySelectorAll(".field-problems")) fillProblems(box, problems.filter((item) => item.field === box.dataset.errorsFor));
  for (const wrapper of $("browse-detail").querySelectorAll(".browse-field")) {
    const key = [...wrapper.className.split(" ")].find((name) => name.startsWith("field-"))?.slice(6);
    wrapper.classList.toggle("has-error", fieldProblems(key).some((item) => item.level === "error"));
  }
  const recompute = $("browse-recompute");
  if (recompute && line.data) {
    const expected = J.expectedDuration(line.data);
    const off = expected !== null && expected > 0 && problems.some((item) => item.rule === "duration" || item.rule === "duration_rounded");
    recompute.hidden = !off;
    recompute.textContent = off ? `Set to ${expected} (end − start)` : "Recompute from times";
  }
}

/* ---------- Video ---------- */

const SOURCE_HELP = {
  drive: "The uploaded clip; 0:00 is start_time. If Drive asks you to sign in or says you need access, sign in to a Google account that can open the file, or use Open in Drive.",
  youtube: "The original video. Play clip starts at start_time and pauses at end_time; the green band marks the clip. If it says the video is unavailable, open the YouTube link instead.",
  local: "A clip file from this computer; 0:00 is start_time. Choose the files again after reloading the page.",
};

function availableSources(line) {
  const data = line.data;
  const clip = typeof data?.video_clip_id === "string" ? data.video_clip_id : "";
  return { clip, yt: data ? J.youtubeLinks(data) : null, driveId: drive.map[clip] ?? null, local: localClips.get(clip) ?? null };
}

function chosenSource(dataset, line, sources) {
  const saved = prefs.sources[sourceKey(dataset, line)];
  if (saved === "drive" && sources.driveId) return "drive";
  if (saved === "youtube" && sources.yt) return "youtube";
  if (saved === "local") return "local";
  return sources.local ? "local" : sources.driveId ? "drive" : sources.yt ? "youtube" : "local";
}

function stopVideo() {
  const box = $("browse-video");
  closeYouTube();
  resetSpans();
  box?.querySelector?.("video")?.pause?.();
  box?.querySelector(".browse-stage")?.replaceChildren();
  videoKey = null;
}

function renderVideo() {
  const box = $("browse-video");
  const dataset = current();
  const line = currentLine();
  if (!box || !dataset || !line || document.body.dataset.view !== "browse") return;
  const sources = availableSources(line);
  sources.label = clipLabel(dataset, line); // what the page calls the clip; sources.clip stays the real ID for matching files
  const source = chosenSource(dataset, line, sources);
  const data = line.data ?? {};
  const key = JSON.stringify([source, sources.driveId, sources.yt?.embed, sources.local?.url, line.data === undefined,
    evidenceStamp, data.question_id, data.start_time, data.end_time, data.duration]);
  if (key === videoKey) return;
  videoKey = key;
  closeYouTube();
  resetSpans();
  const tabs = el("div", "source-switch");
  tabs.setAttribute("role", "radiogroup");
  tabs.setAttribute("aria-label", "Video source");
  for (const [id, label] of Object.entries(SOURCES)) {
    const tab = button(label, () => {
      if (id === "local" && !sources.local) { pickLocal(sources.clip); return; }
      prefs.sources[sourceKey(dataset, line)] = id;
      savePrefs();
      renderVideo();
    }, "source-option");
    tab.setAttribute("role", "radio");
    tab.setAttribute("aria-checked", String(id === source));
    if (id === "drive" && !sources.driveId) { tab.disabled = true; tab.title = sources.clip ? `No Drive file ID for ${sources.label}. Import a Drive mapping.` : "This line has no video_clip_id."; }
    if (id === "youtube" && !sources.yt) { tab.disabled = true; tab.title = "This line has no valid YouTube url."; }
    if (id === "local" && !sources.local) tab.title = `${chooseLabel(sources)} from this computer`;
    tabs.append(tab);
  }
  const stage = el("div", "browse-stage");
  let clipBar = null;
  if (line.data === undefined) stage.append(el("p", "stage-message", "Fix this line's text to play its clip."));
  else if (source === "drive" && sources.driveId) stage.append(frame(J.drivePreviewUrl(sources.driveId), `Google Drive player: ${sources.label}`, "autoplay; fullscreen"));
  else if (source === "youtube" && sources.yt) clipBar = youtubePlayer(stage, sources);
  else if (source === "local" && sources.local) {
    const video = el("video");
    video.controls = true;
    video.preload = "metadata";
    video.src = sources.local.url;
    video.setAttribute("aria-label", OPTIONS.ids ? `Local clip ${sources.local.name}` : `Local clip, ${sources.label}`);
    stage.append(video);
    localSpanPlayer(video);
  } else {
    const message = el("div", "stage-message");
    message.append(el("p", "", `No local file for ${sources.label || "this clip"} yet.`), button(chooseLabel(sources), () => pickLocal(sources.clip)));
    stage.append(message);
  }
  const links = el("div", "browse-video-links");
  if (sources.yt) {
    const start = J.parseClock(line.data.start_time);
    links.append(link(`YouTube at ${start === null ? "0:00" : J.formatShortClock(start).replace(/\.\d+$/, "")} ↗`, sources.yt.watch));
  }
  if (sources.driveId) links.append(link("Open in Drive ↗", J.driveViewUrl(sources.driveId)));
  if (sources.local) links.append(el("span", "browse-note", OPTIONS.ids ? `Local: ${sources.local.name}` : "Local file loaded"));
  const strip = renderEvidence(line, source, sources, dataset);
  box.replaceChildren(...[tabs, stage, clipBar, strip, links, el("p", "browse-note video-help", SOURCE_HELP[source])].filter(Boolean));
}

/* ---------- YouTube: clip range on a bar, pause at end_time ---------- */

let ytSession = null;

function closeYouTube() {
  const session = ytSession;
  ytSession = null;
  if (!session) return;
  clearInterval(session.timer);
  try { session.player?.destroy?.(); } catch { /* The frame may already be gone. */ }
}

/** The YouTube script API. Polls for it so the Annotate view's own loader and this one do not replace each other's callback. */
function youTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  const src = "https://www.youtube.com/iframe_api";
  if (!document.querySelector(`script[src="${src}"]`)) {
    const script = el("script");
    script.src = src;
    script.async = true;
    document.head.append(script);
  }
  return new Promise((resolve, reject) => {
    const began = Date.now();
    const timer = setInterval(() => {
      if (window.YT?.Player) { clearInterval(timer); resolve(window.YT); }
      else if (Date.now() - began > 15000) { clearInterval(timer); reject(new Error("YouTube did not load")); }
    }, 100);
  });
}

/** Puts the YouTube player in `stage` and returns the bar shown under it. */
function youtubePlayer(stage, sources) {
  const { startMs, endMs } = sources.yt;
  const start = startMs / 1000;
  const end = endMs === null ? null : endMs / 1000;
  const origin = /^https?:$/.test(location.protocol) ? `&origin=${encodeURIComponent(location.origin)}` : "";
  const iframe = frame(sources.yt.player + origin, `YouTube player: ${sources.label}`, "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share");
  stage.append(iframe);

  const bar = el("div", "clip-bar");
  const play = button(end === null ? "Play from start_time" : "Play clip", () => {
    if (!session.ready) return;
    spans.stopAt = null;
    session.previous = null;
    session.aligned = true;
    session.player.seekTo(start, true);
    session.player.playVideo();
  }, "button secondary clip-bar-play");
  play.disabled = true;
  const readout = el("span", "mono clip-bar-readout", "Loading the player…");
  const head = el("div", "clip-bar-head");
  head.append(play, readout);
  bar.append(head);

  const track = (className, label) => {
    const node = el("div", `clip-track ${className}`);
    node.setAttribute("role", "slider");
    node.setAttribute("aria-label", label);
    node.tabIndex = 0;
    return node;
  };
  const seekOn = (node, from, to) => {
    const go = (seconds) => { if (session.ready) { spans.stopAt = null; session.previous = null; session.aligned = true; session.player.seekTo(Math.min(Math.max(seconds, from()), to()), true); } };
    node.addEventListener("click", (event) => {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && to() > from()) go(from() + ((event.clientX - box.left) / box.width) * (to() - from()));
    });
    node.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (step && session.ready) { event.preventDefault(); go(session.player.getCurrentTime() + step); }
    });
  };

  let clipFill = null;
  if (end !== null) {
    const clipTrack = track("clip-track-zoom", "Position in the clip");
    clipFill = el("span", "clip-track-fill");
    clipTrack.append(clipFill);
    seekOn(clipTrack, () => start, () => end);
    const labels = el("div", "clip-track-labels mono");
    labels.append(el("span", "", J.formatShortClock(startMs)), el("span", "clip-track-caption", `Clip · ${((endMs - startMs) / 1000).toFixed(3)} s`), el("span", "", J.formatShortClock(endMs)));
    bar.append(clipTrack, labels);
  }
  const whole = track("clip-track-whole", "Position in the whole video");
  const range = el("span", "clip-track-range");
  const playhead = el("span", "clip-track-playhead");
  whole.append(range, playhead);
  seekOn(whole, () => 0, () => session.duration);
  const wholeLabels = el("div", "clip-track-labels mono");
  const wholeEnd = el("span", "", "");
  wholeLabels.append(el("span", "", "00:00.000"), el("span", "clip-track-caption", "Whole video · the band is the clip"), wholeEnd);
  bar.append(whole, wholeLabels);

  const session = { player: null, ready: false, previous: null, aligned: false, duration: 0, timer: null };
  ytSession = session;
  // Evidence spans play through this player in clip seconds (0 = start_time).
  session.adapter = {
    ready: () => ytSession === session && session.ready,
    seek: (t) => { session.previous = null; session.aligned = true; session.player.seekTo(start + t, true); },
    play: () => session.player.playVideo(),
    pause: () => session.player.pauseVideo(),
  };
  spans.adapter = session.adapter;
  const percent = (value) => `${Math.min(100, Math.max(0, value * 100)).toFixed(3)}%`;
  const tick = () => {
    if (ytSession !== session || !session.ready) return;
    let now;
    let playing;
    try { now = session.player.getCurrentTime(); playing = session.player.getPlayerState() === 1; session.duration = session.player.getDuration() || session.duration; } catch { return; }
    if (typeof now !== "number" || !Number.isFinite(now)) return;
    if (playing && !session.aligned) {
      // The embed starts on a whole second; move to the exact start_time once playback begins.
      session.aligned = true;
      if (now < start && start - now < 1.5) { session.player.seekTo(start, true); now = start; }
    }
    const moved = spans.adapter === session.adapter ? spanTick(now - start) : null;
    if (moved !== null) now = start + moved;
    // While a span seek is still on its way the player can report its old place; that is not a run past the clip end.
    else if (spans.target === null && playing && end !== null && J.crossedClipEnd(session.previous, now, end)) {
      session.player.pauseVideo();
      session.player.seekTo(end, true);
      now = end;
    }
    session.previous = now;
    const inClip = end !== null && now >= start - 0.0005 && now <= end + 0.0005;
    readout.textContent = `${J.formatShortClock(now * 1000)}${end === null ? "" : inClip ? ` · clip ${J.formatShortClock((now - start) * 1000)}` : now < start ? " · before the clip" : " · after the clip"}`;
    bar.classList.toggle("outside", end !== null && !inClip);
    if (clipFill) clipFill.style.width = percent((now - start) / (end - start));
    if (session.duration > 0) {
      range.style.left = percent(start / session.duration);
      range.style.width = end === null ? "2px" : `max(3px, ${percent((end - start) / session.duration)})`;
      playhead.style.left = percent(now / session.duration);
      wholeEnd.textContent = J.formatShortClock(session.duration * 1000);
    }
  };
  youTubeApi().then((YT) => {
    if (ytSession !== session) return;
    new YT.Player(iframe, { events: { onReady(event) {
      if (ytSession !== session) return;
      session.player = event.target;
      session.ready = true;
      play.disabled = false;
      tick();
      if (spans.adapter === session.adapter) startPendingSpan();
    } } });
    session.timer = setInterval(tick, 50);
  }).catch(() => {
    if (ytSession === session) readout.textContent = "The clip bar could not load; the player above still works, but it will not pause at end_time.";
  });
  return bar;
}

/* ---------- Evidence annotations: timeline, rows and span playback ---------- */

// Span playback for the open question. `adapter` is the player the page can control (the YouTube player or a local
// <video>), in clip seconds; Drive has none. `loop` is kept while moving between questions.
const spans = { adapter: null, active: null, stopAt: null, previous: null, last: null, before: null, target: null, targetAt: 0, pending: null, loop: false, ui: null, timer: null, drawn: null };

function resetSpans() {
  clearInterval(spans.timer);
  Object.assign(spans, { adapter: null, active: null, stopAt: null, previous: null, last: null, before: null, target: null, pending: null, ui: null, timer: null, drawn: null });
}

/** Our own seek: the next readings are ignored until the player reports the new time (YouTube seeks asynchronously). */
function spanSeek(t) {
  spans.before = spans.last;
  spans.previous = null;
  spans.target = t;
  spans.targetAt = Date.now();
  spans.adapter.seek(t);
}

/** Play a span ({ start, end } clip seconds) from its start and stop, or loop, at its end; waits for a loading player. */
function playSpan(span) {
  spans.active = span;
  updateSpanControls();
  if (!spans.adapter) return;
  if (!spans.adapter.ready()) { spans.pending = span; return; }
  spans.pending = null;
  spans.stopAt = span.end;
  spanSeek(span.start);
  spans.adapter.play();
}
function startPendingSpan() { if (spans.pending) playSpan(spans.pending); }

/** A click on an empty part of a bar: move there and keep playing or paused, without a stop at a span end. */
function seekClipTime(t) {
  if (!spans.adapter?.ready()) return;
  spans.stopAt = null;
  spanSeek(t);
}

/**
 * Called by the player's 50 ms poll with the clip time: stops (or loops) the active span at its end, drops the stop
 * when the viewer moves the player elsewhere, and draws the playhead. Returns the clip time it moved to, or null.
 * The player's state is not consulted: YouTube can report "buffering" while its time already moves on.
 */
function spanTick(now) {
  let landed = false;
  if (spans.target !== null) {
    if (E.seekLanded({ now, target: spans.target, stopAt: spans.stopAt, before: spans.before, waitedMs: Date.now() - spans.targetAt })) { spans.target = null; landed = true; }
    else { spans.last = now; drawSpans(spans.target); return null; }
  }
  spans.last = now;
  let moved = null;
  if (spans.stopAt !== null && (spans.previous !== null || landed)) {
    const previous = spans.previous;
    // A very short span can already be over on the first reading after the seek lands.
    const crossed = previous === null ? now >= spans.stopAt && now - spans.stopAt <= 2.5 : J.crossedClipEnd(previous, now, spans.stopAt);
    if (!crossed && previous !== null && (now < previous - 0.3 || now - previous > 2.5)) spans.stopAt = null;
    else if (crossed) {
      const again = spans.loop && spans.active;
      if (again) moved = spans.active.start;
      else { spans.adapter.pause(); moved = spans.stopAt; spans.stopAt = null; }
      spanSeek(moved);
      // A local file that reached its own end has paused itself; a loop has to start it again.
      if (again) spans.adapter.play();
    }
  }
  if (moved === null) spans.previous = now;
  drawSpans(moved ?? now);
  return moved;
}

const percentOf = (ms, scale) => `${Math.min(100, Math.max(0, (ms / scale) * 100)).toFixed(3)}%`;

function drawSpans(now) {
  const ui = spans.ui;
  if (!ui || (spans.drawn !== null && Math.abs(spans.drawn - now) < 0.005)) return;
  spans.drawn = now;
  const ms = now * 1000;
  const on = (span) => span.startMs <= ms + 1 && ms <= Math.max(span.endMs, span.startMs + 300);
  for (const head of ui.heads) { head.style.left = percentOf(ms, ui.scale); head.hidden = false; }
  for (const item of ui.segments) item.node.classList.toggle("is-now", on(item.span));
  for (const item of ui.cards) item.node.classList.toggle("is-now", item.row.spans.some(on));
}

function updateSpanControls() {
  const ui = spans.ui;
  if (!ui?.current) return;
  ui.replay.disabled = !spans.active;
  ui.current.textContent = spans.active ? `${spans.active.label} · ${J.formatShortClock(spans.active.start * 1000)}–${J.formatShortClock(spans.active.end * 1000)}` : "Click a bar to play its span.";
}

/** A plain <video> of the clip file: clip time is file time. */
function localSpanPlayer(video) {
  const adapter = {
    ready: () => video.readyState >= 1,
    seek: (t) => { video.currentTime = t; },
    play: () => { video.play()?.catch?.(() => {}); },
    pause: () => video.pause(),
  };
  spans.adapter = adapter;
  video.addEventListener("loadedmetadata", () => { if (spans.adapter === adapter) startPendingSpan(); });
  spans.timer = setInterval(() => { if (spans.adapter === adapter && adapter.ready()) spanTick(video.currentTime); }, 50);
}

const spanText = (span) => `${J.formatShortClock(span.startMs)}–${J.formatShortClock(span.endMs)}`;

/**
 * Evidence for the shown question: the rows go beside the player (in #browse-evidence), the timeline of all rows and
 * the span controls under it (returned). Bars are in clip time; on Drive they only show where the evidence is.
 */
function renderEvidence(line, source, sources, dataset) {
  const panel = $("browse-evidence");
  const record = evidenceFor(line);
  // With rows beside it, the player column stays in view while the rows scroll (browse.css).
  $("browse-detail").querySelector(".browse-top")?.classList.toggle("has-evidence", !!record && !!panel && line.data !== undefined);
  if (!panel || !evidence.parsed || line.data === undefined) { panel?.replaceChildren(); return null; }
  if (!record) {
    const qid = typeof line.data.question_id === "string" && line.data.question_id ? questionLabel(dataset, line) : "this question";
    panel.replaceChildren(el("span", "form-label", "Evidence"), el("p", "browse-note", `No evidence rows for ${qid} in ${evidenceLabel()}.`));
    return null;
  }
  const lengthMs = E.clipLengthMs(line.data);
  const scale = E.timelineScaleMs(record, lengthMs) || 1;
  const startMs = J.parseClock(line.data.start_time);
  const playable = !!spans.adapter;
  const ui = { scale, heads: [], segments: [], cards: [], replay: null, current: null };
  spans.ui = ui;
  const needsPlayer = () => toast(source === "drive" ? "Span playback needs the YouTube or local source; Drive's player cannot be controlled by this page." : "Choose the clip file, or switch to YouTube, to play spans.", true);
  // False when the span starts at or after the clip end: nothing of it is inside the clip to play.
  const playRow = (row, span) => {
    const range = E.playRange(span, lengthMs);
    if (!range) { toast("This span starts after the clip end, so there is nothing to play.", true); return false; }
    playSpan({ ...range, label: `Row ${row.position} · ${row.modality.name}` });
    return true;
  };
  const original = (span) => (startMs === null ? "" : `Original video ${J.formatShortClock(E.toOriginalMs(startMs, span.startMs))}–${J.formatShortClock(E.toOriginalMs(startMs, span.endMs))}`);
  const groupClass = (row) => row.modality.group ?? "other";
  // The row's number in the file and the two-letter code of its modality: the same pair before a lane and on its card.
  const rowKey = (row) => {
    const key = el("span", "ev-key");
    const number = el("span", "ev-num mono", String(row.position));
    number.title = `Row ${row.position} in the file`;
    key.append(number);
    if (row.modality.code) key.append(el("span", `ev-code mono ${groupClass(row)}`, row.modality.code));
    key.setAttribute("aria-label", `Row ${row.position}, ${row.modality.name}`);
    return key;
  };

  const track = (className, label) => {
    const node = el("div", `ev-track ${className}${playable ? "" : " is-static"}`);
    node.setAttribute("aria-label", label);
    node.addEventListener("click", (event) => {
      if (!playable) return;
      const box = node.getBoundingClientRect();
      if (box.width > 0) seekClipTime(((event.clientX - box.left) / box.width) * scale / 1000);
    });
    const head = el("span", "ev-playhead");
    head.hidden = true;
    ui.heads.push(head);
    return { node, head };
  };
  const segment = (row, span, { focusable = true, onPlay = null } = {}) => {
    const outside = E.spanOutside(span, lengthMs);
    const node = button("", (event) => {
      event?.stopPropagation?.();
      if (!playable) { needsPlayer(); return; }
      if (playRow(row, span)) onPlay?.();
    }, `ev-seg ${groupClass(row)}${outside ? " outside" : ""}`);
    const place = E.placeSpan(span, scale);
    node.style.left = `${place.left}%`;
    node.style.width = `${place.width}%`;
    node.title = [`Row ${row.position} · ${row.modality.name} · clip ${spanText(span)}${outside ? " · outside the clip" : ""}`, original(span), playable ? "Click to play this span" : ""].filter(Boolean).join("\n");
    node.setAttribute("aria-label", `Play row ${row.position}, ${row.modality.name}, ${spanText(span)}`);
    if (!focusable) node.tabIndex = -1;
    ui.segments.push({ node, span });
    return node;
  };

  // Row cards, in time order.
  const cards = record.rows.map((row) => {
    const card = el("div", `ev-row${row.modality.name === E.SPEECH_MODALITY ? " speech" : ""}`);
    card.dataset.row = String(row.position);
    const head = el("div", "ev-row-head");
    const first = row.spans[0];
    const play = button("▶", () => (playable ? playRow(row, first) : needsPlayer()), "ev-play");
    play.disabled = !first;
    play.title = !first ? "This row has no readable span" : playable ? (row.spans.length > 1 ? "Play this row's first span; each bar plays its own" : "Play this row's span") : "Span playback needs the YouTube or local source";
    play.setAttribute("aria-label", `Play row ${row.position}`);
    const chip = el("span", `ev-mod ${groupClass(row)}`, row.modality.name);
    const writtenAs = row.modality.known && row.modality.written.toLowerCase() !== row.modality.name.toLowerCase() ? `\nWritten in the file: ${row.modality.written}` : "";
    chip.title = row.modality.known ? `${E.GROUP_LABELS[row.modality.group]}${row.modality.help ? ` · ${row.modality.help}` : ""}${writtenAs}` : "Not one of the 14 modality names";
    const times = el("span", "mono ev-times", row.spans.length ? row.spans.map(spanText).join(", ") : "no readable span");
    times.title = row.spans.map(original).filter(Boolean).join("\n");
    head.append(play, rowKey(row), chip, times);
    const outside = row.spans.filter((span) => E.spanOutside(span, lengthMs));
    if (outside.length) {
      const tag = el("span", "line-badge error", "Outside clip");
      tag.title = `${outside.map(spanText).join(", ")} reaches past the clip, which is ${J.formatShortClock(lengthMs)} long. The bar is cut off and playback stops at the clip end.`;
      head.append(tag);
    }
    card.append(head);
    if (row.spans.length) {
      const bar = track("ev-row-track", `Row ${row.position} over the clip`);
      bar.node.append(...row.spans.map((span) => segment(row, span)), bar.head);
      card.append(bar.node);
    }
    card.append(el("p", `ev-desc${row.description.trim() ? "" : " empty"}`, row.description.trim() || "No description."));
    if (OPTIONS.functions && row.functions.length) {
      const list = el("div", "ev-functions");
      for (const item of row.functions) {
        const chipNode = el("span", `ev-fn${item.known ? "" : " unknown"}`);
        if (item.code) chipNode.append(el("strong", "mono", item.code));
        if (item.name || !item.code) chipNode.append(el("span", "", item.code ? item.name : item.written));
        chipNode.title = item.known ? `${item.code} ${item.name}${item.nameMatches ? "" : `\nWritten: ${item.written}`}` : `Not a known function code. Written: ${item.written}`;
        list.append(chipNode);
      }
      card.append(list);
    }
    ui.cards.push({ node: card, row });
    return card;
  });
  const heading = el("span", "form-label", "Evidence");
  heading.append(el("span", "optional", `${plural(record.rows.length, "row")} · clip time, 00:00.000 = start_time${OPTIONS.ids ? ` · ${evidence.name}` : ""}`));
  const problems = el("div", "field-problems");
  fillProblems(problems, shownProblems(record).map((message) => ({ level: "warning", message: message[0].toUpperCase() + message.slice(1) })));
  const list = el("div", "ev-rows");
  list.append(...cards);
  if (!record.rows.length) list.append(el("p", "browse-note", "This question has an empty evidence list."));
  panel.replaceChildren(heading, problems, list);

  // Overview: one lane per row, in the order of the cards, under the player.
  const strip = el("div", "evidence-strip");
  const stripHead = el("div", "evidence-strip-head");
  stripHead.append(el("span", "form-label", "Evidence timeline"));
  // Legend: only the modalities of this question, by group, each with the code its lanes carry.
  const legend = el("div", "ev-legend");
  for (const group of Object.keys(E.GROUP_LABELS)) {
    const used = new Map();
    for (const row of record.rows) if (row.modality.group === group && row.modality.code) used.set(row.modality.code, row.modality.name);
    if (!used.size) continue;
    const line = el("div", `ev-legend-group ${group}`);
    line.append(el("span", "ev-legend-swatch"), el("span", "ev-legend-name", E.GROUP_LABELS[group]));
    for (const [code, name] of used) {
      const item = el("span", "ev-legend-item");
      item.append(el("span", `ev-code mono ${group}`, code), el("span", "", name));
      line.append(item);
    }
    legend.append(line);
  }
  if (record.rows.some((row) => !row.modality.known)) {
    const line = el("div", "ev-legend-group other");
    line.append(el("span", "ev-legend-swatch"), el("span", "ev-legend-name", "Unknown modality name"));
    legend.append(line);
  }
  // One lane per row; before each lane its number and code. Many rows get slightly lower lanes.
  const overview = track("ev-overview", "All evidence rows over the clip");
  const laneHeight = record.rows.length <= 12 ? 14 : 12;
  const gutter = el("div", "ev-gutter");
  const lanes = el("div", `ev-lanes${record.rows.length > 12 ? " is-dense" : ""}`);
  record.rows.forEach((row, index) => {
    const lane = el("div", "ev-lane");
    lane.style.height = `${laneHeight}px`;
    lane.append(...row.spans.map((span) => segment(row, span, { focusable: false, onPlay: () => cards[index].scrollIntoView?.({ block: "nearest" }) })));
    overview.node.append(lane);
    const key = rowKey(row);
    key.style.height = `${laneHeight}px`;
    gutter.append(key);
  });
  overview.node.append(overview.head);
  lanes.append(gutter, overview.node);
  const labels = el("div", "clip-track-labels mono");
  labels.append(el("span", "", "00:00.000"), el("span", "clip-track-caption", lengthMs === null ? "Clip time · the clip's length is unknown; the bar ends at the last span" : playable ? "Clip time · click a bar to play its span" : "Clip time"), el("span", "", J.formatShortClock(scale)));
  strip.append(stripHead, legend, lanes, labels);
  if (playable) {
    const controls = el("div", "ev-controls");
    ui.replay = button("Replay span", () => { if (spans.active) playSpan(spans.active); }, "button secondary ev-replay");
    const loopLabel = el("label", "browse-check ev-loop");
    const loop = el("input");
    loop.type = "checkbox";
    loop.checked = spans.loop;
    loop.addEventListener("change", () => { spans.loop = loop.checked; });
    loopLabel.append(loop, document.createTextNode(" Loop"));
    loopLabel.title = "Play the span again from its start when it ends";
    ui.current = el("span", "ev-current");
    controls.append(ui.replay, loopLabel, ui.current);
    strip.append(controls);
    updateSpanControls();
  } else {
    const note = el("div", "ev-needs-player");
    note.append(el("p", "", source === "drive"
      ? "The bars show where the evidence is. Drive's player cannot be started, moved or stopped by this page, so span playback needs the YouTube or local source."
      : "Span playback needs a player: choose the clip file or use YouTube."));
    const switchTo = (id) => { prefs.sources[sourceKey(dataset, line)] = id; savePrefs(); renderVideo(); };
    if (sources.yt) note.append(button("Use YouTube for span playback", () => switchTo("youtube")));
    if (sources.local && source !== "local") note.append(button("Use the local file", () => switchTo("local")));
    else if (!sources.local) note.append(button(chooseLabel(sources), () => pickLocal(sources.clip), "text-button"));
    strip.append(note);
  }
  return strip;
}

function frame(src, title, allow) {
  const iframe = el("iframe");
  iframe.src = src;
  iframe.title = title;
  iframe.allow = allow;
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  return iframe;
}

let pendingLocalClip = null;
function pickLocal(clip) {
  pendingLocalClip = clip || null;
  $("browse-local-file").click();
}

/* ---------- Format tab (rendered from jsonl.js) ---------- */

function table(headings, rows) {
  const node = el("table", "format-table");
  const head = el("thead");
  const headRow = el("tr");
  headRow.append(...headings.map((text) => { const th = el("th", "", text); th.scope = "col"; return th; }));
  head.append(headRow);
  const body = el("tbody");
  body.append(...rows.map((cells) => {
    const row = el("tr");
    row.append(...cells.map((cell) => { const td = el("td"); if (typeof cell === "string") td.textContent = cell; else td.append(cell); return td; }));
    return row;
  }));
  node.append(head, body);
  const scroll = el("div", "table-scroll");
  scroll.append(node);
  return scroll;
}

function renderFormat() {
  $("browse-format-version").textContent = `v${J.FORMAT_VERSION}`;
  const card = el("div", "format-card");
  const intro = el("div", "format-intro");
  intro.append(el("h2", "", `OmniTalk QA submission format · v${J.FORMAT_VERSION}`),
    el("p", "", "One multiple-choice question per line, as JSON. This is the format Browse checks and writes. It is separate from the Annotate view's project JSON (schema 1.5). The same text is in JSONL_FORMAT.md in the repository."));
  const notes = el("ul", "format-notes");
  notes.append(...J.FILE_NOTES.map((note) => el("li", "", note)));
  const code = (text) => el("code", "", text);
  const fields = table(["Field", "Type", "Constraint", "Example"], J.FIELDS.map((field) => [code(field.name), field.type, field.constraint, code(field.example)]));
  const example = el("pre", "format-example mono", J.EXAMPLE_LINE);
  const scenarios = el("ol", "format-scenarios");
  scenarios.append(...J.SCENARIO_NAMES.map((name) => el("li", "", name)));
  const rules = table(["Rule", "Level", "Rule text"], J.RULES.map((rule) => [code(rule.id), el("span", `line-badge ${rule.level}`, rule.level), rule.text]));
  const changelog = el("ul", "format-notes");
  changelog.append(...J.CHANGELOG.map((entry) => el("li", "", `v${entry.version} (${entry.date}): ${entry.changes.join(" ")}`)));
  card.append(intro, el("h3", "", "File"), notes, el("h3", "", "Fields"), el("p", "browse-note", "All ten fields are required."), fields, el("h3", "", "Example line"), example,
    el("h3", "", "Scenario categories"), el("p", "browse-note", "scenario uses these names exactly, the same 12 categories as the Annotate view."), scenarios,
    el("h3", "", "Validation rules"), el("p", "browse-note", "An error means the line does not follow the format; a warning points at a probable mistake that is allowed."), rules,
    el("h3", "", "Export"), el("p", "browse-note", "Unedited lines are written back exactly as imported, with the file's line ending and a final newline; a byte order mark and blank lines are dropped. Edited lines keep the original text of unchanged fields and the line's separators (\", \" and \": \"), so duration stays 34.0. Keys keep their order; unknown keys are kept."),
    el("h3", "", "Changelog"), changelog);
  $("browse-format").replaceChildren(card);
}

function setTab(tab, persist = true) {
  prefs.tab = tab === "format" ? "format" : "questions";
  $("browse-tab-questions").setAttribute("aria-selected", String(prefs.tab === "questions"));
  $("browse-tab-format").setAttribute("aria-selected", String(prefs.tab === "format"));
  $("browse-questions").hidden = prefs.tab !== "questions";
  $("browse-format").hidden = prefs.tab !== "format";
  if (prefs.tab === "format") stopVideo(); else renderVideo();
  if (persist) savePrefs();
}

/* ---------- View switch ---------- */

function setView(view, persist = true) {
  const next = view === "browse" ? "browse" : "annotate";
  document.body.dataset.view = next;
  $("view-annotate").setAttribute("aria-selected", String(next === "annotate"));
  $("view-browse").setAttribute("aria-selected", String(next === "browse"));
  if (next === "browse") { videoKey = null; renderVideo(); } else stopVideo();
  // Lets the Annotate view pause its player; it holds its own state and is otherwise untouched.
  window.dispatchEvent(new CustomEvent("omnitalk-view", { detail: next }));
  prefs.view = next;
  if (persist) savePrefs();
}

function renderAll() {
  revalidate();
  renderPicker();
  renderSources();
  renderFilters();
  renderSummary();
  renderStats();
  const has = !!current();
  $("browse-empty").hidden = has;
  $("browse-workspace").hidden = !has;
  renderList();
  renderDetail();
  renderVideo();
}

/* ---------- Events ---------- */

$("view-annotate").addEventListener("click", () => setView("annotate"));
$("view-browse").addEventListener("click", () => setView("browse"));
$("browse-tab-questions").addEventListener("click", () => setTab("questions"));
$("browse-tab-format").addEventListener("click", () => setTab("format"));
$("browse-import").addEventListener("click", () => $("browse-import-file").click());
$("browse-import-file").addEventListener("change", async () => { await importFiles($("browse-import-file").files); $("browse-import-file").value = ""; });
$("browse-export").addEventListener("click", exportCurrent);
$("browse-remove-dataset").addEventListener("click", removeCurrent);
$("browse-dataset").addEventListener("change", () => {
  activeId = $("browse-dataset").value;
  rawEditing = false;
  clearFilters();
  savePrefs();
  renderAll();
});
$("browse-drive-import").addEventListener("click", () => $("browse-drive-file").click());
$("browse-drive-file").addEventListener("change", async () => {
  const [file] = $("browse-drive-file").files;
  $("browse-drive-file").value = "";
  if (!file) return;
  try { showReport([await importDrive(file)]); } catch (problem) { showReport([`${file.name}: ${problem.message}`], true); }
  videoKey = null;
  renderSources();
  renderVideo();
});
$("browse-drive-clear").addEventListener("click", async () => {
  if (!await confirmAction("Clear the Drive mapping?", "Questions will no longer offer the Drive player until you import a mapping again. Files on Drive are not changed.", "Clear mapping")) return;
  const next = { map: {}, name: "", imported_at: null };
  if (!writeKey(BROWSE_KEYS.drive, next) && !storageBlocked) return;
  drive = next;
  videoKey = null;
  renderSources();
  renderVideo();
});
$("browse-evidence-import").addEventListener("click", () => $("browse-evidence-file").click());
$("browse-evidence-file").addEventListener("change", async () => {
  const [file] = $("browse-evidence-file").files;
  $("browse-evidence-file").value = "";
  if (!file) return;
  const text = await file.text();
  if (!E.looksLikeEvidence(text)) {
    showReport([`${file.name}: not an evidence annotation file. Its first line should be a JSON object with question_id and evidence_annotations (see EVIDENCE_FORMAT.md); QA files open with Import JSONL.`], true);
    return;
  }
  const result = importEvidence(file.name, text);
  showReport(result.report, result.error);
  renderAll();
});
$("browse-evidence-clear").addEventListener("click", async () => {
  if (!await confirmAction("Clear the evidence annotations?", `Remove ${(OPTIONS.ids && evidence.name) || "the evidence file"} from browser storage? Questions will no longer show evidence rows until you import it again. The file on your computer is not changed.`, "Clear evidence")) return;
  if (!writeKey(BROWSE_KEYS.evidence, { name: "", imported_at: null, text: "" }) && !storageBlocked) return;
  evidence = NO_EVIDENCE;
  evidenceStamp += 1;
  filters.evidence = "";
  renderAll();
});
$("browse-local-pick").addEventListener("click", () => pickLocal(currentLine()?.data?.video_clip_id));
$("browse-local-file").addEventListener("change", () => {
  const files = [...$("browse-local-file").files];
  $("browse-local-file").value = "";
  if (!files.length) return;
  const clip = pendingLocalClip;
  showReport([addLocalClips(files, clip)]);
  const line = currentLine();
  if (clip && line && line.data?.video_clip_id === clip && localClips.has(clip)) { prefs.sources[sourceKey(current(), line)] = "local"; savePrefs(); }
  renderSources();
  renderVideo();
});
$("browse-dismiss-report").addEventListener("click", () => showReport([]));
$("browse-search").addEventListener("input", () => { filters.query = $("browse-search").value; applyFilters(); });
for (const key of ["scenario", "status"]) $(`browse-${key}`).addEventListener("change", () => { filters[key] = $(`browse-${key}`).value; applyFilters(); });
$("browse-evidence-filter").addEventListener("change", () => { filters.evidence = $("browse-evidence-filter").value; applyFilters(); });
$("browse-hide-answers").addEventListener("change", () => {
  prefs.hide_answers = $("browse-hide-answers").checked;
  $("browse-view").classList.toggle("answers-hidden", prefs.hide_answers);
  savePrefs();
});
$("browse-undo").addEventListener("click", undo);
$("browse-list-toggle").addEventListener("click", () => setListCollapsed(!prefs.list_collapsed));
window.addEventListener("resize", () => fitChoices());
$("browse-list").addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = [...$("browse-list").querySelectorAll(".browse-item")];
  const position = items.findIndex((item) => item.dataset.index === String(currentIndex()));
  const next = items[Math.max(0, Math.min(items.length - 1, position + (event.key === "ArrowDown" ? 1 : -1)))];
  if (!next) return;
  event.preventDefault();
  select(Number(next.dataset.index));
  next.focus();
});
$("browse-view").addEventListener("dragover", (event) => {
  if (!event.dataTransfer?.types?.includes?.("Files")) return;
  event.preventDefault();
  $("browse-view").classList.add("is-dragging");
});
$("browse-view").addEventListener("dragleave", (event) => { if (event.target === $("browse-view") || !$("browse-view").contains(event.relatedTarget)) $("browse-view").classList.remove("is-dragging"); });
$("browse-view").addEventListener("drop", (event) => {
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault();
  $("browse-view").classList.remove("is-dragging");
  importFiles(event.dataTransfer.files, { localFallback: currentLine()?.data?.video_clip_id ?? null });
});
window.addEventListener("storage", (event) => {
  if (Object.values(BROWSE_KEYS).includes(event.key) && event.key !== BROWSE_KEYS.prefs && !storageBlocked) {
    storageBlocked = true;
    warn("Another tab changed the Browse data. Saving is paused here so neither overwrites the other. Export your QA files, then reload.");
  }
});
window.addEventListener("beforeunload", (event) => {
  if ((storageBlocked || datasetsUnsaved) && datasets.some((item) => item.lines.some(J.isEdited))) { event.preventDefault(); event.returnValue = ""; }
});

if (!OPTIONS.functions) $("browse-evidence-import").title = "Import an evidence annotation file (JSONL): evidence rows with time spans, joined to the QA file by question_id";
restore();
renderFormat();
setTab(prefs.tab, false);
renderAll();
// A link can open a view directly: ?view=browse (the /browser and /browse shortcuts redirect to it).
const linkedView = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("view");
setView(linkedView === "browse" || linkedView === "annotate" ? linkedView : prefs.view, false);
