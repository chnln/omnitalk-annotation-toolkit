import {
  STORAGE_KEY, LIMITS, createProject, createVideo, createClip, createQuestion, questionReadyError, MODALITIES,
  parseYouTubeUrl, parseTime, formatTime, validateProject, PLAYER_STEPS, steppedTime, positionAfterSeek,
  projectAnnotators, filterVideos, QUESTION_STATUS_FILTERS, videoRefIds, refIdConflicts,
  createEvidence, cueModality, formatAnnotation, formatAnnotationRows, spansOutside, SCENARIOS, NO_SCENARIO, CUE_HELP, FUNCTION_SUGGESTIONS, pageOptions,
} from "./core.js";
import { initDownloads } from "./downloads.js";
import * as E from "./evidence.js";
import * as T from "./timeline.js";

const isStaticMode = document.body.dataset.mode === "static";
// ?functions=off: function labels are not shown, asked for or copied. Stored function text is kept and exported.
const SHOW_FUNCTIONS = pageOptions(typeof location === "undefined" ? "" : location.search).functions;

const $ = (id) => document.getElementById(id);
const WORKSPACE_KEY = `${STORAGE_KEY}.workspace`;
const SHELF_KEY = `${STORAGE_KEY}.shelf`; // legacy: read once to migrate
const PROJECTS_KEY = "omnitalk.annotation.projects.v2"; // { version: 2, projects: [...every loaded file] }
const SIDEBAR_KEY = "omnitalk.annotation.sidebar.collapsed.v1";
const draftFields = ["clip-ref", "clip-start", "clip-end", "clip-note", "clip-tags"];
const draftKeys = ["ref", "start", "end", "note", "tags"];
const emptyDraft = () => ({ ref: "", start: "", end: "", note: "", tags: "", scenarios: [], editing_id: null });
/** The Doc's examples for each Scenario Category, shown as the chip's tooltip. */
const SCENARIO_EXAMPLES = {
  social_personal: "Casual conversations, dating, personal visits, bar conversations, farewells, family interactions, personal sharing, personal check-ins. Can serve as a fallback when no other label applies.",
  everyday_problems: "Forgetting keys, losing belongings, plan cancellations, missing appointments, unexpected changes, dealing with unusual situations.",
  food_dining: "Cooking, dining, food tasting, restaurant meals, cooking competitions.",
  household_domestic: "Cleaning, home repair, house painting, household chores, moving.",
  travel_navigation: "Travel preparation, navigation, public transportation, boarding, finding a location, sightseeing.",
  education_training: "Tutoring, training, practicing, rehearsing, classroom activities.",
  work_professional: "Meetings, workplace collaboration, job interviews, task coordination, professional discussions.",
  entertainment_recreation_media: "Gaming, pranking, watching TV, filming, acting, outdoor recreation, performances, celebrations, festivals.",
  health_wellbeing: "Medical consultations, therapy, caregiving, hospital visits, health discussions.",
  public_service: "Shopping, ordering, customer service, ticket purchasing, public information seeking, asking strangers for help.",
  institutional_formal: "Legal procedures, police questioning, court proceedings, government services, security screening, identity verification.",
  safety_emergency: "Police–hostage situations, emergency assistance, accident response, threats, emergency evacuations.",
};
const scenarioLabels = (ids) => ids.map((id) => SCENARIOS[id]);
const clock = (seconds) => formatTime(seconds, { milliseconds: true });
let project = createProject();
let shelf = []; // imported projects that are loaded but not currently open
let activeId = null;
let drafts = {}; // unfinished clip drafts of the open project, by video ID
let draftShelf = {}; // the same for loaded-but-closed projects, by project ID
let editingId = null; // the saved clip the clip form is changing, or null while the form holds a new clip
// The current clip: the one the bar above the panels names, the Questions panel shows and the library marks.
// The clip being edited is always the current clip (see selectClip and renderQA).
let qaClipId = null;
let qaQuestionId = null;
const WORKSPACE_TABS = ["clip", "questions", "clips"];
let workspaceTab = "clip";
let modalitiesOpen = false; // view preference: the modality chips of a question are folded away until asked for
let timelineUI = null; // the evidence timeline as drawn: its playhead, its bars, and the clip they are placed on
let playerVideoId = null; // the video the player was last asked to load; differs from activeId for a moment during a switch
let player = null;
let playerReady = false;
let playerGeneration = 0;
let apiPromise = null;
let mediaDuration = 0;
let preview = null;
let playbackBounded = false;
let pendingSeek = null; // our last seek while the player may not have reached it: { time, moving, from, at }
let toastTimer;
let memoryNeedsBackup = false;
let storageBlocked = false;
let recoveryText = null;
let downloadUI = null;
let latestExport = null;
let sidebarCollapsed = false;
let annotationClipTime = false; // view preference for "Copy as text": source-video time or clip time
// Library filters are a view preference only; they never change or hide saved annotations.
const libraryFilter = { query: "", annotator: "", status: "", scenario: "" };
let clipScenarios = []; // scenario categories selected in the clip form
const storedValues = new Map();

function setSidebarCollapsed(collapsed, persist = true) {
  sidebarCollapsed = Boolean(collapsed);
  const content = $("sidebar-content");
  const toggle = $("sidebar-toggle");
  if (sidebarCollapsed && content.contains(document.activeElement)) toggle.focus();
  content.hidden = sidebarCollapsed;
  document.body.classList.toggle("sidebar-collapsed", sidebarCollapsed);
  toggle.setAttribute("aria-expanded", String(!sidebarCollapsed));
  const label = sidebarCollapsed ? "Expand video library" : "Collapse video library";
  toggle.setAttribute("aria-label", label);
  toggle.title = label;
  resizeQAFields();
  if (persist) {
    // Optional layout preferences must not affect project autosave or backups.
    try { localStorage.setItem(SIDEBAR_KEY, String(sidebarCollapsed)); } catch { /* Keep the layout usable without storage. */ }
  }
}

function restoreSidebarPreference() {
  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_KEY) === "true"; } catch { /* Use the expanded layout if storage is unavailable. */ }
  setSidebarCollapsed(collapsed, false);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function actionButton(label, iconName, handler, className = "") {
  const button = el("button", `icon-button ${className}`);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon(iconName));
  button.addEventListener("click", handler);
  return button;
}

function showToast(message, error = false) {
  clearTimeout(toastTimer);
  $("toast-message").textContent = message;
  $("toast").classList.toggle("error", error);
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 4000);
}

function fieldError(id, message = "") {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function storageWarning(message) {
  $("storage-warning").hidden = false;
  $("storage-warning-text").textContent = message;
  $("save-status").classList.add("error");
  $("save-status").replaceChildren(el("span", "status-dot"), document.createTextNode("Export a backup"));
}

function readStorage(key) {
  const raw = localStorage.getItem(key);
  storedValues.set(key, raw);
  return raw;
}

/** With `soft`, running out of space just returns false: the caller can refuse the change and autosave keeps working. */
function writeStorage(key, value, { soft = false } = {}) {
  const hadBackupNeed = memoryNeedsBackup;
  memoryNeedsBackup = true;
  if (storageBlocked) return false;
  try {
    if (localStorage.getItem(key) !== (storedValues.get(key) ?? null)) {
      storageBlocked = true;
      storageWarning("Another tab changed this workspace. Autosave is paused to prevent overwriting it. Export your annotations, then reload.");
      return false;
    }
    const raw = JSON.stringify(value);
    localStorage.setItem(key, raw);
    storedValues.set(key, raw);
    memoryNeedsBackup = false;
    $("save-status").classList.remove("error");
    $("save-status").replaceChildren(el("span", "status-dot"), document.createTextNode("Saved locally"));
    $("storage-warning").hidden = true;
    return true;
  } catch {
    if (soft) { memoryNeedsBackup = hadBackupNeed; return false; }
    storageBlocked = true;
    storageWarning("Browser storage is unavailable or full. Autosave is paused; your annotations are still on this page. Export JSON to keep them.");
    return false;
  }
}

/** Put back a value this page wrote earlier (used to undo half of a two-key change). */
function restoreStorageValue(key, raw) {
  try {
    if (raw === null) localStorage.removeItem(key); else localStorage.setItem(key, raw);
    storedValues.set(key, raw);
  } catch {
    storageBlocked = true;
    storageWarning("Browser storage is unavailable or full. Autosave is paused; your annotations are still on this page. Export JSON to keep them.");
  }
}

function persistProject(touch = true) {
  if (touch) project.updated_at = new Date().toISOString();
  return writeStorage(PROJECTS_KEY, projectsPayload());
}

const projectsPayload = (list = [project, ...shelf]) => ({ version: 2, projects: list });

function persistWorkspace() {
  return writeStorage(WORKSPACE_KEY, { project_id: project.project_id, active_video_id: activeId, drafts, other_drafts: draftShelf });
}

function validDrafts(item, saved) {
  const result = {};
  for (const video of item.videos) {
    const draft = saved[video.id];
    if (draft && ["start", "end", "note", "tags"].every((key) => typeof draft[key] === "string" && draft[key].length <= 20000)) {
      result[video.id] = {
        // Drafts saved before reference IDs existed have no ref.
        ref: typeof draft.ref === "string" && draft.ref.length <= 100 ? draft.ref : "",
        start: draft.start, end: draft.end, note: draft.note, tags: draft.tags,
        // Drafts saved before scenario categories existed have none.
        scenarios: Array.isArray(draft.scenarios) ? Object.keys(SCENARIOS).filter((id) => draft.scenarios.includes(id)) : [],
        editing_id: video.clips.some((clip) => clip.id === draft.editing_id) ? draft.editing_id : null,
      };
    }
  }
  return result;
}

/**
 * Move the old open-project/shelf keys into the single projects key. Two full copies may not fit at once, so the
 * old keys are removed first and put back if the new one cannot be written; the data stays in memory throughout.
 */
function migrateLegacyStorage() {
  const legacyKeys = [STORAGE_KEY, SHELF_KEY];
  const legacyValues = legacyKeys.map((key) => storedValues.get(key) ?? null);
  try { legacyKeys.forEach((key) => localStorage.removeItem(key)); } catch { /* the write below still decides */ }
  legacyKeys.forEach((key) => storedValues.set(key, null));
  if (writeStorage(PROJECTS_KEY, projectsPayload(), { soft: true })) return;
  legacyKeys.forEach((key, index) => restoreStorageValue(key, legacyValues[index]));
  storageBlocked = true;
  memoryNeedsBackup = true;
  storageWarning("Saved projects could not be moved to the new storage format because browser storage is full. The original data is untouched; autosave is paused. Export JSON to keep new work.");
}

function restoreStorage() {
  let all = [];
  let legacy = false;
  let raw;
  try {
    raw = readStorage(PROJECTS_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      if (stored?.version !== 2 || !Array.isArray(stored.projects)) throw new Error("Unsupported storage format.");
      all = stored.projects.map(validateProject);
    } else {
      legacy = true;
      raw = readStorage(STORAGE_KEY);
      if (raw) all.push(validateProject(JSON.parse(raw)));
      const shelfRaw = readStorage(SHELF_KEY);
      if (shelfRaw) {
        const stored = JSON.parse(shelfRaw);
        if (!Array.isArray(stored)) throw new Error("The loaded-file list is not an array.");
        all.push(...stored.map(validateProject));
      }
    }
  } catch {
    all = [];
    storageBlocked = true;
    recoveryText = raw || null;
    storageWarning(raw ? "The saved project could not be read. Its original data is untouched. Download the original draft, and export any new annotations as JSON." : "Browser storage is unavailable. Export JSON to keep your annotations.");
    $("recover-storage").hidden = !recoveryText;
  }
  all = all.filter((item, index) => all.findIndex((other) => other.project_id === item.project_id) === index);
  let workspace = null;
  try {
    const workspaceRaw = readStorage(WORKSPACE_KEY);
    if (workspaceRaw) workspace = JSON.parse(workspaceRaw);
  } catch {
    storageBlocked = true;
    storageWarning("The unfinished clip draft could not be restored. Saved clips are still available. Export a backup; the original browser data has not been overwritten.");
  }
  project = all.find((item) => item.project_id === workspace?.project_id) ?? all[0] ?? project;
  shelf = all.filter((item) => item !== project);
  if (legacy && all.length && !storageBlocked) migrateLegacyStorage();
  activeId = project.videos[0]?.id ?? null;
  if (!workspace) return;
  try {
    if (workspace.project_id === project.project_id && project.videos.some((video) => video.id === workspace.active_video_id)) activeId = workspace.active_video_id;
    const savedDrafts = (item) => (workspace.project_id === item.project_id ? workspace.drafts : workspace.other_drafts?.[item.project_id]) ?? {};
    drafts = validDrafts(project, savedDrafts(project));
    for (const item of shelf) draftShelf[item.project_id] = validDrafts(item, savedDrafts(item));
  } catch {
    storageBlocked = true;
    storageWarning("The unfinished clip draft could not be restored. Saved clips are still available. Export a backup; the original browser data has not been overwritten.");
  }
}

const currentVideo = () => project.videos.find((video) => video.id === activeId);
const knownDuration = () => mediaDuration || currentVideo()?.duration_seconds || null;

function currentDraft() {
  return { ref: $("clip-ref").value, start: $("clip-start").value, end: $("clip-end").value, note: $("clip-note").value, tags: $("clip-tags").value, scenarios: [...clipScenarios], editing_id: editingId };
}

function rememberDraft(persist = true) {
  if (!activeId) return;
  const draft = currentDraft();
  if (draft.editing_id || draftKeys.some((key) => draft[key]) || draft.scenarios.length) drafts[activeId] = draft;
  else delete drafts[activeId];
  if (persist) persistWorkspace();
}

function restoreDraft() {
  const draft = drafts[activeId] || emptyDraft();
  editingId = draft.editing_id;
  draftFields.forEach((id, index) => { $(id).value = draft[draftKeys[index]] ?? ""; });
  setClipScenarios(draft.scenarios ?? []);
  renderEditorTitle();
  $("save-clip-label").textContent = editingId ? "Save changes" : "Add clip";
  $("cancel-edit").hidden = !editingId;
  fieldError("clip-error");
  updateSelectionDuration();
}

/** The clip form's heading. A clip's number is its place in the list, so it is written again whenever the list changes. */
function renderEditorTitle() {
  const editing = currentVideo()?.clips.find((clip) => clip.id === editingId);
  $("editor-title").textContent = editing ? `Edit clip ${clipNumber(editing)}` : "New clip";
  $("editor-help").textContent = editing ? "Change this clip's range, note or labels." : "Mark the start and end of a clip.";
}

function resetDraft() {
  delete drafts[activeId];
  restoreDraft();
  persistWorkspace();
}

/** Show the clip form's scenario selection; chips stay in the Doc's table order. */
function setClipScenarios(ids) {
  clipScenarios = Object.keys(SCENARIOS).filter((id) => ids.includes(id));
  for (const chip of $("clip-scenarios").children) chip.setAttribute("aria-pressed", String(clipScenarios.includes(chip.dataset.scenario)));
  $("clip-scenarios-summary").textContent = clipScenarios.length ? scenarioLabels(clipScenarios).join("; ") : "None selected";
}

function renderScenarioChips() {
  $("clip-scenarios").replaceChildren(...Object.entries(SCENARIOS).map(([id, label]) => {
    const chip = el("button", "scenario-chip", label);
    chip.type = "button";
    chip.dataset.scenario = id;
    chip.title = SCENARIO_EXAMPLES[id];
    chip.setAttribute("aria-pressed", "false");
    chip.addEventListener("click", () => {
      setClipScenarios(clipScenarios.includes(id) ? clipScenarios.filter((item) => item !== id) : [...clipScenarios, id]);
      rememberDraft();
      fieldError("clip-error");
    });
    return chip;
  }));
}

const sameScenarios = (a = [], b = []) => [...a].sort().join() === [...b].sort().join();

function splitTags(value) {
  return [...new Set(value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))];
}

function isDirtyDraft(draft, video) {
  if (!draft) return false;
  const clip = video.clips.find((item) => item.id === draft.editing_id);
  if (!clip) return draftKeys.some((key) => draft[key]) || !!draft.scenarios?.length;
  try {
    return (draft.ref ?? "").trim() !== clip.ref_id || !sameScenarios(draft.scenarios, clip.scenarios) || parseTime(draft.start) !== clip.start_seconds || parseTime(draft.end) !== clip.end_seconds || draft.note !== clip.note || JSON.stringify(splitTags(draft.tags)) !== JSON.stringify(clip.tags);
  } catch { return true; }
}

function videoDetail(video) {
  const parts = [`${video.clips.length} ${video.clips.length === 1 ? "clip" : "clips"}`, video.duration_seconds ? formatTime(video.duration_seconds) : "Unknown duration"];
  const authors = projectAnnotators([video]);
  if (authors.length === 1) parts.push(authors[0].label || "Unattributed");
  else if (authors.length > 1) parts.push(`${authors.length} annotators`);
  return parts.join(" · ");
}

/** "R4-C06", or "R4-C06 +2" for several referenced clips; hidden when no clip has a reference ID. */
function setVideoRefLabel(label, video) {
  const refs = videoRefIds(video);
  label.textContent = refs.length ? `${refs[0]}${refs.length > 1 ? ` +${refs.length - 1}` : ""}` : "";
  label.title = refs.length > 1 ? refs.join(", ") : "";
  label.hidden = !refs.length;
  return label;
}

function refBadge(clip) {
  const badge = el("button", "ref-badge", clip.ref_id);
  badge.type = "button";
  badge.title = `Copy reference ID ${clip.ref_id}`;
  badge.setAttribute("aria-label", badge.title);
  badge.addEventListener("click", () => copyText(clip.ref_id));
  return badge;
}

function renderLibraryFilters() {
  const annotators = projectAnnotators(project.videos);
  // Drop a selection whose last matching clip was deleted.
  if (!annotators.some((item) => item.key === libraryFilter.annotator)) libraryFilter.annotator = "";
  const option = (value, label) => { const node = el("option", "", label); node.value = value; return node; };
  $("library-annotator").replaceChildren(option("", "All annotators"), ...annotators.map((item) => option(item.key, item.label || "Unattributed")));
  $("library-status").replaceChildren(option("", "Any question status"), ...Object.entries(QUESTION_STATUS_FILTERS).map(([value, label]) => option(value, label)));
  $("library-scenario").replaceChildren(option("", "Any scenario"), ...Object.entries(SCENARIOS).map(([value, label]) => option(value, label)), option(NO_SCENARIO, "Clips without a scenario"));
  for (const key of ["annotator", "status", "scenario"]) $(`library-${key}`).value = libraryFilter[key];
  $("library-filters").hidden = !project.videos.length;
}

function renderVideos() {
  $("video-count").textContent = project.videos.length;
  renderProjectPicker();
  $("library-empty").hidden = !!project.videos.length;
  $("export-button").disabled = !project.videos.length;
  renderLibraryFilters();
  const visible = filterVideos(project.videos, libraryFilter);
  const filtering = Object.values(libraryFilter).some((value) => value.trim());
  $("library-filter-summary").hidden = !filtering;
  $("library-filter-count").textContent = `${visible.length} of ${project.videos.length} videos`;
  if (filtering && !visible.length) {
    $("video-list").replaceChildren(el("p", "library-no-results", "No videos match these filters."));
    return;
  }
  $("video-list").replaceChildren(...visible.flatMap((video) => {
    const row = el("div", "video-library-row");
    row.dataset.videoId = video.id;
    const button = el("button", `video-item${video.id === activeId ? " active" : ""}`);
    button.type = "button";
    button.dataset.videoId = video.id;
    button.title = video.title;
    button.setAttribute("aria-label", `Select video: ${video.title}`);
    if (video.id === activeId) button.setAttribute("aria-current", "true");
    const info = el("span", "video-item-info");
    info.append(setVideoRefLabel(el("span", "video-item-ref"), video), el("span", "video-item-title", video.title || video.video_id), el("span", "video-item-detail", videoDetail(video)));
    button.append(info);
    if (video.id === activeId) button.append(el("span", "video-item-indicator"));
    button.addEventListener("click", () => selectVideo(video.id));
    row.append(button, actionButton(`Delete video: ${video.title}`, "trash", () => deleteVideo(video.id), "delete-video-button"));
    return video.id === activeId ? [row, sidebarClips] : [row];
  }));
  renderSidebarClips();
}

/** The current video's clips, listed under it in the library. A click makes that clip the current one. */
const sidebarClips = el("div", "sidebar-clips");
sidebarClips.setAttribute("role", "group");
sidebarClips.setAttribute("aria-label", "Clips of the current video");
function renderSidebarClips() {
  const clips = sortedClips();
  const focused = sidebarClips.contains(document.activeElement) ? document.activeElement.dataset.clipId : null;
  sidebarClips.hidden = !clips.length;
  sidebarClips.replaceChildren(...clips.map((clip, index) => {
    const current = clip.id === qaClipId;
    const number = String(index + 1).padStart(3, "0");
    const button = el("button", `sidebar-clip${current ? " active" : ""}`);
    button.type = "button";
    button.dataset.clipId = clip.id;
    if (current) button.setAttribute("aria-current", "true");
    button.title = `Clip ${number}${clip.ref_id ? ` (${clip.ref_id})` : ""}: ${clock(clip.start_seconds)} to ${clock(clip.end_seconds)}`;
    button.append(
      el("span", "sidebar-clip-number mono", number),
      el("span", "sidebar-clip-time mono", `${formatTime(clip.start_seconds)} – ${formatTime(clip.end_seconds)}`),
      el("span", "sidebar-clip-detail", `${clip.ref_id ? `${clip.ref_id} · ` : ""}${clip.questions.length} ${clip.questions.length === 1 ? "question" : "questions"}`),
    );
    button.addEventListener("click", () => selectClip(clip.id));
    return button;
  }));
  if (focused) [...sidebarClips.children].find((button) => button.dataset.clipId === focused)?.focus();
}

function updateVideoMetadata(video) {
  // Player callbacks must not replace a button between pointer-down and click.
  const row = [...$("video-list").children].find((item) => item.dataset.videoId === video.id);
  const button = row?.querySelector(".video-item");
  if (button) {
    button.title = video.title;
    button.setAttribute("aria-label", `Select video: ${video.title}`);
    setVideoRefLabel(button.querySelector(".video-item-ref"), video);
    button.querySelector(".video-item-title").textContent = video.title || video.video_id;
    button.querySelector(".video-item-detail").textContent = videoDetail(video);
    const remove = row.querySelector(".delete-video-button");
    remove.title = `Delete video: ${video.title}`;
    remove.setAttribute("aria-label", remove.title);
  }
  if (video.id === activeId) $("clips-description").textContent = `Clips for ${video.title || video.video_id}, sorted by start time.`;
}

function renderStats() {
  let count = 0;
  let duration = 0;
  for (const video of project.videos) {
    count += video.clips.length;
    duration += video.clips.reduce((sum, clip) => sum + clip.end_seconds - clip.start_seconds, 0);
  }
  $("total-clips").textContent = String(count);
  $("total-duration").textContent = formatTime(duration);
}

function sortedClips() {
  return [...(currentVideo()?.clips || [])].sort((a, b) => a.start_seconds - b.start_seconds || a.end_seconds - b.end_seconds);
}
/** A clip's place among its video's clips by start time, as every part of the page shows it: 001, 002, … */
function clipNumber(clip) {
  return String(sortedClips().findIndex((item) => item.id === clip.id) + 1).padStart(3, "0");
}

/** Shows one of the three panels beside the player: the clip form, the current clip's questions, or all clips. */
function setWorkspaceTab(tab, { focus = false } = {}) {
  const changed = tab !== workspaceTab;
  workspaceTab = tab;
  for (const name of WORKSPACE_TABS) {
    const selected = name === tab;
    $(`panel-${name}`).hidden = !selected;
    $(`tab-${name}`).setAttribute("aria-selected", String(selected));
    $(`tab-${name}`).tabIndex = selected ? 0 : -1;
  }
  if (changed) { $("workspace-editor").scrollTop = 0; $("workspace").scrollTop = 0; } // whichever of the two scrolls in this layout
  if (focus) $(`tab-${tab}`).focus();
  if (tab === "questions") resizeQAFields(); // fields are measured only while they are shown
  renderEvidenceTimeline();
}

/**
 * Makes a saved clip the current one. An edit of another clip that is under way ends first, and unsaved changes in
 * it are dropped only after the annotator agrees; a draft of a new clip is kept.
 */
async function selectClip(id, tab = null) {
  const video = currentVideo();
  if (!video?.clips.some((clip) => clip.id === id)) return;
  if (editingId && editingId !== id) {
    if (isDirtyDraft(currentDraft(), video) && !await confirmAction("Leave the clip you are editing?", "Its unsaved changes will be discarded. Your saved clips will not change.", "Discard changes")) {
      renderQA(); // puts the clip selector back on the clip being edited
      return;
    }
    resetDraft();
  }
  if (qaClipId !== id) { qaClipId = id; qaQuestionId = null; }
  if (tab) setWorkspaceTab(tab, { focus: true }); // the control that was used may be in the panel that closes
  renderClips();
}

function renderClips() {
  const allClips = sortedClips();
  const video = currentVideo();
  $("clips-description").textContent = video
    ? `Clips for ${video.title || video.video_id}, sorted by start time.`
    : "Load a video, then add clips to this list.";
  const query = $("clips-search").value.trim().toLocaleLowerCase();
  const clips = allClips.filter((clip) => `${clip.ref_id} ${clip.note} ${clip.tags.join(" ")} ${scenarioLabels(clip.scenarios).join(" ")} ${(clip.questions || []).map(q => q.prompt).join(" ")}`.toLocaleLowerCase().includes(query));
  $("clip-count").textContent = allClips.length;
  $("tab-clips-count").textContent = String(allClips.length);
  $("clips-empty").hidden = allClips.length > 0;
  $("clips-table-container").hidden = !clips.length;
  $("clips-table-container").classList.toggle("has-refs", clips.some((clip) => clip.ref_id));
  $("no-results").hidden = !allClips.length || !!clips.length;
  $("clips-body").replaceChildren(...clips.map((clip) => {
    const number = String(allClips.indexOf(clip) + 1).padStart(3, "0");
    const row = el("tr", clip.id === editingId ? "editing" : "");
    row.dataset.clipId = clip.id;
    const numberCell = el("td");
    const numberLabel = el("div", "clip-number");
    const play = actionButton(`Play clip ${number}`, "play", () => previewInterval(clip.start_seconds, clip.end_seconds));
    play.dataset.action = "play-clip";
    play.disabled = !playerReady;
    const identity = el("span", "clip-identity");
    if (clip.ref_id) identity.append(refBadge(clip));
    identity.append(el("span", "clip-sequence", number));
    numberLabel.append(play, identity);
    numberCell.append(numberLabel);
    const timeCell = el("td");
    timeCell.append(el("div", "clip-time", `${clock(clip.start_seconds)} → ${clock(clip.end_seconds)}`), el("div", "clip-length", `${(clip.end_seconds - clip.start_seconds).toFixed(3)} s`));
    const noteCell = el("td");
    const note = el("div", `clip-note-text${clip.note ? "" : " empty"}`, clip.note || "No note");
    note.title = clip.note;
    noteCell.append(note);
    const qaButton = el("button", "text-button", `${clip.questions.length} ${clip.questions.length === 1 ? "question" : "questions"} · Design QA →`);
    qaButton.type = "button";
    qaButton.addEventListener("click", () => selectClip(clip.id, "questions"));
    noteCell.append(qaButton);
    const tagCell = el("td");
    tagCell.append(...scenarioLabels(clip.scenarios).map((label) => { const item = el("span", "clip-scenario", label); item.title = `Scenario: ${label}`; return item; }));
    const tags = el("div", "tag-list");
    tags.append(...clip.tags.map((tag) => { const item = el("span", "clip-tag", tag); item.title = tag; return item; }));
    tagCell.append(tags);
    const actionsCell = el("td");
    const actions = el("div", "row-actions");
    actions.append(actionButton(`Download clip ${number}`, "download", () => downloadUI?.open(clip)), actionButton(`Edit clip ${number}`, "edit", () => editClip(clip)), actionButton(`Delete clip ${number}`, "trash", () => deleteClip(clip), "delete-clip"));
    actionsCell.append(actions);
    row.append(numberCell, timeCell, noteCell, tagCell, actionsCell);
    return row;
  }));
  renderTimeline();
  renderQA();
  downloadUI?.refresh();
}

function renderTimeline() {
  const duration = knownDuration();
  $("timeline-middle").textContent = duration ? formatTime(duration / 2) : "--:--";
  $("timeline-end").textContent = duration ? formatTime(duration) : "--:--";
  $("clip-timeline").replaceChildren();
  if (!duration) return;
  for (const [index, clip] of sortedClips().entries()) {
    const band = el("button", "timeline-clip");
    const label = `Clip ${index + 1}${clip.ref_id ? ` (${clip.ref_id})` : ""}: ${clock(clip.start_seconds)} to ${clock(clip.end_seconds)}`;
    band.title = label;
    band.setAttribute("aria-label", label);
    band.style.left = `${Math.min(100, clip.start_seconds / duration * 100)}%`;
    band.style.width = `${Math.max(0, Math.min(clip.end_seconds, duration) - clip.start_seconds) / duration * 100}%`;
    band.disabled = !playerReady;
    band.addEventListener("click", () => previewInterval(clip.start_seconds, clip.end_seconds));
    $("clip-timeline").append(band);
  }
}

function renderCurrentVideo() {
  const video = currentVideo();
  $("clip-fields").disabled = !video;
  $("video-title").disabled = !video;
  $("video-title").value = video?.title ?? "";
  $("video-copy-actions").hidden = !video;
  $("copy-video-id").textContent = video?.video_id ?? "Copy ID";
  $("copy-video-id").setAttribute("aria-label", video ? `Copy YouTube ID: ${video.video_id}` : "Copy YouTube ID");
  $("source-link").hidden = !video;
  if (video) $("source-link").href = video.url;
  $("video-empty").hidden = !!video;
  $("workspace").classList.toggle("has-video", !!video); // the hint under the link field is for the empty page
  $("youtube-mount").hidden = !video;
  schedulePlayerFit(); // with no video the card is never fixed
  renderVideos();
  restoreDraft();
  renderClips();
  renderStats();
  downloadUI?.refresh();
}

function selectVideo(id, start = null) {
  const selected = project.videos.find((video) => video.id === id);
  if (!selected) return showToast("This video is no longer in the library.", true);
  if (id === activeId) {
    if (playerReady) {
      if (start !== null) seek(start);
      showToast(`Current video: ${selected.title || selected.video_id}`);
    } else {
      loadPlayer(selected, start ?? 0);
      showToast("Reconnecting to this video. Your clips and draft are unchanged.");
    }
    return;
  }
  rememberDraft(false);
  activeId = id;
  mediaDuration = 0;
  $("clips-search").value = "";
  renderCurrentVideo();
  persistWorkspace();
  loadPlayer(selected, start ?? 0);
  showToast(`Switched to ${selected.title || selected.video_id}`);
}

function addVideo(input) {
  try {
    const parsed = parseYouTubeUrl(input);
    let video = project.videos.find((item) => item.video_id === parsed.video_id);
    const existing = !!video;
    if (!video) {
      if (project.videos.length >= LIMITS.videos) throw new Error(`A project can contain up to ${LIMITS.videos} videos. Export this batch before starting another.`);
      video = createVideo(parsed);
      project.videos.push(video);
      persistProject();
    }
    selectVideo(video.id, parsed.start_seconds);
    $("source-url").value = "";
    fieldError("source-error");
    showToast(existing ? "Opened the existing video. Your annotations are unchanged." : "Video added to your workspace");
  } catch (error) { fieldError("source-error", error.message); }
}

async function deleteVideo(id) {
  const video = project.videos.find((item) => item.id === id);
  if (!video) return;
  const count = video.clips.length;
  if (!await confirmAction("Delete this video?", `Remove “${video.title || video.video_id}” from this workspace?\nThis removes the video, its ${count} saved ${count === 1 ? "clip" : "clips"}, and its unfinished draft.\nDownloaded files, existing JSON exports, and running downloads will not be changed.`, "Delete video")) return;
  const index = project.videos.findIndex((item) => item.id === id);
  if (index < 0) return;
  rememberDraft(false);
  const wasActive = activeId === id;
  project.videos.splice(index, 1);
  delete drafts[id];
  if (wasActive) {
    activeId = project.videos[Math.min(index, project.videos.length - 1)]?.id ?? null;
    $("clips-search").value = "";
    mediaDuration = 0;
    if (!activeId) clearPlayer();
    renderCurrentVideo();
    if (activeId) loadPlayer(currentVideo());
  } else {
    renderVideos();
    renderStats();
    downloadUI?.refresh();
  }
  persistProject();
  persistWorkspace();
  showToast("Video and its annotations removed from this workspace");
}

function playerNotice(message = "", retry = false) {
  $("player-notice-text").textContent = message;
  $("player-notice").hidden = !message;
  $("retry-player").hidden = !retry;
}

/**
 * Where the player is. Right after a seek of ours the player still reports its old position, so until it reports the
 * new one this is the position that was asked for: a step or a capture that follows a seek at once starts from there.
 */
function playerPosition() {
  const reported = player?.getCurrentTime?.();
  if (!pendingSeek) return reported;
  const { time, arrived } = positionAfterSeek({ reported, pending: pendingSeek, waitedMs: Date.now() - pendingSeek.at });
  if (arrived) pendingSeek = null;
  return time;
}

/** The player position in the current video; NaN while the player is not ready or still holds another video. */
function playerTime() {
  return playerReady && playerVideoId === activeId ? playerPosition() : NaN;
}

/** The step buttons of the player's control row, with the seconds each one moves. The small steps pause the video. */
const STEP_BUTTONS = {
  "seek-back": -PLAYER_STEPS.skip, "step-back-fine": -PLAYER_STEPS.fine, "step-back-frame": -PLAYER_STEPS.frame,
  "step-forward-frame": PLAYER_STEPS.frame, "step-forward-fine": PLAYER_STEPS.fine, "seek-forward": PLAYER_STEPS.skip,
};

function setPlayerReady(ready) {
  playerReady = ready;
  if (!ready) pendingSeek = null;
  if (!ready) updateEvidencePlayhead(NaN);
  timelineUI?.track.classList.toggle("is-static", !ready);
  for (const id of ["play-toggle", ...Object.keys(STEP_BUTTONS), "playback-rate", "capture-start", "capture-end"]) $(id).disabled = !ready;
  $("seek-range").disabled = !ready || !knownDuration();
  updateSelectionDuration();
  // Keep annotation/download controls stable as the asynchronous player loads.
  for (const button of $("clips-body").querySelectorAll('[data-action="play-clip"]')) button.disabled = !ready;
  for (const button of $("qa-editor").querySelectorAll('[data-action="play-evidence"]')) button.disabled = !ready;
  renderTimeline();
}

function ensureYouTubeAPI() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    const timer = setTimeout(() => { script.remove(); reject(new Error("The YouTube connection timed out. Check your network; you can still enter times and save clips manually.")); }, 15000);
    window.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(window.YT); };
    script.onerror = () => { clearTimeout(timer); script.remove(); reject(new Error("Could not load YouTube. Check your network or browser blockers. Manual annotation is still available.")); };
    document.head.append(script);
  }).catch((error) => { apiPromise = null; throw error; });
  return apiPromise;
}

function clearPlayer() {
  playerGeneration += 1;
  preview = null;
  playbackBounded = false;
  mediaDuration = 0;
  lastDurationSave = 0;
  if (player) { try { player.destroy(); } catch { /* A disconnected iframe may already be gone. */ } }
  player = null;
  playerVideoId = null;
  $("youtube-mount").replaceChildren();
  setPlayerReady(false);
  updatePlayButton(false);
  playerNotice();
  $("current-time").textContent = "00:00.000";
  $("video-duration").textContent = "--:--";
  $("seek-range").value = "0";
  $("seek-range").max = "1";
  $("seek-range").style.background = "";
  $("playback-rate").value = "1";
  $("player-footnote").textContent = "Playback needs internet · Times can also be entered manually";
}

async function loadPlayer(video, start = 0) {
  const generation = ++playerGeneration;
  preview = null;
  playbackBounded = false;
  lastDurationSave = 0;
  mediaDuration = 0;
  if (player) { try { player.destroy(); } catch { /* A disconnected iframe may already be gone. */ } }
  player = null;
  playerVideoId = video.id;
  setPlayerReady(false);
  $("current-time").textContent = clock(start);
  $("video-duration").textContent = video.duration_seconds ? formatTime(video.duration_seconds) : "--:--";
  $("seek-range").value = "0";
  $("seek-range").style.background = "";
  $("playback-rate").value = "1";
  updatePlayButton(false);
  playerNotice("Connecting to YouTube… You can enter annotation times manually while waiting.");
  const iframe = document.createElement("iframe");
  iframe.id = "youtube-player";
  iframe.title = `YouTube player: ${video.title}`;
  iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  const source = new URL(`https://www.youtube.com/embed/${video.video_id}`);
  source.search = new URLSearchParams({ enablejsapi: "1", origin: location.origin, playsinline: "1", rel: "0", hl: "en", start: String(Math.floor(start)) });
  iframe.src = source.href;
  $("youtube-mount").replaceChildren(iframe);
  let readyTimer;
  try {
    const YT = await ensureYouTubeAPI();
    if (generation !== playerGeneration) return;
    readyTimer = setTimeout(() => {
      if (generation === playerGeneration && !playerReady) playerNotice("The player is not responding. Open the original video and enter times manually, or retry the connection.", true);
    }, 18000);
    player = new YT.Player(iframe, {
      events: {
        onReady(event) {
          if (generation !== playerGeneration) return;
          clearTimeout(readyTimer);
          player = event.target;
          setPlayerReady(true);
          playerNotice();
          updatePlayer();
          const title = player.getVideoData?.()?.title;
          if (typeof title === "string" && title && video.title === `YouTube · ${video.video_id}`) {
            video.title = title.slice(0, 500);
            $("video-title").value = video.title;
            updateVideoMetadata(video);
            persistProject();
          }
        },
        onStateChange(event) {
          if (generation !== playerGeneration) return;
          // Playback that starts while a seek is awaited: the position moves on from the one asked for.
          if (event.data === YT.PlayerState.PLAYING && pendingSeek) pendingSeek.moving = true;
          updatePlayButton(event.data === YT.PlayerState.PLAYING);
          if (preview && (event.data === YT.PlayerState.ENDED || (event.data === YT.PlayerState.PAUSED && player.getCurrentTime() >= preview.end - 0.1))) {
            preview = null;
            $("player-footnote").textContent = "Clip preview finished · Ready for your next annotation";
          }
          updatePlayer();
        },
        onPlaybackRateChange(event) { if (generation === playerGeneration) $("playback-rate").value = String(event.data); },
        onAutoplayBlocked() {
          if (generation === playerGeneration) playerNotice("Your browser blocked autoplay. Click Play inside the video before previewing a clip.");
        },
        onError(event) {
          if (generation !== playerGeneration) return;
          clearTimeout(readyTimer);
          preview = null;
          setPlayerReady(false);
          const errors = {
            2: "YouTube could not recognize this video link.",
            5: "This browser could not play the video. Try another browser.",
            100: "This video is unavailable, deleted, or private.",
            101: "The owner does not allow embedded playback. Use Original video to watch it.",
            150: "The owner does not allow embedded playback. Use Original video to watch it.",
            153: "YouTube could not verify the player origin. Check Referer blockers or try another browser.",
          };
          playerNotice(`${errors[event.data] || `YouTube playback error (${event.data}).`} You can still enter times and export annotations.`, true);
        },
      },
    });
  } catch (error) {
    clearTimeout(readyTimer);
    if (generation === playerGeneration) playerNotice(error.message, true);
  }
}

function updatePlayButton(playing) {
  $("play-toggle").classList.toggle("playing", playing);
  $("play-toggle").setAttribute("aria-label", playing ? "Pause" : "Play");
  $("play-toggle").replaceChildren(icon(playing ? "pause" : "play"));
}

let lastDurationSave = 0;
function reconcileDuration(video) {
  if (!video || !mediaDuration) return false;
  // An external duration must never make existing annotations invalid on reload.
  const inBounds = video.clips.every((clip) => clip.end_seconds <= mediaDuration);
  const duration = inBounds ? mediaDuration : null;
  if (!inBounds) playerNotice("Some saved clips exceed the duration reported by YouTube. Please review them; their annotations have been preserved.");
  if (video.duration_seconds === duration) return false;
  video.duration_seconds = duration;
  return true;
}

function updatePlayer() {
  if (!playerReady || !player) return;
  const current = playerPosition();
  const duration = player.getDuration?.();
  if (!Number.isFinite(current) || current < 0) return;
  const video = currentVideo();
  if (Number.isFinite(duration) && duration > 0 && Math.abs(duration - mediaDuration) > 0.001) {
    mediaDuration = Math.round(duration * 1000) / 1000;
    $("video-duration").textContent = formatTime(mediaDuration);
    $("seek-range").max = String(mediaDuration);
    $("seek-range").disabled = false;
    renderTimeline();
    updateSelectionDuration();
  }
  // Retry independently of display updates, including after a rapid video switch.
  if (Date.now() - lastDurationSave > 3000) {
    lastDurationSave = Date.now();
    if (reconcileDuration(video)) { persistProject(); updateVideoMetadata(video); }
  }
  $("current-time").textContent = clock(current);
  if (document.activeElement !== $("seek-range")) $("seek-range").value = String(current);
  if (mediaDuration) $("seek-range").style.background = `linear-gradient(to right, #6da995 ${Math.min(100, current / mediaDuration * 100)}%, #e9eeed 0)`;
  updateEvidencePlayhead(current);
}

function seek(time, { pause = false } = {}) {
  if (!playerReady) return;
  preview = null;
  playbackBounded = false;
  const bounded = Math.max(0, Math.min(knownDuration() ?? Infinity, time));
  const state = player.getPlayerState?.();
  if (pause) player.pauseVideo();
  pendingSeek = { time: bounded, moving: !pause && (state === 1 || state === 3), from: player.getCurrentTime?.(), at: Date.now() };
  player.seekTo(bounded, true);
  // From any state but paused, YouTube starts playing after a seek; a small step leaves the video paused.
  if (pause && state !== 2) player.pauseVideo();
  $("current-time").textContent = clock(bounded);
  updateEvidencePlayhead(bounded);
  $("player-footnote").textContent = "Playback needs internet · Times refer to the original video";
}

/**
 * Moves the player by a step from where it is, counting a step that is still on its way, so quick clicks add up.
 * A step ends at the start or the end of the video, not at the clip's limits. A small step pauses the video first:
 * a step of that size means nothing while the video plays.
 */
function stepPlayer(step) {
  if (!playerReady) return;
  const from = playerPosition();
  if (!Number.isFinite(from) || from < 0) return;
  seek(steppedTime(from, step, knownDuration()), { pause: Math.abs(step) < 1 });
}

function togglePlay() {
  if (!playerReady) return;
  preview = null;
  const playing = player.getPlayerState() === 1;
  // seekTo clears a previous endSeconds bound before normal playback resumes.
  if (playbackBounded) { player.seekTo(playerPosition(), true); playbackBounded = false; }
  if (playing) player.pauseVideo();
  else { if (pendingSeek) pendingSeek.moving = true; player.playVideo(); }
}

function previewInterval(start, end) {
  if (!playerReady) return showToast("The player is not ready. Manual annotation is still available.", true);
  preview = { start, end };
  playbackBounded = true;
  pendingSeek = null; // the video is loaded again at the span's start; no seek of ours is awaited
  // Let YouTube enforce the endpoint even when background timers are throttled.
  player.loadVideoById({ videoId: currentVideo().video_id, startSeconds: start, endSeconds: end });
  $("player-footnote").textContent = `Previewing ${clock(start)} – ${clock(end)}`;
}

/** The tooltip of a button that puts the player position into a time field, with that position when there is one. */
function captureHint(edge) {
  const now = playerTime();
  return `Set the ${edge} to the player's position${Number.isFinite(now) && now >= 0 ? ` (${clock(now)})` : ""}`;
}
/** Keeps a capture button's tooltip at the position it would take, each time the button is pointed at or focused. */
function showsCaptureHint(button, edge) {
  button.title = captureHint(edge);
  for (const name of ["pointerenter", "focus"]) button.addEventListener(name, () => { button.title = captureHint(edge); });
  return button;
}

function captureTime(id) {
  if (!playerReady) return;
  const value = playerPosition();
  if (!Number.isFinite(value) || value < 0) return;
  $(id).value = clock(value);
  rememberDraft();
  updateSelectionDuration();
  fieldError("clip-error");
}

function draftClip() {
  return createClip({
    ref_id: $("clip-ref").value,
    start_seconds: parseTime($("clip-start").value), end_seconds: parseTime($("clip-end").value),
    note: $("clip-note").value, tags: splitTags($("clip-tags").value), scenarios: clipScenarios,
  }, knownDuration(), project.annotator);
}

function updateSelectionDuration() {
  try {
    const start = parseTime($("clip-start").value);
    const end = parseTime($("clip-end").value);
    if (end <= start || (knownDuration() && end > knownDuration())) throw new Error("invalid interval");
    $("selection-duration").textContent = `${(end - start).toFixed(3)} s`;
    $("preview-draft").disabled = !playerReady;
  } catch {
    $("selection-duration").textContent = $("clip-start").value && $("clip-end").value ? "Check the range" : "Select a range";
    $("preview-draft").disabled = true;
  }
}

function saveClip(event) {
  event?.preventDefault();
  const video = currentVideo();
  if (!video) return;
  try {
    const clip = draftClip();
    const existing = video.clips.findIndex((item) => item.id === editingId);
    if (existing < 0 && (video.clips.length >= LIMITS.clipsPerVideo || project.videos.reduce((sum, item) => sum + item.clips.length, 0) >= LIMITS.totalClips)) {
      throw new Error("This batch has reached the clip limit. Export it before starting another batch.");
    }
    const outside = existing >= 0 ? spansOutside(video.clips[existing], clip.start_seconds, clip.end_seconds) : 0;
    if (outside) throw new Error(`${outside} evidence ${outside === 1 ? "span lies" : "spans lie"} outside the new range. Adjust the question evidence first, or keep the clip boundaries.`);
    // Editing keeps the original author; attribution records who created the clip.
    if (existing >= 0) video.clips[existing] = { ...video.clips[existing], ...clip, annotator: video.clips[existing].annotator, questions: video.clips[existing].questions, subtitle_status: video.clips[existing].subtitle_status, id: editingId, created_at: video.clips[existing].created_at };
    else video.clips.push(clip);
    qaClipId = existing >= 0 ? editingId : clip.id;
    reconcileDuration(video);
    persistProject();
    resetDraft();
    $("clips-search").value = "";
    renderVideos();
    renderClips();
    renderStats();
    const saved = existing >= 0 ? video.clips[existing] : clip;
    // Duplicates are allowed (e.g. a deliberate re-cut) but usually signal a typo, so say so.
    const duplicates = refIdConflicts(project.videos, saved.ref_id, saved.id).length;
    if (duplicates) showToast(`Saved. Reference ID ${saved.ref_id} is also used by ${duplicates} other ${duplicates === 1 ? "clip" : "clips"}.`, true);
    else showToast(existing >= 0 ? "Clip changes saved" : "Clip added to the list");
  } catch (error) { fieldError("clip-error", error.message); }
}

function confirmAction(title, message, acceptLabel) {
  const dialog = $("confirm-dialog");
  if (dialog.open) return Promise.resolve(false);
  $("confirm-title").textContent = title;
  $("confirm-message").textContent = message;
  $("confirm-accept").textContent = acceptLabel;
  return new Promise((resolve) => {
    let accepted = false;
    $("confirm-accept").onclick = () => { accepted = true; dialog.close(); };
    $("confirm-cancel").onclick = () => dialog.close();
    dialog.addEventListener("close", () => resolve(accepted), { once: true });
    dialog.showModal();
    $("confirm-cancel").focus();
  });
}

async function editClip(clip) {
  if (clip.id === editingId) { setWorkspaceTab("clip"); $("clip-start").focus(); return; } // its form may be in a closed panel
  const video = currentVideo();
  if (isDirtyDraft(currentDraft(), video) && !await confirmAction("Edit this clip?", "This will replace the unfinished draft in the editor. Your saved clips will not change.", "Start editing")) return;
  qaClipId = clip.id;
  drafts[activeId] = { ref: clip.ref_id, start: clock(clip.start_seconds), end: clock(clip.end_seconds), note: clip.note, tags: clip.tags.join(", "), scenarios: [...clip.scenarios], editing_id: clip.id };
  restoreDraft();
  persistWorkspace();
  setWorkspaceTab("clip");
  renderClips();
  $("clip-start").focus();
}

async function deleteClip(clip) {
  const video = currentVideo();
  if (!await confirmAction("Delete this annotation?", `${clock(clip.start_seconds)} → ${clock(clip.end_seconds)}\nThis clip and all of its questions will be deleted. The original video and previously exported files will not change.`, "Delete clip")) return;
  video.clips = video.clips.filter((item) => item.id !== clip.id);
  if (editingId === clip.id) resetDraft();
  persistProject();
  renderVideos();
  renderClips();
  renderStats();
  showToast("Clip deleted");
}

function downloadJson(content, filename) {
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportProject() {
  rememberDraft();
  const pending = project.videos.some((video) => isDirtyDraft(drafts[video.id], video));
  if (pending && !await confirmAction("You have unfinished clip drafts", "Exports contain saved clips only. Cancel to save your draft first, or continue with the annotations already saved.", "Export saved clips")) return;
  try {
    const data = { ...validateProject(project), exported_at: new Date().toISOString() };
    const clean = (value) => value.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    const filename = [clean(project.project_name) || "omnitalk", clean(project.annotator.id), new Date().toISOString().slice(0, 10)].filter(Boolean).join("_");
    latestExport = { content: `${JSON.stringify(data, null, 2)}\n`, filename: `${filename}.json`, path: null };
    $("export-button").disabled = true;
    $("export-path-container").hidden = true;
    $("export-feedback").textContent = isStaticMode
      ? "JSON prepared. Your browser handles the download location. If no file appears, use Download a copy or Copy JSON."
      : "Saving annotations through the local server…";
    $("export-feedback").classList.remove("error");
    $("export-dialog").showModal();
    try {
      if (isStaticMode) {
        downloadJson(latestExport.content, latestExport.filename);
        return;
      }
      const response = await fetch("/api/exports", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: latestExport.content,
        signal: AbortSignal.timeout(30000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The local server could not save the file.");
      latestExport.path = result.path;
      $("export-path").value = result.path;
      $("export-path-container").hidden = false;
      $("export-feedback").textContent = "JSON saved on your computer. The file is ready to share.";
      memoryNeedsBackup = pending;
    } catch (error) {
      $("export-feedback").classList.add("error");
      $("export-feedback").textContent = `Local save failed: ${error.message}. Your data is still here. Copy JSON, or download a copy in a browser that allows file downloads.`;
    } finally { $("export-button").disabled = !project.videos.length; }
  } catch (error) { showToast(`Export failed: ${error.message}`, true); }
}

const projectLabel = (item) => `${item.project_name || "Untitled project"} · ${item.videos.length} ${item.videos.length === 1 ? "video" : "videos"}`;
const lastActive = new Map();

function renderProjectPicker() {
  const items = [project, ...shelf].sort((x, y) => x.created_at.localeCompare(y.created_at) || x.project_id.localeCompare(y.project_id));
  $("project-picker").hidden = items.length < 2 && !project.videos.length; // a lone project stays removable
  $("project-select").replaceChildren(...items.map((item) => {
    const option = el("option", "", projectLabel(item));
    option.value = item.project_id;
    return option;
  }));
  $("project-select").value = project.project_id;
}

/** Make `next` the open project; `keep` says whether the previously open one stays loaded. */
function showProject(next, keep) {
  if (keep) {
    rememberDraft(false);
    draftShelf[project.project_id] = drafts;
    lastActive.set(project.project_id, activeId);
    shelf.push(project);
  }
  shelf = shelf.filter((item) => item !== next);
  project = next;
  drafts = draftShelf[next.project_id] ?? {};
  delete draftShelf[next.project_id];
  const remembered = lastActive.get(next.project_id);
  activeId = next.videos.some((video) => video.id === remembered) ? remembered : next.videos[0]?.id ?? null;
  mediaDuration = 0;
  $("clips-search").value = "";
  clearLibraryFilters(false);
  renderProfile();
  renderCurrentVideo();
  if (currentVideo()) loadPlayer(currentVideo());
  else clearPlayer();
  persistWorkspace(); // which project is open lives beside the drafts; the project list itself is unchanged
}

function switchProject(id) {
  const next = shelf.find((item) => item.project_id === id);
  if (next) showProject(next, true);
  else renderProjectPicker();
}

async function deleteProject() {
  const count = project.videos.length;
  if (!await confirmAction("Remove this loaded file?", `Remove “${project.project_name || "Untitled project"}” with ${count} ${count === 1 ? "video" : "videos"} from browser storage?\nThis removes its videos, clips, and unfinished drafts from this browser. Downloaded files and existing JSON exports are not changed.`, "Remove file")) return;
  drafts = {};
  lastActive.delete(project.project_id);
  const next = shelf[0] ?? createProject();
  showProject(next, false);
  persistProject(false);
  showToast("Loaded file removed from browser storage");
}

async function importProjects(files) {
  files = [...files || []];
  if (!files.length) return;
  try {
    if (files.some((file) => file.size > 20 * 1024 * 1024) && !await confirmAction("Import a large JSON file?", "A selected file is larger than 20 MB and may take a while to read. Your workspace will not change until every file passes validation.", "Read files")) return;
    const imported = [];
    for (const file of files) {
      try { imported.push(validateProject(JSON.parse((await file.text()).replace(/^\uFEFF/, "")))); }
      catch (error) { throw new Error(files.length > 1 ? `${file.name}: ${error.message}` : error.message); }
    }
    const loaded = new Set([project, ...shelf].map((item) => item.project_id));
    const fresh = imported.filter((item) => !loaded.has(item.project_id) && loaded.add(item.project_id));
    const skipped = imported.length - fresh.length;
    if (!fresh.length) { showToast("Those files are already loaded. Remove one first to load it again."); return; }
    rememberDraft(false);
    const blank = !project.videos.length && !Object.keys(drafts).length;
    // Save both keys of the candidate state first; if either does not fit, nothing on screen or in storage changes.
    // The small workspace key goes first: if the project list then fails, it is put back. If the page stops in
    // between, a pointer to a not-yet-stored project falls back to the first stored one, and drafts stay keyed by project.
    const kept = blank ? shelf : [project, ...shelf];
    const previousWorkspace = storedValues.get(WORKSPACE_KEY) ?? null;
    const workspace = {
      project_id: fresh[0].project_id, active_video_id: fresh[0].videos[0]?.id ?? null, drafts: {},
      other_drafts: blank ? draftShelf : { ...draftShelf, [project.project_id]: drafts },
    };
    const saved = writeStorage(WORKSPACE_KEY, workspace, { soft: true })
      && (writeStorage(PROJECTS_KEY, projectsPayload([...kept, ...fresh]), { soft: true }) || (restoreStorageValue(WORKSPACE_KEY, previousWorkspace), false));
    if (!saved) {
      showToast(storageBlocked ? "Import failed: autosave is paused. Export your annotations and reload first." : "Import failed: the browser has no storage space left. Remove a loaded file or export and clear data, then try again.", true);
      return;
    }
    shelf.push(...fresh.slice(1));
    showProject(fresh[0], !blank);
    showToast(`Loaded ${fresh.length} ${fresh.length === 1 ? "file" : "files"}; use the file selector to switch${skipped ? ` (${skipped} already loaded, skipped)` : ""}.`);
  } catch (error) { showToast(`Import failed: ${error.message}`, true); }
  finally { $("import-file").value = ""; }
}

function renderProfile() {
  $("project-name").value = project.project_name;
  $("annotator-id").value = project.annotator.id;
  $("annotator-name").value = project.annotator.name;
  $("participant-avatar").textContent = [...(project.annotator.name || project.annotator.id || "A")][0].toLocaleUpperCase();
  renderProjectPicker();
}

function resizeQATextarea(input) {
  if (!input.clientWidth) return; // Hidden fields are measured when the panel opens.
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
}
function resizeQAFields() {
  for (const input of $("qa-editor").querySelectorAll("textarea")) resizeQATextarea(input);
}
// Only width changes affect wrapping; ignore height changes from autosizing itself.
if (typeof ResizeObserver !== "undefined") {
  let editorWidth;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === editorWidth) return;
    editorWidth = entry.contentRect.width;
    resizeQAFields();
  }).observe($("qa-editor"));
} else {
  window.addEventListener("resize", resizeQAFields);
}

/**
 * One-column layout: the video card stays at the top of the workspace only while a video is loaded and the panels keep
 * PANEL_ROOM px in view under it (the rules are in styles.css, under player-fixed, and apply only in that layout). The
 * room is measured, so whatever makes it smaller or the card taller (a storage warning, a player notice with Retry, a
 * link error, a low window) lets the card scroll with the page instead. The card's fixed height is worked out the same
 * way whether it is fixed or not, so the choice does not flip back and forth.
 */
const PANEL_ROOM = 200;
const layoutObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => schedulePlayerFit());
let playerFitPending = false;
function fitPlayer() {
  playerFitPending = false;
  const workspace = $("workspace");
  const room = workspace.clientHeight;
  const stageHeight = Math.round(Math.min(300, Math.max(130, room / 4)));
  const fixedHeight = $("video-card").offsetHeight - $("player-stage").offsetHeight - $("video-card-footer").offsetHeight + stageHeight;
  workspace.style.setProperty("--fixed-stage-height", `${stageHeight}px`);
  workspace.classList.toggle("player-fixed", Boolean(currentVideo()) && room - fixedHeight >= PANEL_ROOM);
}
/** Fits the card once the layout has settled, outside the observer's callback (a size change there would be reported late). */
function schedulePlayerFit() {
  if (!layoutObserver || playerFitPending) return; // without a layout engine there is nothing to measure
  playerFitPending = true;
  setTimeout(fitPlayer, 0);
}
layoutObserver?.observe($("workspace")); // the window, the library, the storage warning
layoutObserver?.observe($("video-card")); // notices and errors in the card

// Question drafts are part of the project: every edit is persisted immediately.
function qaClip() { return currentVideo()?.clips.find(c => c.id === qaClipId); }
function qaSave(q, { listChanged = true } = {}) {
  const clip = qaClip();
  if (!clip) return;
  const time = new Date().toISOString();
  if (q) { q.updated_at = time; q.status = "draft"; }
  clip.updated_at = time;
  persistProject();
  if (listChanged) {
    renderQAList();
    if (libraryFilter.status) renderVideos();
  }
  const state = $("qa-state");
  if (state && q) state.textContent = (storageBlocked ? "Draft · export a backup" : "Draft · edits saved locally");
}
function qaButton(label, handler, className = "button secondary") {
  const button = el("button", className, label); button.type = "button";
  button.addEventListener("click", handler); return button;
}
function renderQAList() {
  const clip = qaClip();
  if (!clip) return;
  $("qa-list").replaceChildren(...clip.questions.map((q, i) => {
    const button = qaButton("", () => { qaQuestionId = q.id; renderQAEditor(); renderQAList(); }, `qa-question${q.id === qaQuestionId ? " active" : ""}`);
    button.setAttribute("aria-current", String(q.id === qaQuestionId));
    button.append(el("span", "qa-question-number", `Q${i + 1} · ${q.status === "ready" ? "Ready" : "Draft"}`), el("strong", "", q.prompt || "Untitled question"));
    return button;
  }));
}
function renderCurrentClip(clip, clips) {
  const index = clips.indexOf(clip);
  $("current-clip").hidden = !clip;
  $("clip-previous").disabled = index <= 0;
  $("clip-next").disabled = index < 0 || index >= clips.length - 1;
  $("tab-questions-count").textContent = String(clip?.questions.length ?? 0);
  $("current-clip-card").hidden = !clip;
  renderEditorTitle();
  if (!clip) return;
  $("current-clip-title").textContent = `Clip ${clipNumber(clip)}${clip.ref_id ? ` · ${clip.ref_id}` : ""}`;
  $("current-clip-time").textContent = `${clock(clip.start_seconds)} – ${clock(clip.end_seconds)} · ${(clip.end_seconds - clip.start_seconds).toFixed(3)} s`;
  const detail = [scenarioLabels(clip.scenarios).join("; "), clip.note].filter(Boolean).join(" · ");
  $("current-clip-detail").textContent = detail;
  $("current-clip-detail").title = detail; // the line is cut to fit; the whole text is in the tooltip
  $("current-clip-detail").hidden = !detail;
  $("current-clip-edit").hidden = clip.id === editingId; // the form below is already editing it
}
function renderQA() {
  const clips = sortedClips();
  // A clip that is being edited is the current clip, also when its draft comes back with its video.
  if (editingId && editingId !== qaClipId && clips.some(c => c.id === editingId)) { qaClipId = editingId; qaQuestionId = null; }
  if (!clips.some(c => c.id === qaClipId)) { qaClipId = clips[0]?.id ?? null; qaQuestionId = null; }
  const clip = qaClip();
  renderCurrentClip(clip, clips);
  renderSidebarClips();
  $("qa-add").disabled = !clip || clip.questions.length >= 100;
  $("qa-content").hidden = !clip;
  $("qa-context").textContent = clip ? `${clip.ref_id ? `${clip.ref_id} · ` : ""}${clock(clip.start_seconds)} – ${clock(clip.end_seconds)}${clip.scenarios.length ? ` · ${scenarioLabels(clip.scenarios).join("; ")}` : ""} · ${clip.questions.length} ${clip.questions.length === 1 ? "question" : "questions"}` : "Save a clip, then design its questions here.";
  $("qa-clip-select").replaceChildren(...clips.map((c, i) => { const o = el("option", "", `${c.ref_id || `Clip ${i + 1}`} · ${clock(c.start_seconds)} – ${clock(c.end_seconds)}`); o.value = c.id; return o; }));
  $("qa-copy-ref").hidden = !clip?.ref_id;
  $("qa-copy-ref").textContent = clip?.ref_id ?? "";
  $("qa-copy-ref").setAttribute("aria-label", clip?.ref_id ? `Copy reference ID ${clip.ref_id}` : "Copy reference ID");
  $("qa-clip-select").value = qaClipId || "";
  if (!clip) { renderEvidenceTimeline(); return; }
  $("qa-subtitles").value = clip.subtitle_status;
  renderQAEditor(); renderQAList();
}
/** Selecting a cue for an evidence line also selects it (and its modality) for the question. */
function ensureCue(q, cue) {
  const modality = cueModality(cue);
  if (!q.required_modalities.includes(modality)) q.required_modalities = [...q.required_modalities, modality];
  if (!q.evidence_cues.includes(cue)) q.evidence_cues = [...q.evidence_cues, cue];
}
const CUE_MODALITY = new Map(E.EVIDENCE_MODALITIES.map((item) => [item.cue, item]));
/** How a cue is drawn on the timeline and before its row: the code and group the Browse view uses for that modality. */
function cueKey(cue) {
  const item = CUE_MODALITY.get(cue);
  if (item) return { code: item.code, group: item.group, name: item.name, known: true };
  return { code: "", group: "other", name: MODALITIES[cueModality(cue)]?.cues[cue] ?? cue, known: false };
}

/** The current question's evidence rows over the clip, under the player. Shown with the Questions panel. */
function renderEvidenceTimeline() {
  const card = $("evidence-timeline");
  const clip = qaClip();
  const q = clip?.questions.find((item) => item.id === qaQuestionId);
  timelineUI = null;
  if (workspaceTab !== "questions" || !q?.annotations.length) { card.hidden = true; card.replaceChildren(); return; }
  const length = clip.end_seconds - clip.start_seconds;
  const clipTime = (seconds) => clock(Math.max(0, seconds - clip.start_seconds));
  const rows = q.annotations.map((evidence, index) => ({ number: index + 1, ...cueKey(evidence.cue), spans: evidence.spans }));
  const bars = [];
  const overview = T.timeTrack({
    className: "ev-overview", label: "The evidence rows of this question over the clip",
    onSeek: (fraction) => seek(clip.start_seconds + fraction * length),
  });
  const lanes = T.evidenceLanes({
    rows, overview,
    key: (row) => T.evidenceKey(row),
    bars: (row) => row.spans.map((span, index) => {
      const node = T.spanBar({
        group: row.group, place: { left: 0, width: 0 },
        label: `Play row ${row.number} span ${index + 1}, ${row.name}`,
        onClick: () => previewInterval(span.start_seconds, span.end_seconds), // reads the span as it is when clicked
      });
      for (const [type, on] of [["mouseenter", true], ["mouseleave", false], ["focus", true], ["blur", false]]) node.addEventListener(type, () => linkEvidence(row.number - 1, on));
      // The span object is the stored one, so the bar can be put in place again after an edit without a rebuild.
      const place = () => {
        const at = E.placeSpan({ startMs: (span.start_seconds - clip.start_seconds) * 1000, endMs: (span.end_seconds - clip.start_seconds) * 1000 }, length * 1000);
        node.style.left = `${at.left}%`;
        node.style.width = `${at.width}%`;
        node.title = `Row ${row.number} · ${row.name} · clip ${clipTime(span.start_seconds)}–${clipTime(span.end_seconds)}\nOriginal video ${clock(span.start_seconds)}–${clock(span.end_seconds)}\nClick to play this span`;
      };
      place();
      bars.push({ node, span, row: row.number - 1, place });
      return node;
    }),
  });
  const head = el("div", "evidence-strip-head");
  const number = clip.questions.indexOf(q) + 1;
  head.append(el("span", "form-label", "Evidence timeline"), el("span", "timeline-context", `Clip ${clipNumber(clip)} · Q${number} · ${rows.length} ${rows.length === 1 ? "row" : "rows"}`));
  const unknown = [...new Set(rows.filter((row) => !row.known).map((row) => row.name))].join(", ");
  const labels = el("div", "clip-track-labels mono");
  labels.append(el("span", "", clock(0)), el("span", "clip-track-caption", "Clip time · click a bar to play its span"), el("span", "", clock(length)));
  card.replaceChildren(head, T.evidenceLegend(rows, E.GROUP_LABELS, unknown), lanes, labels);
  card.hidden = false;
  overview.node.classList.toggle("is-static", !playerReady); // a click does nothing until the player is ready
  timelineUI = { head: overview.head, track: overview.node, bars, clip };
  updateEvidencePlayhead(playerTime());
}
/** After a span's times changed in place: its bar moves, nothing is rebuilt, so a click that is under way still lands. */
function placeEvidenceBars() {
  if (!timelineUI) return;
  for (const bar of timelineUI.bars) bar.place();
  updateEvidencePlayhead(playerTime());
}
const evidenceCards = () => [...$("qa-editor").querySelectorAll(".qa-evidence")];
/** Moves the timeline's playhead to the player position and marks the bars it is inside, and their rows in the editor. */
function updateEvidencePlayhead(current) {
  if (!timelineUI) return;
  const { head, bars, clip } = timelineUI;
  const inside = Number.isFinite(current) && current >= clip.start_seconds && current <= clip.end_seconds;
  head.hidden = !inside;
  if (inside) head.style.left = `${(current - clip.start_seconds) / (clip.end_seconds - clip.start_seconds) * 100}%`;
  const now = new Set();
  for (const { node, span, row } of bars) {
    const on = inside && current >= span.start_seconds && current < span.end_seconds;
    node.classList.toggle("is-now", on);
    if (on) now.add(row);
  }
  evidenceCards().forEach((card, index) => card.classList.toggle("is-now", now.has(index)));
}
/** Pointing at a bar marks its row in the editor, and pointing at a row marks its bars. */
function linkEvidence(row, on) {
  evidenceCards()[row]?.classList.toggle("is-linked", on);
  for (const bar of timelineUI?.bars ?? []) if (bar.row === row) bar.node.classList.toggle("is-linked", on);
}

/** A short span at the playhead when it is inside the clip; otherwise none. */
function playheadSpan(clip) {
  const now = playerTime();
  if (!Number.isFinite(now) || now < clip.start_seconds || now >= clip.end_seconds) return null;
  const start = Math.round(now * 1000) / 1000;
  if (start >= clip.end_seconds) return null; // rounding reached the clip end: a span here would be empty
  return { start_seconds: start, end_seconds: Math.min(clip.end_seconds, start + 2) };
}
function renderEvidenceEditor(q, clip) {
  const box = el("div", "qa-evidence-editor");
  const heading = el("div", "qa-section-heading");
  const add = qaButton("+ Add evidence", () => {
    const cue = q.evidence_cues[0] || "speech_content";
    ensureCue(q, cue);
    q.annotations.push(createEvidence(cue, playheadSpan(clip)));
    qaSave(q); renderQAEditor();
  }, "text-button");
  add.dataset.focusKey = "add-evidence";
  add.disabled = q.annotations.length >= LIMITS.evidencePerQuestion;
  heading.append(el("strong", "", "Annotation · evidence with time spans"), add);
  if (SHOW_FUNCTIONS) box.append(heading, el("p", "qa-help", "One line per piece of evidence needed for the answer: what is said or seen, when, and for non-speech evidence its function in the communication. Times are in the original video; spans may be non-contiguous."),
    el("p", "qa-help", "Write the function at a more abstract, generalizable level than the evidence description: what the signal does in the interaction (e.g. Indicates an object referent), not how it fits this dialogue."));
  else box.append(heading, el("p", "qa-help", "One line per piece of evidence needed for the answer: what is said or seen, and when. Times are in the original video; spans may be non-contiguous."));
  const cueOptions = Object.entries(MODALITIES).flatMap(([, group]) => Object.entries(group.cues).map(([cue, label]) => [cue, `${group.label} · ${label}`]));
  for (const [i, e] of q.annotations.entries()) {
    const card = el("div", "qa-evidence");
    card.addEventListener("mouseenter", () => linkEvidence(i, true));
    card.addEventListener("mouseleave", () => linkEvidence(i, false));
    const error = el("p", "field-error"); error.setAttribute("role", "alert"); error.hidden = true;
    const fail = (message) => { error.textContent = message; error.hidden = false; };
    const top = el("div", "qa-evidence-top");
    const select = el("select"); select.setAttribute("aria-label", `Evidence ${i + 1} cue`);
    for (const [cue, label] of cueOptions) { const o = el("option", "", label); o.value = cue; o.title = CUE_HELP[cue]; select.append(o); }
    select.value = e.cue; select.dataset.focusKey = `cue-${e.id}`;
    select.addEventListener("change", () => { e.cue = select.value; ensureCue(q, e.cue); qaSave(q); renderQAEditor(); });
    const remove = qaButton("×", () => { q.annotations = q.annotations.filter(item => item.id !== e.id); qaSave(q); renderQAEditor("add-evidence"); }, "qa-remove");
    remove.setAttribute("aria-label", `Remove evidence ${i + 1}`);
    top.append(T.evidenceKey({ number: i + 1, ...cueKey(e.cue) }), select, remove);
    const content = el("textarea"); content.rows = 1; content.maxLength = 5000; content.value = e.content;
    content.placeholder = e.cue === "speech_content" ? "Who says what, e.g. Woman in red: “Is that sugar?”" : "What is seen or heard";
    content.setAttribute("aria-label", `Evidence ${i + 1} content`);
    content.addEventListener("input", () => { resizeQATextarea(content); e.content = content.value; qaSave(q); });
    card.append(top, content);
    for (const [j, span] of e.spans.entries()) {
      const row = el("div", "qa-span");
      // A refused edit puts the stored times back, so the fields never show a value that was not saved.
      const showSpan = () => {
        inputs[0].value = clock(span.start_seconds); inputs[1].value = clock(span.end_seconds);
        rel.textContent = `clip ${formatTime(span.start_seconds - clip.start_seconds)}–${formatTime(span.end_seconds - clip.start_seconds)}`;
      };
      const reject = (message) => { showSpan(); fail(message); };
      const setSpan = (key, value) => {
        const next = { ...span, [key]: value };
        // Moving the start past the end carries the end along, keeping the span's length as far as the clip allows.
        if (key === "start_seconds" && value >= span.end_seconds) next.end_seconds = parseTime(Math.min(clip.end_seconds, value + span.end_seconds - span.start_seconds));
        if (next.start_seconds >= clip.end_seconds || next.start_seconds < clip.start_seconds || next.end_seconds > clip.end_seconds) return reject(`Spans must lie within the clip (${clock(clip.start_seconds)} – ${clock(clip.end_seconds)}).`);
        if (next.end_seconds <= next.start_seconds) return reject("A span must end after it starts.");
        // Updated in place: a rebuild here would detach the field or button that a Tab or click is moving to.
        Object.assign(span, next); error.hidden = true; showSpan();
        placeEvidenceBars(); // the bar under the player moves; nothing is rebuilt there or here
        qaSave(q, { listChanged: q.status === "ready" });
      };
      const inputs = ["start_seconds", "end_seconds"].map((key) => {
        const input = el("input", "time-input qa-span-time");
        input.setAttribute("aria-label", `Evidence ${i + 1} span ${j + 1} ${key === "start_seconds" ? "start" : "end"}`);
        input.addEventListener("change", () => {
          let value;
          try { value = parseTime(input.value); } catch (err) { return reject(err.message); }
          setSpan(key, value);
        });
        return input;
      });
      const capture = (key) => {
        const edge = key === "start_seconds" ? "start" : "end";
        const button = qaButton("Use player time", () => {
          const now = playerTime();
          if (!Number.isFinite(now)) return fail("The player is not ready. Type the time instead.");
          setSpan(key, Math.round(now * 1000) / 1000);
        }, "capture-button");
        button.setAttribute("aria-label", `Use player time for evidence ${i + 1} span ${j + 1} ${edge}`);
        return showsCaptureHint(button, edge);
      };
      const play = actionButton(`Play evidence ${i + 1} span ${j + 1}`, "play", () => previewInterval(span.start_seconds, span.end_seconds));
      play.dataset.action = "play-evidence";
      play.disabled = !playerReady;
      const drop = qaButton("×", () => { e.spans.splice(j, 1); qaSave(q); renderQAEditor(`add-span-${e.id}`); }, "qa-remove");
      drop.setAttribute("aria-label", `Remove evidence ${i + 1} span ${j + 1}`);
      const rel = el("span", "qa-span-relative");
      showSpan();
      row.append(play, inputs[0], capture("start_seconds"), el("span", "qa-span-dash", "→"), inputs[1], capture("end_seconds"), rel, drop);
      card.append(row);
    }
    const addSpan = qaButton("+ Add time span", () => {
      e.spans.push(playheadSpan(clip) ?? { start_seconds: clip.start_seconds, end_seconds: clip.end_seconds });
      qaSave(q); renderQAEditor();
    }, "text-button");
    addSpan.dataset.focusKey = `add-span-${e.id}`;
    addSpan.disabled = e.spans.length >= LIMITS.spansPerEvidence;
    card.append(addSpan);
    if (SHOW_FUNCTIONS && (e.cue !== "speech_content" || e.function)) {
      const fn = el("textarea"); fn.rows = 1; fn.maxLength = 2000; fn.value = e.function;
      fn.placeholder = "Function in the communication, e.g. Indicates an object referent";
      fn.setAttribute("aria-label", `Evidence ${i + 1} function`);
      fn.addEventListener("input", () => { resizeQATextarea(fn); e.function = fn.value; qaSave(q); });
      // The Doc's abstract categories; picking one inserts its text, which stays free to edit.
      const pick = el("select", "qa-function-pick"); pick.setAttribute("aria-label", `Evidence ${i + 1} function category`);
      pick.append(el("option", "", "Insert a function category…"));
      pick.children[0].value = "";
      for (const [label, help] of FUNCTION_SUGGESTIONS) { const o = el("option", "", label); o.value = label; o.title = help; pick.append(o); }
      pick.addEventListener("change", () => {
        if (!pick.value) return;
        const insert = pick.value.replace(/ …$/, " ");
        fn.value = fn.value.trim() ? `${fn.value.trimEnd()}; ${insert}` : insert;
        pick.value = "";
        resizeQATextarea(fn); e.function = fn.value; qaSave(q); fn.focus();
      });
      card.append(fn, pick);
    }
    card.append(error);
    box.append(card);
  }
  if (q.annotations.length) {
    const tools = el("div", "qa-evidence-tools");
    const base = el("select"); base.setAttribute("aria-label", "Time base for copied annotation");
    for (const [value, label] of [["source", "Original video time"], ["clip", "Clip time (00:00 = clip start)"]]) { const o = el("option", "", label); o.value = value; base.append(o); }
    base.value = annotationClipTime ? "clip" : "source";
    base.addEventListener("change", () => { annotationClipTime = base.value === "clip"; });
    const rowsCopy = qaButton("Copy as team text", () => copyText(formatAnnotationRows(q, clip, { clipTime: annotationClipTime, functions: SHOW_FUNCTIONS })));
    rowsCopy.title = `Annotation rows as in the team Doc: [MM:SS.mmm–MM:SS.mmm] (label): description, then the ${SHOW_FUNCTIONS ? "Function and Scenario Category lines" : "Scenario Category line"}`;
    const spanCopy = qaButton("Copy in time_span format", () => copyText(formatAnnotation(q, clip, { clipTime: annotationClipTime, functions: SHOW_FUNCTIONS })), "text-button");
    spanCopy.title = "Older format: (label): description [time_span: MM:SS ~ MM:SS], in whole seconds";
    tools.append(rowsCopy, base, spanCopy);
    box.append(tools);
  }
  return box;
}
/** Rebuilds the editor, then returns focus to the control carrying focusKey (by default, the one that had it). */
function renderQAEditor(focusKey = document.activeElement?.dataset?.focusKey) {
  const clip = qaClip();
  const host = $("qa-editor"); host.replaceChildren();
  if (clip && !clip.questions.some(q => q.id === qaQuestionId)) qaQuestionId = clip.questions[0]?.id ?? null;
  renderEvidenceTimeline();
  if (!clip) return;
  const q = clip.questions.find(q => q.id === qaQuestionId);
  if (!q) { host.append(el("div", "qa-empty", "No questions for this clip yet. Add the first one.")); return; }
  function field(label, key, max, rows) {
    const wrapper = el("label", "qa-field", label);
    const input = el("textarea"); input.value = q[key]; input.maxLength = max; input.rows = rows;
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => { resizeQATextarea(input); q[key] = input.value; qaSave(q); }); wrapper.append(input); return wrapper;
  }
  // One column, in the order a question is written: the question, its options, the evidence rows, then the
  // modality labels, which the rows fill in and which stay open to changes by hand.
  const answers = el("div", "qa-answer-panel");
  const evidence = el("details", "qa-modalities");
  evidence.open = modalitiesOpen || !q.annotations.length;
  const summary = el("summary");
  const chosen = q.required_modalities.map((key) => {
    const cues = Object.entries(MODALITIES[key].cues).filter(([cue]) => q.evidence_cues.includes(cue)).map(([, label]) => label);
    return `${MODALITIES[key].label}${cues.length ? `: ${cues.join(", ")}` : ""}`;
  });
  summary.append(el("strong", "qa-label", "Required modalities"), el("span", "qa-modalities-summary", chosen.length ? chosen.join(" · ") : "None selected"));
  summary.addEventListener("click", () => { modalitiesOpen = !evidence.open; }); // runs before the fold changes
  evidence.append(summary);
  host.append(answers, renderEvidenceEditor(q, clip), evidence);
  answers.append(field("Question", "prompt", 10000, 2));
  const optionHeading = el("div", "qa-section-heading");
  const addOption = qaButton("+ Add option", () => { q.options.push({ id: crypto.randomUUID(), text: "" }); qaSave(q); renderQAEditor(); }, "text-button");
  addOption.disabled = q.options.length >= 26;
  optionHeading.append(el("strong", "", "Answer options"), addOption); answers.append(optionHeading);
  answers.append(el("p", "qa-help", "Select the circle beside the correct answer. Options can be left unfinished in a draft."));
  for (const [i, option] of q.options.entries()) {
    const row = el("div", "qa-option");
    const radio = el("input"); radio.type = "radio"; radio.name = "qa-correct"; radio.checked = option.id === q.correct_option_id;
    radio.setAttribute("aria-label", `Option ${String.fromCharCode(65 + i)} is correct`);
    radio.addEventListener("change", () => { q.correct_option_id = option.id; qaSave(q); });
    const input = el("textarea"); input.rows = 1; input.maxLength = 5000; input.value = option.text; input.setAttribute("aria-label", `Option ${String.fromCharCode(65 + i)}`);
    input.addEventListener("input", () => { resizeQATextarea(input); option.text = input.value; qaSave(q); });
    const remove = qaButton("×", () => { q.options = q.options.filter(o => o.id !== option.id); if (q.correct_option_id === option.id) q.correct_option_id = null; qaSave(q); renderQAEditor(); }, "qa-remove");
    remove.setAttribute("aria-label", `Remove option ${String.fromCharCode(65 + i)}`);
    row.append(radio, el("span", "", String.fromCharCode(65 + i)), input, remove); answers.append(row);
  }
  evidence.append(el("p", "qa-help", "Filled in from the evidence rows; change them here when a question needs a label without a row. Select evidence needed to answer this question, not everything present in the clip. Question text itself does not count as Text."));
  const broad = el("div", "qa-chips");
  for (const [key, group] of Object.entries(MODALITIES)) {
    const selected = q.required_modalities.includes(key);
    const button = qaButton(group.label, () => {
      const used = q.annotations.findIndex(e => cueModality(e.cue) === key);
      if (selected && used >= 0) return showToast(`${group.label} is used by evidence row ${used + 1}. Change or remove that row first.`, true);
      q.required_modalities = selected ? q.required_modalities.filter(m => m !== key) : [...q.required_modalities, key];
      if (selected) q.evidence_cues = q.evidence_cues.filter(c => !Object.hasOwn(group.cues, c));
      qaSave(q); renderQAEditor();
    }, "qa-chip"); button.setAttribute("aria-pressed", String(selected)); button.dataset.focusKey = `modality-${key}`; broad.append(button);
  }
  evidence.append(broad);
  for (const key of q.required_modalities) {
    const group = MODALITIES[key]; evidence.append(el("span", "qa-label", `${group.label} cues · optional`));
    const cues = el("div", "qa-chips");
    for (const [cue, label] of Object.entries(group.cues)) {
      const selected = q.evidence_cues.includes(cue);
      const button = qaButton(label, () => {
        const used = q.annotations.findIndex(e => e.cue === cue);
        if (selected && used >= 0) return showToast(`${label} is used by evidence row ${used + 1}. Change or remove that row first.`, true);
        q.evidence_cues = selected ? q.evidence_cues.filter(c => c !== cue) : [...q.evidence_cues, cue]; qaSave(q); renderQAEditor();
      }, "qa-chip small");
      button.dataset.focusKey = `cue-chip-${cue}`;
      button.title = CUE_HELP[cue];
      button.setAttribute("aria-pressed", String(selected)); cues.append(button);
    }
    evidence.append(cues);
    if (key === "visual") evidence.append(el("p", "qa-help", "Action: intentional, goal-directed behavior. Event: a change that need not be intentional. Body Gesture: communicative, does not change the physical world. Scene: the whole setting; Object: one thing in it. Gaze includes closely related head movement."));
  }
  if (q.required_modalities.includes("text")) evidence.append(el("p", "qa-help", "Written language covers phone messages, notes and signs, not transcription; the Doc lists it with the Visual signals. Subtitles are a requirement only if the answer needs them."));
  host.append(field("Why are these needed? · Optional", "rationale", 20000, 2));
  const error = el("p", "field-error"); error.setAttribute("role", "alert");
  const footer = el("div", "qa-editor-footer");
  const state = el("span", "qa-state", q.status === "ready" ? "Ready · author-complete" : (storageBlocked ? "Draft · export a backup" : "Draft · edits saved locally")); state.id = "qa-state";
  footer.append(state, qaButton("Mark Ready", () => {
    const message = questionReadyError(q); if (message) { error.textContent = message; return; }
    qaSave(q); q.status = "ready"; persistProject(); renderQAList(); renderQAEditor();
    if (libraryFilter.status) renderVideos();
  }), qaButton("Delete question", async () => {
    if (!await confirmAction("Delete this question?", "The question, its options and evidence labels will be removed from this clip.", "Delete question")) return;
    clip.questions = clip.questions.filter(item => item.id !== q.id); qaQuestionId = null; qaSave(); renderQA(); renderClips();
  }, "text-button"));
  host.append(error, footer);
  resizeQAFields();
  updateEvidencePlayhead(playerTime()); // the rows are new: mark again the ones the player is inside
  if (focusKey) host.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();
}
$("qa-add").addEventListener("click", () => {
  const clip = qaClip(); if (!clip || clip.questions.length >= 100) return;
  setWorkspaceTab("questions");
  const q = createQuestion(); clip.questions.push(q); qaQuestionId = q.id; qaSave(q); renderClips();
});
$("qa-clip-select").addEventListener("change", () => selectClip($("qa-clip-select").value));
for (const [id, step] of [["clip-previous", -1], ["clip-next", 1]]) {
  $(id).addEventListener("click", () => {
    const clips = sortedClips();
    const next = clips[clips.findIndex((clip) => clip.id === qaClipId) + step];
    if (next) selectClip(next.id);
  });
}
$("current-clip-edit").addEventListener("click", () => { const clip = qaClip(); if (clip) editClip(clip); });
for (const name of WORKSPACE_TABS) {
  $(`tab-${name}`).addEventListener("click", () => setWorkspaceTab(name));
  $(`tab-${name}`).addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    setWorkspaceTab(WORKSPACE_TABS[(WORKSPACE_TABS.indexOf(name) + step + WORKSPACE_TABS.length) % WORKSPACE_TABS.length], { focus: true });
  });
}
$("qa-subtitles").addEventListener("change", () => { const clip = qaClip(); if (clip) { clip.subtitle_status = $("qa-subtitles").value; qaSave(); } });
$("qa-preview").addEventListener("click", () => { const clip = qaClip(); if (clip) previewInterval(clip.start_seconds, clip.end_seconds); });

$("sidebar-toggle").addEventListener("click", () => setSidebarCollapsed(!sidebarCollapsed));
$("source-form").addEventListener("submit", (event) => { event.preventDefault(); addVideo($("source-url").value); });
$("load-example").addEventListener("click", () => addVideo("https://www.youtube.com/watch?v=M7lc1UVf-VE"));
$("add-video-focus").addEventListener("click", () => $("source-url").focus());
$("retry-player").addEventListener("click", () => { if (currentVideo()) loadPlayer(currentVideo()); });
$("play-toggle").addEventListener("click", togglePlay);
for (const [id, step] of Object.entries(STEP_BUTTONS)) $(id).addEventListener("click", () => stepPlayer(step));
$("seek-range").addEventListener("input", () => seek(Number($("seek-range").value)));
$("playback-rate").addEventListener("change", () => { if (playerReady) player.setPlaybackRate(Number($("playback-rate").value)); });
$("capture-start").addEventListener("click", () => captureTime("clip-start"));
$("capture-end").addEventListener("click", () => captureTime("clip-end"));
showsCaptureHint($("capture-start"), "start"); showsCaptureHint($("capture-end"), "end");
$("preview-draft").addEventListener("click", () => {
  try { const clip = draftClip(); previewInterval(clip.start_seconds, clip.end_seconds); }
  catch (error) { fieldError("clip-error", error.message); }
});
$("clip-form").addEventListener("submit", saveClip);
for (const id of draftFields) $(id).addEventListener("input", () => { rememberDraft(); updateSelectionDuration(); fieldError("clip-error"); });
$("cancel-edit").addEventListener("click", async () => {
  if (isDirtyDraft(currentDraft(), currentVideo()) && !await confirmAction("Discard these changes?", "Your saved clip will be kept. Only the unfinished edits will be discarded.", "Discard changes")) return;
  resetDraft(); renderClips();
});
$("clips-search").addEventListener("input", renderClips);
$("clips-empty-open").addEventListener("click", () => { setWorkspaceTab("clip", { focus: true }); });
function clearLibraryFilters(render = true) {
  Object.assign(libraryFilter, { query: "", annotator: "", status: "", scenario: "" });
  $("library-search").value = "";
  if (render) renderVideos();
}
$("library-search").addEventListener("input", () => { libraryFilter.query = $("library-search").value; renderVideos(); });
for (const key of ["annotator", "status", "scenario"]) $(`library-${key}`).addEventListener("change", () => { libraryFilter[key] = $(`library-${key}`).value; renderVideos(); });
$("clear-library-filters").addEventListener("click", () => clearLibraryFilters());
$("download-all-clips").addEventListener("click", () => downloadUI?.openAll());
$("project-name").addEventListener("input", () => { project.project_name = $("project-name").value; persistProject(); renderProjectPicker(); });
$("project-select").addEventListener("change", () => switchProject($("project-select").value));
$("delete-project").addEventListener("click", deleteProject);
for (const field of ["id", "name"]) $("annotator-" + field).addEventListener("input", () => {
  project.annotator[field] = $("annotator-" + field).value;
  $("participant-avatar").textContent = [...(project.annotator.name || project.annotator.id || "A")][0].toLocaleUpperCase();
  persistProject();
});
$("video-title").addEventListener("input", () => {
  if (!currentVideo()) return;
  currentVideo().title = $("video-title").value;
  persistProject(); renderVideos();
});
$("export-button").addEventListener("click", exportProject);
$("import-button").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", () => importProjects($("import-file").files));
$("recover-storage").addEventListener("click", () => downloadJson(recoveryText, "omnitalk-recovered-draft.json"));
for (const id of ["close-export", "done-export"]) $(id).addEventListener("click", () => $("export-dialog").close());
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); showToast("Copied to clipboard"); }
  catch { showToast("Clipboard access is unavailable. Select and copy the text manually.", true); }
}
for (const field of ["title", "url", "id"]) {
  $(`copy-video-${field}`).addEventListener("click", () => {
    const video = currentVideo();
    if (video) return copyText(video[field === "id" ? "video_id" : field]);
  });
}
$("qa-copy-ref").addEventListener("click", () => { const ref = qaClip()?.ref_id; if (ref) copyText(ref); });
$("copy-export-path").addEventListener("click", () => { if (latestExport?.path) copyText(latestExport.path); });
$("copy-export-json").addEventListener("click", () => { if (latestExport) copyText(latestExport.content); });
$("download-export-copy").addEventListener("click", () => { if (latestExport) downloadJson(latestExport.content, latestExport.filename); });
for (const id of ["help-button", "keyboard-help"]) $(id).addEventListener("click", () => $("help-dialog").showModal());
$("close-help").addEventListener("click", () => $("help-dialog").close());

document.addEventListener("keydown", (event) => {
  if (event.isComposing || event.repeat || document.querySelector("dialog[open]")) return;
  if (document.body.dataset.view === "browse") return; // annotation shortcuts only act on the visible Annotate view
  const typing = event.target.matches("input, textarea, select, [contenteditable=true]");
  // I, O and the save shortcut change the clip form, so they act only while that form is the panel shown.
  const clipForm = workspaceTab === "clip";
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    if (clipForm && (!typing || $("clip-form").contains(event.target))) { event.preventDefault(); saveClip(); }
    return;
  }
  if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
  if (clipForm && event.key.toLowerCase() === "i") { event.preventDefault(); captureTime("clip-start"); }
  if (clipForm && event.key.toLowerCase() === "o") { event.preventDefault(); captureTime("clip-end"); }
  if (event.code === "Space" && !event.target.closest("button,a,summary")) { event.preventDefault(); togglePlay(); }
  if (event.key === "?") $("help-dialog").showModal();
});

window.addEventListener("storage", (event) => {
  if ((event.key === PROJECTS_KEY || event.key === STORAGE_KEY || event.key === WORKSPACE_KEY || event.key === null) && !storageBlocked) {
    storageBlocked = true;
    memoryNeedsBackup = true;
    storageWarning("Another tab changed the local data. Autosave is paused. Export your annotations, then reload to avoid overwriting each other.");
  }
});
// The Browse view (browse.js) announces view switches; leaving Annotate pauses its player and changes nothing else.
window.addEventListener("omnitalk-view", (event) => {
  if (event.detail === "browse" && playerReady) { try { player.pauseVideo(); } catch { /* The player may be gone. */ } }
});
window.addEventListener("beforeunload", (event) => {
  if (memoryNeedsBackup) { event.preventDefault(); event.returnValue = ""; }
});

restoreSidebarPreference();
renderScenarioChips();
restoreStorage();
if (isStaticMode) {
  $("browser-demo-notice").hidden = false;
  const modeLabel = document.querySelector(".local-pill");
  if (modeLabel) modeLabel.textContent = "BROWSER";
  const exportHelp = document.querySelector(".help-steps li:last-child p");
  if (exportHelp) exportHelp.textContent = "Export JSON downloads your saved annotations through the browser. Import the file to continue here or in the local app. Browser and local workspaces have separate storage.";
}
renderProfile();
downloadUI = initDownloads({
  getVideo: currentVideo,
  getClips: sortedClips,
  getRange: () => {
    try { const clip = draftClip(); return { start_seconds: clip.start_seconds, end_seconds: clip.end_seconds }; }
    catch { return null; }
  },
});
setWorkspaceTab(workspaceTab);
renderCurrentVideo();
if (currentVideo()) loadPlayer(currentVideo());
setInterval(updatePlayer, 100);
