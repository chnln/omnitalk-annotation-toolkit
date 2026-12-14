import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as core from "../src/annotation_toolkit/static/core.js";
import * as jsonl from "../src/annotation_toolkit/static/jsonl.js";
import * as evidence from "../src/annotation_toolkit/static/evidence.js";

const appSource = readFileSync(new URL("../src/annotation_toolkit/static/app.js", import.meta.url), "utf8")
  .replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];\s*/gm, "");
// The Browse view's module, run in the same page as app.js when a test asks for it.
const browseSource = readFileSync(new URL("../src/annotation_toolkit/static/browse.js", import.meta.url), "utf8")
  .replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];\s*/gm, "").replace(/^export /gm, "");
// The timeline module builds page elements, so it runs in the page as well; its exports become the object T.
const timelineSource = readFileSync(new URL("../src/annotation_toolkit/static/timeline.js", import.meta.url), "utf8");
const timelineModule = `globalThis.T = (() => {\n${timelineSource.replace(/^export /gm, "")}\nreturn { ${[...timelineSource.matchAll(/^export function (\w+)/gm)].map((match) => match[1]).join(", ")} };\n})();`;
const html = readFileSync(new URL("../src/annotation_toolkit/static/index.html", import.meta.url), "utf8");
const PROJECTS = "omnitalk.annotation.projects.v2";
const storedProject = (h, index = 0) => JSON.parse(h.storage.get(PROJECTS)).projects[index];
const sidebarStorageKey = "omnitalk.annotation.sidebar.collapsed.v1";

/** Small DOM doubles: exercise the production app, not copies of its handlers. */
class Node {
  constructor(tag, document) {
    Object.assign(this, { tagName: tag.toUpperCase(), document, children: [], attributes: {}, dataset: {}, listeners: {}, value: "", style: {}, hidden: false, disabled: false, className: "" });
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.className.split(" "), ...names])].join(" "); },
      remove: (...names) => { this.className = this.className.split(" ").filter((name) => !names.includes(name)).join(" "); },
      toggle: (name, force) => {
        const present = this.className.split(" ").includes(name);
        if (force ?? !present) this.classList.add(name); else this.classList.remove(name);
      },
    };
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  append(...nodes) {
    for (const node of nodes) { node.remove?.(); node.parent = this; this.children.push(node); }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this);
    this.parent = null;
  }
  addEventListener(name, handler) { (this.listeners[name] ||= []).push(handler); }
  fire(name, extra = {}) {
    const event = { target: this, preventDefault() {}, ...extra };
    return Promise.all([...(this.listeners[name] || []), ...(typeof this[`on${name}`] === "function" ? [this[`on${name}`]] : [])].map((handler) => handler(event)));
  }
  focus() { this.document.activeElement = this; }
  click() {
    if (this.tagName === "A" && this.download) this.document.downloads.push({ url: this.href, filename: this.download });
    return this.fire("click");
  }
  scrollIntoView() { this.scrolledIntoView = true; }
  querySelectorAll(selector) {
    const attribute = /^\[data-([\w-]+)="([^"]+)"\]$/.exec(selector);
    const matches = (node) => selector.startsWith(".")
      ? node.className.split(" ").includes(selector.slice(1))
      : attribute && node.dataset[attribute[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] === attribute[2];
    return this.children.flatMap((node) => [...(matches(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  contains(node) { return node === this || this.children.some((child) => child.contains?.(node)); }
  showModal() { this.open = true; }
  close() { this.open = false; this.fire("close"); }
  get textContent() { return this._text ?? this.children.map((child) => child.textContent || "").join(""); }
  set textContent(text) { this._text = String(text); this.replaceChildren(); }
}

function workspace(savedStorage = [], { mode = "local", failSidebarStorage = false, beforeSetItem = null, browse = false, search = "" } = {}) {
  const document = {
    activeElement: null,
    downloads: [],
    createElement: (tag) => new Node(tag, document),
    createElementNS: (_, tag) => new Node(tag, document),
    createTextNode: (text) => { const node = new Node("text", document); node.textContent = text; return node; },
    listeners: {},
    addEventListener(name, handler) { (this.listeners[name] ||= []).push(handler); },
    querySelector: () => null,
  };
  document.head = document.createElement("head");
  document.body = document.createElement("body");
  document.body.dataset.mode = mode;
  for (const match of html.matchAll(/<([\w-]+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const node = document.createElement(match[1]);
    node.id = match[2];
    for (const [, name, value] of match[0].matchAll(/([\w:-]+)="([^"]*)"/g)) node.setAttribute(name, value);
    document.body.append(node);
  }
  const find = (node, id) => node.id === id ? node : node.children.map((child) => find(child, id)).find(Boolean);
  document.getElementById = (id) => find(document.head, id) || find(document.body, id) || null;
  document.getElementById("youtube-mount").append(document.getElementById("youtube-player"));
  const storage = new Map(savedStorage);
  const timers = new Map();
  const instances = [];
  const refreshes = [];
  const downloadOpens = [];
  const exports = [];
  const clipboard = [];
  const blobs = new Map();
  let now = Date.now();
  let timerId = 0;
  const window = {
    listeners: {},
    addEventListener(name, handler) { (this.listeners[name] ||= []).push(handler); },
    fire(name, event) { for (const handler of this.listeners[name] || []) handler(event); },
    dispatchEvent(event) { this.fire(event.type, event); return true; },
  };
  class BrowserURL extends URL {
    static createObjectURL(blob) {
      const url = `blob:workspace-test-${blobs.size}`;
      blobs.set(url, blob);
      return url;
    }
    static revokeObjectURL() {}
  }
  const context = vm.createContext({
    ...core, document, window, URL: BrowserURL, URLSearchParams, Blob, console, AbortSignal, J: jsonl, E: evidence, crypto: globalThis.crypto,
    CustomEvent: class { constructor(type, { detail } = {}) { this.type = type; this.detail = detail; } },
    Date: class extends Date { static now() { return now; } },
    location: { origin: "http://127.0.0.1:8765", search },
    navigator: { clipboard: { writeText: async (text) => { clipboard.push(text); } } },
    localStorage: {
      getItem: (key) => { if (failSidebarStorage && key === sidebarStorageKey) throw new Error("Preference storage unavailable"); return storage.get(key) ?? null; },
      setItem: (key, value) => { if (failSidebarStorage && key === sidebarStorageKey) throw new Error("Preference storage unavailable"); beforeSetItem?.(key, value, storage); storage.set(key, value); },
      removeItem: (key) => { storage.delete(key); },
    },
    setTimeout: (handler) => { timers.set(++timerId, handler); return timerId; },
    clearTimeout: (id) => timers.delete(id),
    setInterval() {},
    clearInterval() {},
    fetch: async (url, options) => {
      assert.equal(url, "/api/exports");
      exports.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ path: "/tmp/annotation-test-export.json" }) };
    },
    initDownloads: ({ getVideo, getClips }) => ({
      refresh: () => refreshes.push(getVideo()?.video_id ?? null),
      open: (clip) => downloadOpens.push({ video_id: getVideo()?.video_id, clip }),
      openAll: () => downloadOpens.push({ video_id: getVideo()?.video_id, clips: getClips() }),
    }),
  });
  vm.runInContext(timelineModule, context, { filename: "timeline.js" });
  vm.runInContext(`${appSource}\nglobalThis.workspaceAPI = {
    addVideo, selectVideo, editClip, saveClip, exportProject, updatePlayer, seek,
    state: () => ({ project, activeId, editingId, drafts, player, playerReady, mediaDuration, playerGeneration, storageBlocked, memoryNeedsBackup }),
  };`, context, { filename: "app.js" });
  const api = context.workspaceAPI;
  // Its own function scope stands in for the separate module scope it has in the page.
  if (browse) vm.runInContext(`(() => {\n${browseSource}\nglobalThis.browseAPI = { state: () => ({ datasets, activeId, prefs, drive, storageBlocked, datasetsUnsaved }) };\n})();`, context, { filename: "browse.js" });
  const node = document.getElementById;
  const libraryRow = (id) => node("video-list").children.find((row) => row.dataset.videoId === api.state().project.videos.find((video) => video.video_id === id)?.id);
  const libraryItem = (id) => libraryRow(id)?.querySelector(".video-item");
  const deleteButton = (id) => libraryRow(id)?.querySelector(".delete-video-button");
  const confirm = (accept) => node(accept ? "confirm-accept" : "confirm-cancel").fire("click");
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  function resolveAPI() {
    window.YT = {
      PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 },
      Player: class {
        constructor(iframe, options) {
          this.iframe = iframe;
          this.events = options.events;
          this.videoId = new URL(iframe.src).pathname.split("/").at(-1);
          this.time = 0;
          this.duration = this.videoId === "M7lc1UVf-VE" ? 120 : 300;
          instances.push(this);
        }
        getCurrentTime() { return this.time; }
        getDuration() { return this.duration; }
        getVideoData() { return this.title ? { title: this.title } : {}; }
        destroy() { this.destroyed = true; this.iframe.remove(); }
        ready() { this.events.onReady({ target: this }); }
        fail(code = 150) { this.events.onError({ target: this, data: code }); }
        seekTo(time) { this.time = time; }
        pauseVideo() { this.paused = true; }
        playVideo() { this.paused = false; this.played = (this.played ?? 0) + 1; }
      },
    };
    window.onYouTubeIframeAPIReady?.();
  }
  function fill(start, end, note, tags = "", ref = "") {
    for (const [id, value] of Object.entries({ "clip-ref": ref, "clip-start": start, "clip-end": end, "clip-note": note, "clip-tags": tags })) node(id).value = value;
  }
  return { api, browseAPI: context.browseAPI, node, storage, instances, refreshes, downloadOpens, exports, clipboard, blobs, libraryItem, deleteButton, confirm, flush, resolveAPI, fill, window, document, advanceTime: (milliseconds) => { now += milliseconds; } };
}

test("library clicks preserve distinct saved clips and unfinished per-video drafts before YouTube loads", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "Video A saved", "A");
  h.api.saveClip();
  h.fill("6", "7", "Video A draft");
  h.api.addVideo("dQw4w9WgXcQ");
  assert.equal(h.node("clip-note").value, "");
  h.fill("20", "25", "Video B saved", "B");
  h.api.saveClip();
  h.fill("30", "35", "Video B draft");
  await h.libraryItem("M7lc1UVf-VE").fire("click");
  assert.equal(h.node("clip-note").value, "Video A draft");
  assert.match(h.node("clips-body").textContent, /Video A saved/);
  assert.doesNotMatch(h.node("clips-body").textContent, /Video B saved/);
  await h.libraryItem("dQw4w9WgXcQ").fire("click");
  assert.equal(h.node("clip-note").value, "Video B draft");
  assert.match(h.node("clips-body").textContent, /Video B saved/);
  assert.equal(h.refreshes.at(-1), "dQw4w9WgXcQ");
  assert.equal(h.api.state().playerReady, false);
  core.validateProject(h.api.state().project);
});

test("a slow shared API load constructs only the latest selected player", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.api.addVideo("dQw4w9WgXcQ");
  await h.libraryItem("M7lc1UVf-VE").fire("click");
  h.resolveAPI();
  await h.flush();
  assert.equal(h.instances.length, 1);
  assert.equal(h.instances[0].videoId, "M7lc1UVf-VE");
  h.instances[0].ready();
  assert.equal(h.api.state().mediaDuration, 120);
  assert.equal(h.api.state().playerReady, true);
});

test("late callbacks from a destroyed player cannot change the selected video or controls", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.resolveAPI();
  await h.flush();
  const previous = h.instances[0];
  previous.ready();
  h.api.addVideo("dQw4w9WgXcQ");
  await h.flush();
  const current = h.instances[1];
  current.ready();
  previous.ready();
  previous.fail();
  assert.equal(previous.destroyed, true);
  assert.equal(h.api.state().player, current);
  assert.equal(h.api.state().mediaDuration, 300);
  assert.equal(h.api.state().playerReady, true);
  assert.equal(h.node("player-notice").hidden, true);
  assert.match(h.node("youtube-mount").children[0].src, /dQw4w9WgXcQ/);
});

test("failed embedding does not prevent switching, manual saves, or clip download actions", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.resolveAPI();
  await h.flush();
  h.instances[0].fail();
  assert.equal(h.api.state().playerReady, false);
  h.api.addVideo("dQw4w9WgXcQ");
  h.fill("10", "15", "Saved while player unavailable");
  h.api.saveClip();
  assert.equal(h.api.state().project.videos[1].clips[0].note, "Saved while player unavailable");
  const actions = h.node("clips-body").children[0].children.at(-1).children[0].children;
  const download = actions.find((button) => /download/i.test(button.attributes["aria-label"]));
  assert.ok(download, "Saved clip has a download action independently of player readiness");
  assert.equal(download.disabled, false);
  await download.fire("click");
  assert.equal(h.downloadOpens.at(-1).video_id, "dQw4w9WgXcQ");
  assert.equal(h.downloadOpens.at(-1).clip.start_seconds, 10);
  await h.libraryItem("M7lc1UVf-VE").fire("click");
  assert.equal(h.refreshes.at(-1), "M7lc1UVf-VE");
  assert.equal(h.node("clip-note").value, "");
});

test("an edited clip draft survives switching without modifying another video's clip", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "Original A");
  h.api.saveClip();
  h.api.addVideo("dQw4w9WgXcQ");
  h.fill("10", "20", "Original B");
  h.api.saveClip();
  const [a, b] = h.api.state().project.videos;
  await h.libraryItem("M7lc1UVf-VE").fire("click");
  await h.api.editClip(a.clips[0]);
  h.fill("2", "6", "Edited A");
  await h.libraryItem("dQw4w9WgXcQ").fire("click");
  h.fill("30", "35", "Unfinished B");
  await h.libraryItem("M7lc1UVf-VE").fire("click");
  assert.equal(h.api.state().editingId, a.clips[0].id);
  assert.equal(h.node("clip-note").value, "Edited A");
  h.api.saveClip();
  assert.equal(a.clips.length, 1);
  assert.equal(a.clips[0].note, "Edited A");
  assert.equal(b.clips[0].note, "Original B");
  await h.libraryItem("dQw4w9WgXcQ").fire("click");
  assert.equal(h.node("clip-note").value, "Unfinished B");
  const restored = workspace(h.storage);
  assert.equal(restored.api.state().activeId, b.id);
  assert.equal(restored.node("clip-note").value, "Unfinished B");
  assert.match(restored.node("clips-body").textContent, /Original B/);
});

test("clicking the selected failed video retries playback without erasing its draft", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.resolveAPI();
  await h.flush();
  h.instances[0].fail();
  h.fill("3", "8", "Keep this draft");
  await h.libraryItem("M7lc1UVf-VE").fire("click");
  await h.flush();
  assert.equal(h.instances.length, 2);
  assert.equal(h.instances[0].destroyed, true);
  assert.equal(h.node("clip-note").value, "Keep this draft");
  assert.equal(h.instances[1].videoId, "M7lc1UVf-VE");
  h.instances[1].ready();
  assert.equal(h.api.state().playerReady, true);
});

test("adding a clip clears the search filter and reveals the new saved row", () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.node("clips-search").value = "does-not-match";
  h.fill("12", "18", "New visible clip");
  h.api.saveClip();
  assert.equal(h.node("clips-search").value, "");
  assert.equal(h.node("clips-table-container").hidden, false);
  assert.equal(h.node("clips-body").children.length, 1);
  assert.match(h.node("clips-body").textContent, /New visible clip/);
  assert.equal(h.node("clips-body").children[0].scrolledIntoView, undefined, "the page is not scrolled to the table");
  assert.equal(h.node("qa-clip-select").value, h.api.state().project.videos[0].clips[0].id, "the saved clip is the current clip");
  assert.deepEqual(h.node("video-list").querySelectorAll(".sidebar-clip").map((item) => item.attributes["aria-current"]), ["true"], "and is listed under its video");
  assert.equal(h.node("clip-error").hidden, true);
});

test("failed API script loading permits manual work and a later video can connect", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  const script = h.document.head.children.find((node) => node.src === "https://www.youtube.com/iframe_api");
  script.onerror();
  await h.flush();
  assert.equal(h.api.state().playerReady, false);
  assert.match(h.node("player-notice-text").textContent, /Could not load YouTube/);
  h.fill("1", "2", "Saved offline");
  h.api.saveClip();
  h.api.addVideo("dQw4w9WgXcQ");
  h.resolveAPI();
  await h.flush();
  assert.equal(h.instances.length, 1);
  assert.equal(h.instances[0].videoId, "dQw4w9WgXcQ");
  h.instances[0].ready();
  assert.equal(h.api.state().playerReady, true);
  assert.equal(h.api.state().project.videos[0].clips[0].note, "Saved offline");
});

test("player readiness, title, and duration updates preserve clickable library and download nodes", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "Clip A");
  h.api.saveClip();
  h.api.addVideo("dQw4w9WgXcQ");
  h.fill("10", "20", "Clip B");
  h.api.saveClip();
  const buttonA = h.libraryItem("M7lc1UVf-VE");
  const buttonB = h.libraryItem("dQw4w9WgXcQ");
  const row = h.node("clips-body").children[0];
  const downloadButton = row.children.at(-1).children[0].children.find((button) => /download/i.test(button.attributes["aria-label"]));
  const playButton = row.querySelector('[data-action="play-clip"]');
  const assertStableControls = () => {
    assert.equal(h.libraryItem("M7lc1UVf-VE"), buttonA);
    assert.equal(h.libraryItem("dQw4w9WgXcQ"), buttonB);
    assert.equal(h.node("clips-body").children[0], row);
    assert.ok(row.contains(downloadButton));
    assert.equal(row.querySelector('[data-action="play-clip"]'), playButton);
  };
  assert.equal(playButton.disabled, true);
  h.resolveAPI();
  await h.flush();
  const player = h.instances[0];
  player.title = "Title learned after the user pressed a button";
  player.ready();
  assertStableControls();
  assert.equal(playButton.disabled, false);
  assert.equal(buttonB.querySelector(".video-item-title").textContent, player.title);
  assert.equal(buttonB.attributes["aria-label"], `Select video: ${player.title}`);
  assert.match(buttonB.querySelector(".video-item-detail").textContent, /05:00/);
  h.advanceTime(4000);
  player.duration = 320;
  player.events.onStateChange({ target: player, data: 1 });
  assertStableControls();
  assert.equal(h.api.state().project.videos[1].duration_seconds, 320);
  assert.match(buttonB.querySelector(".video-item-detail").textContent, /05:20/);
  player.fail();
  assertStableControls();
  assert.equal(playButton.disabled, true);
  assert.equal(downloadButton.disabled, false);
  await downloadButton.fire("click");
  assert.equal(h.downloadOpens.at(-1).video_id, "dQw4w9WgXcQ");
  assert.equal(h.downloadOpens.at(-1).clip.note, "Clip B");
  await buttonA.fire("click");
  assert.equal(h.api.state().activeId, h.api.state().project.videos[0].id);
  assert.match(h.node("clips-body").textContent, /Clip A/);
});

test("canceling a library deletion preserves the video, player, clips, draft, and storage", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "Saved A");
  h.api.saveClip();
  h.fill("6", "8", "Unfinished A");
  h.resolveAPI();
  await h.flush();
  h.instances[0].ready();
  const before = JSON.stringify(h.api.state().project);
  const saved = [...h.storage];
  const select = h.libraryItem("M7lc1UVf-VE");
  const remove = h.deleteButton("M7lc1UVf-VE");
  assert.equal(select.contains(remove), false, "Selection and delete are separate buttons");
  assert.equal(remove.type, "button");
  const pending = remove.fire("click");
  assert.equal(h.node("confirm-dialog").open, true);
  assert.match(h.node("confirm-message").textContent, /1 saved clip.*unfinished draft/s);
  assert.match(h.node("confirm-message").textContent, /Downloaded files, existing JSON exports, and running downloads will not be changed/);
  await h.confirm(false);
  await pending;
  assert.equal(JSON.stringify(h.api.state().project), before);
  assert.deepEqual([...h.storage], saved);
  assert.equal(h.api.state().player, h.instances[0]);
  assert.equal(h.instances[0].destroyed, undefined);
  assert.equal(h.node("clip-note").value, "Unfinished A");
});

test("deleting an inactive video preserves the active player and draft and removes it from persisted exports", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "A saved");
  h.api.saveClip();
  h.fill("6", "8", "A draft");
  const removedId = h.api.state().activeId;
  h.api.addVideo("dQw4w9WgXcQ");
  h.fill("10", "20", "B saved");
  h.api.saveClip();
  h.fill("30", "35", "B draft");
  h.resolveAPI();
  await h.flush();
  const player = h.instances[0];
  player.ready();
  player.time = 42;
  const generation = h.api.state().playerGeneration;
  const row = h.node("clips-body").children[0];
  const pending = h.deleteButton("M7lc1UVf-VE").fire("click");
  await h.confirm(true);
  await pending;
  assert.equal(h.api.state().player, player);
  assert.equal(h.api.state().playerGeneration, generation);
  assert.equal(player.time, 42);
  assert.equal(h.node("clip-note").value, "B draft");
  assert.equal(h.node("clips-body").children[0], row);
  assert.equal(h.api.state().drafts[removedId], undefined);
  assert.equal(h.api.state().project.videos.length, 1);
  const stored = core.validateProject(storedProject(h));
  assert.equal(stored.videos[0].video_id, "dQw4w9WgXcQ");
  const workspaceData = JSON.parse(h.storage.get(`${core.STORAGE_KEY}.workspace`));
  assert.equal(workspaceData.drafts[removedId], undefined);
  assert.equal(workspaceData.drafts[stored.videos[0].id].note, "B draft");
  h.api.saveClip();
  await h.api.exportProject();
  assert.equal(h.exports.length, 1);
  const exported = core.validateProject(h.exports[0]);
  assert.equal(exported.videos.length, 1);
  assert.equal(exported.videos[0].video_id, "dQw4w9WgXcQ");
  assert.equal(exported.videos[0].clips.length, 2);
});

test("active deletion selects the next video, then the previous video, restoring each draft", async () => {
  const h = workspace();
  for (const [id, label] of [["M7lc1UVf-VE", "A"], ["dQw4w9WgXcQ", "B"], ["jNQXAC9IVRw", "C"]]) {
    h.api.addVideo(id);
    h.fill("1", "5", `${label} saved`);
    h.api.saveClip();
    h.fill("6", "8", `${label} draft`);
  }
  await h.libraryItem("dQw4w9WgXcQ").fire("click");
  h.resolveAPI();
  await h.flush();
  const previous = h.instances[0];
  previous.ready();
  let pending = h.deleteButton("dQw4w9WgXcQ").fire("click");
  await h.confirm(true);
  await pending;
  await h.flush();
  assert.equal(previous.destroyed, true);
  assert.equal(h.api.state().project.videos.find((video) => video.id === h.api.state().activeId).video_id, "jNQXAC9IVRw");
  assert.equal(h.node("clip-note").value, "C draft");
  assert.match(h.node("clips-body").textContent, /C saved/);
  h.instances[1].ready();
  previous.ready();
  previous.fail();
  assert.equal(h.api.state().player, h.instances[1]);
  assert.equal(h.node("player-notice").hidden, true);
  pending = h.deleteButton("jNQXAC9IVRw").fire("click");
  await h.confirm(true);
  await pending;
  assert.equal(h.api.state().project.videos[0].video_id, "M7lc1UVf-VE");
  assert.equal(h.api.state().activeId, h.api.state().project.videos[0].id);
  assert.equal(h.node("clip-note").value, "A draft");
  assert.match(h.node("clips-body").textContent, /A saved/);
});

test("deleting the last video clears player and editor state, ignores stale callbacks, and permits adding another", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "Last saved clip");
  h.api.saveClip();
  await h.api.editClip(h.api.state().project.videos[0].clips[0]);
  h.fill("2", "6", "Discard this edit with the video");
  h.resolveAPI();
  await h.flush();
  const previous = h.instances[0];
  previous.ready();
  const pending = h.deleteButton("M7lc1UVf-VE").fire("click");
  await h.confirm(true);
  await pending;
  const state = h.api.state();
  assert.equal(state.activeId, null);
  assert.equal(state.editingId, null);
  assert.equal(state.player, null);
  assert.equal(state.playerReady, false);
  assert.equal(state.mediaDuration, 0);
  assert.equal(Object.keys(state.drafts).length, 0);
  assert.equal(previous.destroyed, true);
  assert.equal(h.node("youtube-mount").children.length, 0);
  assert.equal(h.node("youtube-mount").hidden, true);
  assert.equal(h.node("video-empty").hidden, false);
  assert.equal(h.node("video-list").children.length, 0);
  assert.equal(h.node("clips-body").children.length, 0);
  assert.equal(h.node("clip-note").value, "");
  for (const id of ["clip-fields", "video-title", "capture-start", "capture-end", "play-toggle", "seek-range", "export-button"]) assert.equal(h.node(id).disabled, true, id);
  assert.equal(h.refreshes.at(-1), null, "Download controls receive the empty selection");
  assert.equal(h.node("current-time").textContent, "00:00.000");
  assert.equal(h.node("video-duration").textContent, "--:--");
  previous.ready();
  previous.fail();
  previous.events.onStateChange({ target: previous, data: 1 });
  assert.equal(h.api.state().player, null);
  assert.equal(h.node("player-notice").hidden, true);
  assert.equal(core.validateProject(storedProject(h)).videos.length, 0);
  const restored = workspace(h.storage);
  assert.equal(restored.api.state().activeId, null);
  assert.equal(restored.node("clip-note").value, "");
  h.api.addVideo("dQw4w9WgXcQ");
  await h.flush();
  h.instances[1].ready();
  assert.equal(h.api.state().playerReady, true);
  assert.equal(h.node("clip-fields").disabled, false);
  h.fill("10", "12", "New video clip");
  h.api.saveClip();
  assert.equal(h.api.state().project.videos.length, 1);
  assert.equal(h.api.state().project.videos[0].video_id, "dQw4w9WgXcQ");
  assert.equal(h.api.state().project.videos[0].clips[0].note, "New video clip");
});

test("deleting the last video while the API is pending prevents its player from being resurrected", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  const pending = h.deleteButton("M7lc1UVf-VE").fire("click");
  await h.confirm(true);
  await pending;
  h.resolveAPI();
  await h.flush();
  assert.equal(h.instances.length, 0);
  assert.equal(h.node("youtube-mount").children.length, 0);
  assert.equal(h.api.state().activeId, null);
  h.api.addVideo("jNQXAC9IVRw");
  await h.flush();
  assert.equal(h.instances.length, 1);
  assert.equal(h.instances[0].videoId, "jNQXAC9IVRw");
});

test("the sidebar toggles accessibly and remembers its layout without changing annotation data", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "Saved clip");
  h.api.saveClip();
  h.fill("6", "8", "Keep the draft");
  await h.node("clip-note").fire("input");
  h.resolveAPI();
  await h.flush();
  h.instances[0].ready();
  const projectBefore = h.storage.get(PROJECTS);
  const workspaceBefore = h.storage.get(`${core.STORAGE_KEY}.workspace`);
  const player = h.api.state().player;
  const select = h.libraryItem("M7lc1UVf-VE");
  const toggle = h.node("sidebar-toggle");
  assert.equal(toggle.attributes["aria-controls"], "sidebar-content");
  assert.equal(toggle.attributes["aria-expanded"], "true");
  await toggle.fire("click");
  assert.equal(toggle.attributes["aria-expanded"], "false");
  assert.equal(toggle.attributes["aria-label"], "Expand video library");
  assert.equal(h.node("sidebar-content").hidden, true);
  assert.equal(toggle.hidden, false, "The reopen control remains available");
  assert.ok(h.document.body.className.split(" ").includes("sidebar-collapsed"));
  assert.equal(h.storage.get(sidebarStorageKey), "true");
  assert.equal(h.storage.get(PROJECTS), projectBefore);
  assert.equal(h.storage.get(`${core.STORAGE_KEY}.workspace`), workspaceBefore);
  assert.equal(h.api.state().player, player);
  assert.equal(h.libraryItem("M7lc1UVf-VE"), select);
  assert.equal(h.node("clip-note").value, "Keep the draft");
  const restored = workspace(h.storage);
  assert.equal(restored.node("sidebar-content").hidden, true);
  assert.equal(restored.node("clip-note").value, "Keep the draft");
  await restored.node("sidebar-toggle").fire("click");
  assert.equal(restored.node("sidebar-content").hidden, false);
  assert.equal(restored.node("sidebar-toggle").attributes["aria-label"], "Collapse video library");
  assert.equal(restored.storage.get(sidebarStorageKey), "false");
});

test("sidebar preference events and failures do not disable or bypass project autosave", async () => {
  const h = workspace([], { failSidebarStorage: true });
  h.api.addVideo("M7lc1UVf-VE");
  await h.node("sidebar-toggle").fire("click");
  assert.equal(h.node("sidebar-content").hidden, true);
  assert.equal(h.api.state().storageBlocked, false);
  assert.equal(h.storage.has(sidebarStorageKey), false);
  h.window.fire("storage", { key: sidebarStorageKey, newValue: "true" });
  assert.equal(h.api.state().storageBlocked, false);
  h.fill("1", "5", "Still autosaved");
  h.api.saveClip();
  assert.equal(core.validateProject(storedProject(h)).videos[0].clips[0].note, "Still autosaved");
  assert.equal(h.api.state().memoryNeedsBackup, false);
  h.window.fire("storage", { key: PROJECTS, newValue: "another tab changed it" });
  assert.equal(h.api.state().storageBlocked, true);
  await h.node("sidebar-toggle").fire("click");
  assert.equal(h.api.state().storageBlocked, true, "Changing layout must not release the cross-tab safety lock");
  assert.equal(h.api.state().memoryNeedsBackup, true);
});

test("collapsing sidebar content returns keyboard focus to its visible toggle", async () => {
  const h = workspace();
  h.node("sidebar-content").append(h.node("project-name"));
  h.node("project-name").focus();
  await h.node("sidebar-toggle").fire("click");
  assert.equal(h.document.activeElement, h.node("sidebar-toggle"));
  assert.equal(h.node("sidebar-content").hidden, true);
});

test("Pages exports valid annotation JSON through the browser without calling the local backend", async () => {
  const h = workspace([], { mode: "static" });
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1.125", "6.125", "Corpus note / 中文", "speech, gesture");
  h.api.saveClip();
  await h.api.exportProject();
  assert.equal(h.exports.length, 0, "Pages must not POST to /api/exports");
  assert.equal(h.document.downloads.length, 1);
  const download = h.document.downloads[0];
  assert.match(download.filename, /\.json$/);
  const raw = JSON.parse(await h.blobs.get(download.url).text());
  assert.equal(typeof raw.exported_at, "string");
  const exported = core.validateProject(raw);
  assert.deepEqual(exported, core.validateProject(JSON.parse(JSON.stringify(h.api.state().project))));
  assert.equal(exported.videos[0].clips[0].note, "Corpus note / 中文");
  assert.equal(exported.videos[0].clips[0].start_seconds, 1.125);
  assert.equal(h.node("export-path-container").hidden, true);
  assert.equal(h.node("export-button").disabled, false);
});

test("local mode continues saving exported annotations through the backend", async () => {
  const h = workspace([], { mode: "local" });
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("2", "7", "Saved through local server");
  h.api.saveClip();
  await h.api.exportProject();
  assert.equal(h.exports.length, 1);
  assert.equal(h.document.downloads.length, 0);
  assert.equal(core.validateProject(h.exports[0]).videos[0].clips[0].note, "Saved through local server");
  assert.equal(h.node("export-path-container").hidden, false);
  assert.equal(h.node("export-path").value, "/tmp/annotation-test-export.json");
});

test("question drafts autosave across videos/reload and survive clip edits and export", async () => {
  const w=workspace(); w.api.addVideo("M7lc1UVf-VE"); w.fill("0","10","clip note"); w.api.saveClip();
  await w.node("qa-add").click();
  const descendants=(node)=>node.children.flatMap(child=>[child,...descendants(child)]);
  const field=descendants(w.node("qa-editor")).find(n=>n.attributes["aria-label"]==="Question");
  field.value="Who speaks next?"; await field.fire("input");
  await w.node("qa-add").click();
  const firstVideo=w.api.state().project.videos[0];
  assert.equal(firstVideo.clips[0].questions.length,2);
  w.api.addVideo("jNQXAC9IVRw"); w.fill("1","3","second clip"); w.api.saveClip();
  await w.node("qa-add").click();
  assert.equal(w.api.state().project.videos[1].clips[0].questions.length,1);
  w.api.selectVideo(firstVideo.id);
  await w.api.editClip(firstVideo.clips[0]); w.fill("0","11","updated note"); w.api.saveClip();
  assert.equal(firstVideo.clips[0].questions[0].prompt,"Who speaks next?");
  const restored=workspace([...w.storage]);
  assert.equal(restored.api.state().project.videos[0].clips[0].questions.length,2);
  await restored.api.exportProject();
  assert.equal(restored.exports[0].videos[0].clips[0].questions[0].prompt,"Who speaks next?");
});

test("clips record their annotator, keep it across edits and profile changes, and name collectors in the library", async () => {
  const w = workspace();
  w.node("annotator-name").value = "Nan"; await w.node("annotator-name").fire("input");
  w.api.addVideo("M7lc1UVf-VE"); w.fill("0", "10", "first"); w.api.saveClip();
  await w.node("qa-add").click();
  const video = () => w.api.state().project.videos[0];
  const detail = () => w.libraryItem("M7lc1UVf-VE").querySelector(".video-item-detail").textContent;
  assert.match(detail(), / · Nan$/);
  w.node("annotator-name").value = "Leixin"; await w.node("annotator-name").fire("input");
  await w.api.editClip(video().clips[0]); w.fill("1", "10", "edited by Leixin"); w.api.saveClip();
  assert.equal(video().clips[0].note, "edited by Leixin");
  assert.deepEqual(video().clips[0].annotator, { id: "", name: "Nan" }, "editing must not reassign the clip annotator");
  assert.equal(Object.hasOwn(video().clips[0].questions[0], "annotator"), false, "questions carry no annotator");
  w.fill("20", "30", "second"); w.api.saveClip();
  assert.match(detail(), / · 2 annotators$/);
  assert.equal(w.node("clips-body").children[0].children.length, 5, "the clips table has no annotator column");
  await w.api.exportProject();
  const exported = core.validateProject(w.exports[0]);
  assert.equal(exported.schema_version, "1.5");
  assert.equal(exported.videos[0].clips[0].annotator.name, "Nan");
});

test("library filters narrow the video list without changing the project or the active video", async () => {
  const w = workspace();
  w.node("annotator-name").value = "Nan"; await w.node("annotator-name").fire("input");
  w.api.addVideo("M7lc1UVf-VE"); w.fill("0", "10", "a", "range-fix"); w.api.saveClip();
  w.node("annotator-name").value = "Erik"; await w.node("annotator-name").fire("input");
  w.api.addVideo("jNQXAC9IVRw"); w.fill("0", "5", "b"); w.api.saveClip();
  await w.node("qa-add").click();
  w.api.addVideo("dQw4w9WgXcQ");
  const visibleIds = () => w.node("video-list").children.map((row) => row.dataset.videoId).filter(Boolean)
    .map((id) => w.api.state().project.videos.find((v) => v.id === id).video_id);
  assert.equal(w.node("library-filters").hidden, false);
  assert.deepEqual(visibleIds(), ["M7lc1UVf-VE", "jNQXAC9IVRw", "dQw4w9WgXcQ"]);
  assert.equal(w.node("library-filter-summary").hidden, true);
  const erik = w.node("library-annotator").children.find((o) => o.textContent === "Erik");
  w.node("library-annotator").value = erik.value; await w.node("library-annotator").fire("change");
  assert.deepEqual(visibleIds(), ["jNQXAC9IVRw"]);
  assert.equal(w.node("library-filter-count").textContent, "1 of 3 videos");
  w.node("library-status").value = "missing-questions"; await w.node("library-status").fire("change");
  assert.deepEqual(visibleIds(), []);
  assert.equal(w.node("video-list").children[0].textContent, "No videos match these filters.");
  await w.node("clear-library-filters").click();
  assert.deepEqual(visibleIds(), ["M7lc1UVf-VE", "jNQXAC9IVRw", "dQw4w9WgXcQ"]);
  w.node("library-search").value = "dQw4"; await w.node("library-search").fire("input");
  assert.deepEqual(visibleIds(), ["dQw4w9WgXcQ"]);
  assert.equal(w.api.state().project.videos.length, 3);
  assert.equal(w.api.state().project.videos.find((v) => v.id === w.api.state().activeId).video_id, "dQw4w9WgXcQ");
});

test("scenario categories are chosen in the clip form, survive drafts and edits, and show, search and filter clips", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE");
  const chips = () => w.node("clip-scenarios").children;
  const chip = (label) => chips().find((c) => c.textContent === label);
  const pressed = () => chips().filter((c) => c.attributes["aria-pressed"] === "true").map((c) => c.textContent);
  const video = () => w.api.state().project.videos[0];
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.equal(chips().length, 12);
  assert.match(chip("Food & Dining").title, /cooking competitions/);
  assert.match(html, /id="clip-scenarios-help">[^<]*avoid unnecessary labels[^<]*No suitable scenario label/);
  await chip("Food & Dining").click(); await chip("Everyday Problems & Unexpected Situations").click();
  assert.deepEqual(pressed(), ["Everyday Problems & Unexpected Situations", "Food & Dining"], "chips keep the Doc's order");
  const restored = workspace([...w.storage]);
  assert.deepEqual(restored.node("clip-scenarios").children.filter((c) => c.attributes["aria-pressed"] === "true").map((c) => c.dataset.scenario), ["everyday_problems", "food_dining"], "an unsaved selection is kept with the draft");
  w.fill("0", "10", "dinner goes wrong", "", "R9-01"); w.api.saveClip();
  assert.deepEqual(plain(video().clips[0].scenarios), ["everyday_problems", "food_dining"]);
  assert.deepEqual(pressed(), [], "the form resets after saving");
  w.fill("20", "30", "no label fits; describe it here"); w.api.saveClip();
  assert.deepEqual(plain(video().clips[1].scenarios), [], "an empty selection is allowed");

  const rows = w.node("clips-body").children;
  assert.match(rows[0].textContent, /Everyday Problems & Unexpected SituationsFood & Dining/);
  w.node("qa-clip-select").value = video().clips[0].id; await w.node("qa-clip-select").fire("change");
  assert.match(w.node("qa-context").textContent, /^R9-01 · .* · Everyday Problems & Unexpected Situations; Food & Dining · 0 questions$/);
  w.node("clips-search").value = "dining"; await w.node("clips-search").fire("input");
  assert.equal(w.node("clips-body").children.length, 1);
  w.node("clips-search").value = ""; await w.node("clips-search").fire("input");

  await w.api.editClip(video().clips[0]);
  assert.deepEqual(pressed(), ["Everyday Problems & Unexpected Situations", "Food & Dining"], "editing loads the clip's scenarios");
  w.api.saveClip();
  assert.deepEqual(plain(video().clips[0].scenarios), ["everyday_problems", "food_dining"], "saving an edit keeps them");
  await w.api.editClip(video().clips[0]);
  await chip("Food & Dining").click();
  const pending = w.api.editClip(video().clips[1]);
  assert.equal(w.node("confirm-dialog").open, true, "a changed scenario makes the edit unsaved");
  await w.confirm(false); await pending;
  w.api.saveClip();
  assert.deepEqual(plain(video().clips[0].scenarios), ["everyday_problems"]);

  w.api.addVideo("jNQXAC9IVRw"); w.fill("0", "5", "b"); w.api.saveClip();
  const visibleIds = () => w.node("video-list").children.map((row) => row.dataset.videoId).filter(Boolean)
    .map((id) => w.api.state().project.videos.find((v) => v.id === id).video_id);
  assert.deepEqual(w.node("library-scenario").children.map((o) => o.value).slice(0, 2), ["", "social_personal"]);
  w.node("library-scenario").value = "everyday_problems"; await w.node("library-scenario").fire("change");
  assert.deepEqual(visibleIds(), ["M7lc1UVf-VE"]);
  w.node("library-scenario").value = "none"; await w.node("library-scenario").fire("change");
  assert.deepEqual(visibleIds(), ["M7lc1UVf-VE", "jNQXAC9IVRw"], "both videos have a clip without a scenario");
  w.node("library-scenario").value = "food_dining"; await w.node("library-scenario").fire("change");
  assert.deepEqual(visibleIds(), []);
  await w.node("clear-library-filters").click();
  assert.equal(w.node("library-scenario").value, "");
  await w.api.exportProject();
  assert.deepEqual(w.exports[0].videos[0].clips[0].scenarios, ["everyday_problems"]);
  assert.deepEqual(core.validateProject(w.exports[0]).videos[1].clips[0].scenarios, []);
});

test("imported JSON files stay separate projects that a selector switches between and removes", async () => {
  const file = (name, project) => ({ name, size: 100, text: async () => JSON.stringify(project) });
  const make = (id, name) => { const h = workspace(); h.node("project-name").value = name; h.api.addVideo(id); h.fill("0", "5", id); h.api.saveClip(); return JSON.parse(JSON.stringify(h.api.state().project)); };
  const a = make("M7lc1UVf-VE", "File A"), b = make("jNQXAC9IVRw", "File B");
  a.project_name = "File A"; b.project_name = "File B";
  const w = workspace();
  const ids = () => w.api.state().project.videos.map((v) => v.video_id).join();
  const options = () => w.node("project-select").children.map((o) => o.textContent).join("|");
  assert.equal(w.node("project-picker").hidden, true);
  w.node("import-file").files = [file("a.json", a), file("b.json", b)];
  await w.node("import-file").fire("change");
  assert.equal(w.api.state().project.project_name, "File A");
  assert.equal(ids(), "M7lc1UVf-VE", "the library shows only the selected file");
  assert.equal(w.node("project-picker").hidden, false);
  assert.equal(options(), "File A · 1 video|File B · 1 video");
  w.node("project-select").value = b.project_id;
  await w.node("project-select").fire("change");
  assert.equal(w.api.state().project.project_name, "File B");
  assert.equal(ids(), "jNQXAC9IVRw");
  // Re-importing a loaded file changes nothing.
  w.node("import-file").files = [file("a.json", a)];
  await w.node("import-file").fire("change");
  assert.equal(options(), "File A · 1 video|File B · 1 video");
  assert.equal(ids(), "jNQXAC9IVRw");
  // An invalid file rejects the whole batch.
  w.node("import-file").files = [file("ok.json", make("9bZkp7q19f0", "File C")), file("bad.json", { nope: true })];
  await w.node("import-file").fire("change");
  assert.equal(options(), "File A · 1 video|File B · 1 video");
  // Removing the open file opens another one.
  const removal = w.node("delete-project").click();
  await new Promise((r) => setTimeout(r, 0));
  await w.node("confirm-accept").click();
  await removal;
  assert.equal(w.api.state().project.project_name, "File A");
  assert.equal(w.node("project-picker").hidden, false, "the last loaded file can still be removed");
  const last = w.node("delete-project").click();
  await new Promise((r) => setTimeout(r, 0));
  await w.node("confirm-accept").click();
  await last;
  assert.equal(w.api.state().project.videos.length, 0);
  assert.equal(w.node("project-picker").hidden, true);
});

test("unfinished drafts stay with their project even when two files reuse a video ID, and removal discards them", async () => {
  const file = (name, project) => ({ name, size: 100, text: async () => JSON.stringify(project) });
  const src = workspace(); src.node("project-name").value = "Original"; src.api.addVideo("M7lc1UVf-VE"); src.fill("0", "5", "saved"); src.api.saveClip();
  const a = JSON.parse(JSON.stringify(src.api.state().project));
  const b = { ...JSON.parse(JSON.stringify(a)), project_id: crypto.randomUUID(), project_name: "Copy" };
  const w = workspace();
  w.node("import-file").files = [file("a.json", a), file("b.json", b)];
  await w.node("import-file").fire("change");
  w.fill("1", "2", "draft in A");
  w.node("project-select").value = b.project_id;
  await w.node("project-select").fire("change");
  assert.equal(w.node("clip-note").value, "", "A's draft must not appear in B");
  w.fill("3", "4", "draft in B");
  w.node("project-select").value = a.project_id;
  await w.node("project-select").fire("change");
  assert.equal(w.node("clip-note").value, "draft in A");
  // Removing the open project discards its draft from storage; B keeps its own.
  const removal = w.node("delete-project").click();
  await new Promise((r) => setTimeout(r, 0));
  await w.node("confirm-accept").click();
  await removal;
  assert.equal(w.api.state().project.project_id, b.project_id);
  assert.equal(w.node("clip-note").value, "draft in B");
  const stored = JSON.parse(w.storage.get("omnitalk.annotation.project.v1.workspace"));
  assert.equal(JSON.stringify(stored.other_drafts), "{}");
  assert.equal(stored.drafts[a.videos[0].id].note, "draft in B");
});

test("an import that does not fit is refused cleanly, keeps autosave running, and an exact fit succeeds", async () => {
  const file = (name, project) => ({ name, size: 100, text: async () => JSON.stringify(project) });
  const make = (id, name) => { const h = workspace(); h.node("project-name").value = name; h.api.addVideo(id); h.fill("0", "5", id); h.api.saveClip(); return JSON.parse(JSON.stringify(h.api.state().project)); };
  const a = make("M7lc1UVf-VE", "File A"), b = make("jNQXAC9IVRw", "File B");
  const w = workspace();
  w.node("import-file").files = [file("a.json", a)];
  await w.node("import-file").fire("change");
  const set = w.storage.set.bind(w.storage);
  const before = w.storage.get(PROJECTS);
  let cap = before.length + 10;
  w.storage.set = (key, value) => { if (key === PROJECTS && value.length > cap) throw new Error("quota"); return set(key, value); };
  w.node("import-file").files = [file("b.json", b)];
  await w.node("import-file").fire("change");
  assert.equal(w.api.state().storageBlocked, false, "a refused import must not pause autosave");
  assert.equal(w.storage.get(PROJECTS), before, "stored data is untouched");
  assert.equal(w.api.state().project.project_id, a.project_id);
  assert.equal(w.node("project-select").children.length, 1);
  w.node("project-name").value = "Renamed"; await w.node("project-name").fire("input");
  assert.equal(storedProject(w).project_name, "Renamed", "autosave still works");
  cap = Infinity;
  w.node("import-file").files = [file("b.json", b)];
  await w.node("import-file").fire("change");
  assert.equal(w.api.state().project.project_id, b.project_id);
  const stored = JSON.parse(w.storage.get(PROJECTS)).projects.map((p) => p.project_id).sort().join();
  assert.equal(stored, [a.project_id, b.project_id].sort().join());
});

test("an import is refused cleanly when either the project list or the workspace key does not fit", async () => {
  const file = (name, project) => ({ name, size: 100, text: async () => JSON.stringify(project) });
  const make = (id, name) => { const h = workspace(); h.node("project-name").value = name; h.api.addVideo(id); h.fill("0", "5", id); h.api.saveClip(); return JSON.parse(JSON.stringify(h.api.state().project)); };
  const a = make("M7lc1UVf-VE", "File A"), b = make("jNQXAC9IVRw", "File B");
  const w = workspace();
  w.node("import-file").files = [file("a.json", a)];
  await w.node("import-file").fire("change");
  w.fill("1", "2", "draft in A"); await w.node("clip-note").fire("input");
  const WS = "omnitalk.annotation.project.v1.workspace";
  const snapshot = () => [w.storage.get(PROJECTS), w.storage.get(WS)].join("\n");
  const set = w.storage.set.bind(w.storage);
  for (const failing of [WS, PROJECTS]) {
    const before = snapshot();
    w.storage.set = (key, value) => { if (key === failing) throw new Error("quota"); return set(key, value); };
    w.node("import-file").files = [file("b.json", b)];
    await w.node("import-file").fire("change");
    w.storage.set = set;
    assert.equal(snapshot(), before, `storage is unchanged when ${failing} does not fit`);
    assert.equal(w.api.state().storageBlocked, false, "autosave keeps running");
    assert.equal(w.api.state().project.project_id, a.project_id);
    assert.equal(w.node("project-select").children.length, 1);
    assert.equal(w.node("clip-note").value, "draft in A");
  }
});

test("the open project is a small pointer, and loaded files survive a reload and legacy storage migration", async () => {
  const file = (name, project) => ({ name, size: 100, text: async () => JSON.stringify(project) });
  const make = (id, name) => { const h = workspace(); h.node("project-name").value = name; h.api.addVideo(id); h.fill("0", "5", id); h.api.saveClip(); return JSON.parse(JSON.stringify(h.api.state().project)); };
  const a = make("M7lc1UVf-VE", "File A"), b = make("jNQXAC9IVRw", "File B");
  const w = workspace();
  w.node("import-file").files = [file("a.json", a), file("b.json", b)];
  await w.node("import-file").fire("change");
  w.node("project-select").value = b.project_id; await w.node("project-select").fire("change");
  const projectsBefore = w.storage.get(PROJECTS);
  const reloaded = workspace(w.storage);
  assert.equal(reloaded.api.state().project.project_id, b.project_id, "switching persists the open project");
  assert.equal(reloaded.node("project-select").children.length, 2);
  assert.equal(w.storage.get(PROJECTS), projectsBefore, "switching does not rewrite the project list");
  // Legacy layout: separate open project and shelf keys are merged, de-duplicated, and then removed.
  const legacy = new Map([["omnitalk.annotation.project.v1", JSON.stringify(a)], ["omnitalk.annotation.project.v1.shelf", JSON.stringify([a, b])]]);
  const migrated = workspace(legacy);
  assert.equal(migrated.api.state().project.project_id, a.project_id);
  assert.equal(migrated.node("project-select").children.length, 2);
  assert.equal(migrated.storage.has("omnitalk.annotation.project.v1"), false);
  assert.equal(migrated.storage.has("omnitalk.annotation.project.v1.shelf"), false);
  assert.equal(JSON.parse(migrated.storage.get(PROJECTS)).projects.length, 2);
});

test("legacy migration fits when the old data fills most of the quota, and restores the old keys if the new key still fails", () => {
  const h = workspace(); h.api.addVideo("M7lc1UVf-VE"); h.fill("0", "5", "x".repeat(2000)); h.api.saveClip();
  const a = core.validateProject(JSON.parse(JSON.stringify(h.api.state().project)));
  const LEGACY = "omnitalk.annotation.project.v1";
  const legacy = () => [[LEGACY, JSON.stringify(a)]];
  // Room for one copy of the project data but not two (drafts and preferences are not counted).
  const counted = (key) => !key.endsWith(".workspace") && !key.includes("sidebar");
  const quota = (limit) => (key, value, storage) => {
    const used = [...storage].reduce((sum, [k, v]) => sum + (k === key || !counted(k) ? 0 : v.length), 0);
    if (counted(key) && used + value.length > limit) throw new Error("quota");
  };
  const ok = workspace(legacy(), { beforeSetItem: quota(JSON.stringify(a).length * 1.5) });
  assert.equal(ok.api.state().storageBlocked, false);
  assert.equal(ok.storage.has(LEGACY), false);
  assert.equal(storedProject(ok).project_id, a.project_id);
  // If the new key cannot be written at all, the old key comes back unchanged and autosave pauses with a warning.
  const full = workspace(legacy(), { beforeSetItem: (key) => { if (key === PROJECTS) throw new Error("quota"); } });
  assert.equal(full.storage.get(LEGACY), JSON.stringify(a));
  assert.equal(full.storage.has(PROJECTS), false);
  assert.equal(full.api.state().storageBlocked, true);
  assert.equal(full.node("storage-warning").hidden, false);
  assert.equal(full.api.state().project.project_id, a.project_id);
});

test("reference IDs are entered with the clip, shown in the library, clip table, and QA bar, and omitted when absent", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE"); w.fill("0", "10", "ours", "", " R4-C06 "); w.api.saveClip();
  w.fill("20", "30", "collaborator clip"); w.api.saveClip();
  const video = () => w.api.state().project.videos[0];
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const byClass = (root, name) => descendants(root).filter((n) => n.className.split(" ").includes(name));
  assert.deepEqual(video().clips.map((clip) => clip.ref_id), ["R4-C06", ""]);
  const ref = w.libraryItem("M7lc1UVf-VE").querySelector(".video-item-ref");
  assert.equal(ref.textContent, "R4-C06"); assert.equal(ref.hidden, false);
  assert.equal(byClass(w.libraryItem("M7lc1UVf-VE"), "video-item-thumbnail").length, 0, "the library has no placeholder thumbnail");
  const rows = w.node("clips-body").children;
  assert.deepEqual(byClass(rows[0], "ref-badge").map((n) => n.textContent), ["R4-C06"]);
  assert.equal(byClass(rows[1], "ref-badge").length, 0, "clips without an ID keep only their sequence number");
  assert.equal(w.node("qa-copy-ref").hidden, true, "the QA bar follows the just-saved clip, which has no ID");
  w.node("qa-clip-select").value = video().clips[0].id; await w.node("qa-clip-select").fire("change");
  assert.equal(w.node("qa-copy-ref").hidden, false); assert.equal(w.node("qa-copy-ref").textContent, "R4-C06");
  assert.match(w.node("qa-context").textContent, /^R4-C06 · /);
  w.api.addVideo("jNQXAC9IVRw"); w.fill("1", "3", "no id"); w.api.saveClip();
  assert.equal(w.libraryItem("jNQXAC9IVRw").querySelector(".video-item-ref").hidden, true);
  assert.equal(w.node("qa-copy-ref").hidden, true);
  w.node("library-search").value = "r4-c06"; await w.node("library-search").fire("input");
  assert.equal(w.libraryItem("jNQXAC9IVRw"), undefined); assert.ok(w.libraryItem("M7lc1UVf-VE"));
  w.node("library-search").value = ""; await w.node("library-search").fire("input");
  w.api.selectVideo(video().id);
  await w.api.editClip(video().clips[0]);
  assert.equal(w.node("clip-ref").value, "R4-C06", "editing loads the reference ID");
  w.fill("0", "10", "ours", "", "R4-C07"); w.api.saveClip();
  assert.equal(video().clips[0].ref_id, "R4-C07");
  await w.api.exportProject();
  assert.equal(w.exports[0].videos[0].clips[0].ref_id, "R4-C07");
});

test("evidence lines take a cue, content, playhead or typed spans, guard their cues and clip range, and gate Ready", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE"); w.resolveAPI(); await w.flush(); w.instances.at(-1).ready();
  w.fill("10", "40", "clip"); w.api.saveClip();
  await w.node("qa-add").click();
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const all = () => descendants(w.node("qa-editor"));
  const labelled = (label) => all().find((n) => n.attributes["aria-label"] === label);
  const button = (text) => all().find((n) => n.tagName === "BUTTON" && n.textContent === text);
  const q = () => w.api.state().project.videos[0].clips[0].questions[0];
  const plain = (value) => JSON.parse(JSON.stringify(value)); // arrays built inside the app belong to another realm
  Object.assign(q(), { prompt: "What does “that” refer to?" });
  q().options.forEach((o, i) => { o.text = `Option ${i}`; }); q().correct_option_id = q().options[0].id;

  w.instances.at(-1).time = 12.3456;
  await button("+ Add evidence").click();
  assert.equal(q().annotations.length, 1);
  assert.deepEqual(plain(q().annotations[0].spans), [{ start_seconds: 12.346, end_seconds: 14.346 }], "a new line starts at the playhead");
  assert.deepEqual(plain([q().required_modalities, q().evidence_cues]), [["audio"], ["speech_content"]], "its cue and modality are selected");

  labelled("Evidence 1 cue").value = "gesture"; await labelled("Evidence 1 cue").fire("change");
  assert.deepEqual(plain([q().required_modalities, q().evidence_cues]), [["audio", "visual"], ["speech_content", "gesture"]]);
  await button("Visual").click();
  assert.deepEqual(plain(q().required_modalities), ["audio", "visual"], "a modality used by evidence cannot be deselected");
  assert.equal(w.node("toast").hidden, false);
  await button("Body Gesture").click();
  assert.ok(q().evidence_cues.includes("gesture"), "a cue used by evidence cannot be deselected");

  await button("Mark Ready").click();
  assert.equal(q().status, "draft", "evidence without content blocks Ready");
  assert.match(all().find((n) => n.attributes.role === "alert" && n.className === "field-error" && n.textContent).textContent, /evidence line needs content/);
  labelled("Evidence 1 content").value = "Man points at the jar"; await labelled("Evidence 1 content").fire("input");
  labelled("Evidence 1 function").value = "identifies the referent"; await labelled("Evidence 1 function").fire("input");

  labelled("Evidence 1 span 1 end").value = "00:05"; await labelled("Evidence 1 span 1 end").fire("change");
  assert.equal(q().annotations[0].spans[0].end_seconds, 14.346, "an end before the start is refused");
  labelled("Evidence 1 span 1 end").value = "00:41"; await labelled("Evidence 1 span 1 end").fire("change");
  assert.equal(q().annotations[0].spans[0].end_seconds, 14.346, "a span outside the clip is refused");
  w.instances.at(-1).time = 20;
  await labelled("Use player time for evidence 1 span 1 end").click();
  assert.equal(q().annotations[0].spans[0].end_seconds, 20);
  await button("+ Add time span").click();
  labelled("Evidence 1 span 2 end").value = "00:32.5"; await labelled("Evidence 1 span 2 end").fire("change");
  labelled("Evidence 1 span 2 start").value = "00:30"; await labelled("Evidence 1 span 2 start").fire("change");
  assert.deepEqual(plain(q().annotations[0].spans[1]), { start_seconds: 30, end_seconds: 32.5 });

  await button("Mark Ready").click();
  assert.equal(q().status, "ready");
  labelled("Time base for copied annotation").value = "clip"; await labelled("Time base for copied annotation").fire("change");
  await button("Copy as team text").click();
  assert.equal(w.clipboard[0], "Annotation:\n[00:02.346–00:10.000] [00:20.000–00:22.500] (gesture): Man points at the jar\nFunction of Non-Speech Content Modalities:\n(gesture): identifies the referent");
  await button("Copy in time_span format").click();
  assert.equal(w.clipboard[1], "Annotation:\n(gesture): Man points at the jar [time_span: 00:02 ~ 00:10] & [time_span: 00:20 ~ 00:23]\nFunction of non-speech content to communication:\n(gesture) identifies the referent");
  labelled("Time base for copied annotation").value = "source"; await labelled("Time base for copied annotation").fire("change");
  await button("Copy as team text").click();
  assert.match(w.clipboard[2], /^Annotation:\n\[00:12\.346–00:20\.000\] \[00:30\.000–00:32\.500\] \(gesture\)/, "original-video time is the default base");

  const clip = w.api.state().project.videos[0].clips[0];
  await w.api.editClip(clip); w.fill("15", "40", "clip"); w.api.saveClip();
  assert.equal(clip.start_seconds, 10, "a clip edit that would strand evidence spans is refused");
  assert.match(w.node("clip-error").textContent, /1 evidence span lies outside/);
  w.fill("10", "35", "trimmed"); w.api.saveClip();
  assert.equal(w.api.state().project.videos[0].clips[0].end_seconds, 35);

  await w.api.exportProject();
  const exported = core.validateProject(w.exports[0]);
  assert.equal(exported.schema_version, "1.5");
  assert.equal(exported.videos[0].clips[0].questions[0].annotations[0].function, "identifies the referent");
  await labelled("Remove evidence 1").click();
  assert.deepEqual(plain(q().annotations), []);
});

test("cue chips explain the Doc's modality elements and function categories insert editable text", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE");
  w.fill("10", "40", "clip"); w.api.saveClip();
  await w.node("qa-add").click();
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const all = () => descendants(w.node("qa-editor"));
  const labelled = (label) => all().find((n) => n.attributes["aria-label"] === label);
  const button = (text) => all().find((n) => n.tagName === "BUTTON" && n.textContent === text);
  const q = () => w.api.state().project.videos[0].clips[0].questions[0];
  await button("Audio").click(); await button("Visual").click(); await button("Text").click();
  assert.deepEqual(["Speech Content", "Prosody", "Environmental Sound", "Voice Characteristics & Voice Source", "Vocalization", "Scene", "Action", "Event", "Body Gesture", "Facial Expression", "Gaze", "Human Appearance & State", "Object & Entity", "Subtitles", "Written Language"].filter((label) => !button(label)), []);
  assert.match(button("Action").title, /intentional or goal-directed/);
  assert.match(button("Event").title, /need not be intentional/);
  assert.match(button("Body Gesture").title, /does not change the physical world/);
  assert.match(button("Gaze").title, /head movement/);
  assert.match(button("Written Language").title, /not transcription/);
  assert.ok(all().some((n) => /Scene: the whole setting; Object: one thing in it/.test(n.textContent)));
  await button("Event").click();
  await button("+ Add evidence").click();
  assert.equal(q().annotations[0].cue, "event", "a new line takes the first selected cue");
  const pick = labelled("Evidence 1 function category");
  assert.deepEqual(pick.children.map((o) => o.value).slice(1, 3), ["Indicates a person referent", "Indicates an object referent"]);
  assert.equal(pick.children.length, 13);
  assert.match(pick.children.find((o) => o.value === "Triggers …").title, /immediate reaction/);
  pick.value = "Indicates an object referent"; await pick.fire("change");
  assert.equal(q().annotations[0].function, "Indicates an object referent");
  assert.equal(pick.value, "", "the picker resets after inserting");
  pick.value = "Elicits …"; await pick.fire("change");
  assert.equal(q().annotations[0].function, "Indicates an object referent; Elicits ", "an open category leaves its verb to complete");
  assert.equal(w.document.activeElement, labelled("Evidence 1 function"));
  assert.match(labelled("Evidence 1 function").placeholder, /Indicates an object referent/);
  assert.ok(all().some((n) => /more abstract, generalizable level than the evidence description/.test(n.textContent)));
});

test("?functions=off leaves function labels out of Annotate and of copied text, and keeps stored function text", async () => {
  const w = workspace([], { search: "?functions=off" });
  w.api.addVideo("M7lc1UVf-VE");
  w.fill("10", "40", "clip"); w.api.saveClip();
  await w.node("qa-add").click();
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const all = () => descendants(w.node("qa-editor"));
  const labelled = (label) => all().find((n) => n.attributes["aria-label"] === label);
  const button = (text) => all().find((n) => n.tagName === "BUTTON" && n.textContent === text);
  const q = () => w.api.state().project.videos[0].clips[0].questions[0];
  await button("Visual").click();
  await button("Event").click();
  await button("+ Add evidence").click();
  assert.equal(q().annotations[0].cue, "event");
  assert.equal(labelled("Evidence 1 function"), undefined, "no function field");
  assert.equal(labelled("Evidence 1 function category"), undefined, "no category list");
  assert.ok(!all().some((n) => /function/i.test(n._text ?? "")), "no help text about functions");
  // Function text that is already stored stays in the project and in exports; it is only not shown or copied.
  q().annotations[0].function = "Triggers a reaction";
  q().annotations[0].content = "A glass falls";
  await button("Copy as team text").click();
  assert.doesNotMatch(w.clipboard.at(-1), /Function/);
  assert.match(w.clipboard.at(-1), /\(event\): A glass falls/);
  await button("Copy in time_span format").click();
  assert.doesNotMatch(w.clipboard.at(-1), /Function/);
  assert.equal(q().annotations[0].function, "Triggers a reaction");

  // Without the parameter the same line shows its function field.
  const shown = workspace([...w.storage]);
  const shownAll = () => descendants(shown.node("qa-editor"));
  assert.ok(shownAll().some((n) => n.attributes["aria-label"] === "Evidence 1 function"));
});

test("a playhead within half a millisecond of the clip end adds no empty span (issue #15)", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE"); w.resolveAPI(); await w.flush(); w.instances.at(-1).ready();
  w.fill("10", "40", "clip"); w.api.saveClip();
  await w.node("qa-add").click();
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const button = (text) => descendants(w.node("qa-editor")).find((n) => n.tagName === "BUTTON" && n.textContent === text);
  const q = () => w.api.state().project.videos[0].clips[0].questions[0];
  const plain = (value) => JSON.parse(JSON.stringify(value));

  w.instances.at(-1).time = 39.9996;
  await button("+ Add evidence").click();
  assert.deepEqual(plain(q().annotations[0].spans), [], "the line starts without a span");
  await button("+ Add time span").click();
  assert.deepEqual(plain(q().annotations[0].spans), [{ start_seconds: 10, end_seconds: 40 }], "falls back to the whole clip");
});

/** A saved 10-40 s clip with one question open in the QA editor. */
async function evidenceEditor({ ready = true } = {}) {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE");
  if (ready) { w.resolveAPI(); await w.flush(); w.instances.at(-1).ready(); }
  w.fill("10", "40", "clip"); w.api.saveClip();
  await w.node("qa-add").click();
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const all = () => descendants(w.node("qa-editor"));
  const labelled = (label) => all().find((n) => n.attributes["aria-label"] === label);
  const button = (text) => all().find((n) => n.tagName === "BUTTON" && n.textContent === text);
  const q = () => w.api.state().project.videos[0].clips[0].questions[0];
  const span = (j = 0) => JSON.parse(JSON.stringify(q().annotations[0].spans[j]));
  const type = (label, value) => { labelled(label).value = value; return labelled(label).fire("change"); };
  await button("+ Add evidence").click();
  if (!q().annotations[0].spans.length) await button("+ Add time span").click();
  return { w, all, labelled, button, q, span, type };
}

test("evidence Play buttons follow player readiness without rebuilding the editor (issue #18)", async () => {
  const { w, labelled } = await evidenceEditor({ ready: false });
  const play = labelled("Play evidence 1 span 1");
  assert.equal(play.disabled, true, "the editor rendered while YouTube was still connecting");
  w.resolveAPI(); await w.flush(); w.instances.at(-1).ready();
  assert.equal(labelled("Play evidence 1 span 1"), play, "the editor is not rebuilt");
  assert.equal(play.disabled, false, "delayed readiness enables Play");
  w.instances.at(-1).fail();
  assert.equal(play.disabled, true, "a player failure disables Play");
  await w.node("retry-player").fire("click"); await w.flush();
  assert.equal(play.disabled, true, "still disabled while retrying");
  w.instances.at(-1).ready();
  assert.equal(play.disabled, false, "a successful retry enables Play");
});

test("a refused span time shows the stored value again and keeps the error (issue #17)", async () => {
  const { all, labelled, q, span, type } = await evidenceEditor();
  await type("Evidence 1 span 1 start", "00:12"); await type("Evidence 1 span 1 end", "00:14");
  assert.deepEqual(span(), { start_seconds: 12, end_seconds: 14 });
  const errorText = () => all().find((n) => n.attributes.role === "alert" && n.className === "field-error" && !n.hidden && n.textContent)?.textContent;
  for (const [label, value, stored, message] of [
    ["Evidence 1 span 1 end", "00:05", "00:14.000", /must end after it starts/],
    ["Evidence 1 span 1 end", "00:41", "00:14.000", /within the clip/],
    ["Evidence 1 span 1 start", "00:05", "00:12.000", /within the clip/],
    ["Evidence 1 span 1 start", "00:40", "00:12.000", /within the clip/],
    ["Evidence 1 span 1 start", "00:55", "00:12.000", /within the clip/],
    ["Evidence 1 span 1 end", "not a time", "00:14.000", /Use seconds/],
  ]) {
    await type(label, value);
    assert.equal(labelled(label).value, stored, `${value} is replaced by the stored time`);
    assert.match(errorText() ?? "", message);
    assert.deepEqual(span(), { start_seconds: 12, end_seconds: 14 }, `${value} is not saved`);
  }
  assert.equal(q().status, "draft");
});

test("moving a span's start past its end carries the end along within the clip (issue #17)", async () => {
  const { w, labelled, span, type, all } = await evidenceEditor();
  await type("Evidence 1 span 1 start", "00:12"); await type("Evidence 1 span 1 end", "00:14.5");
  await type("Evidence 1 span 1 start", "00:30");
  assert.deepEqual(span(), { start_seconds: 30, end_seconds: 32.5 }, "the 2.5 s length is kept");
  assert.equal(labelled("Evidence 1 span 1 end").value, "00:32.500", "the moved end is shown");
  await type("Evidence 1 span 1 start", "00:32.5");
  assert.deepEqual(span(), { start_seconds: 32.5, end_seconds: 35 }, "a start equal to the end also moves the span");
  await type("Evidence 1 span 1 start", "00:39");
  assert.deepEqual(span(), { start_seconds: 39, end_seconds: 40 }, "the end is clamped to the clip");
  await type("Evidence 1 span 1 start", "00:20");
  assert.deepEqual(span(), { start_seconds: 20, end_seconds: 40 }, "a start before the end changes only the start");
  await type("Evidence 1 span 1 end", "00:22");
  w.instances.at(-1).time = 35;
  await all().filter((n) => n.tagName === "BUTTON" && n.attributes["aria-label"] === "Use player time for evidence 1 span 1 start")[0].click();
  assert.deepEqual(span(), { start_seconds: 35, end_seconds: 37 }, "a start taken from the player moves the span the same way");
});

const STEP_IDS = { "seek-back": -5, "step-back-fine": -0.1, "step-back-frame": -0.04, "step-forward-frame": 0.04, "step-forward-fine": 0.1, "seek-forward": 5 };

test("the player's step buttons move by 5 s, 0.1 s and about one frame, pause for the small steps, and stop at the ends of the video (issue #35)", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE");
  for (const id of Object.keys(STEP_IDS)) assert.equal(h.node(id).disabled, true, `${id} waits for the player`);
  h.resolveAPI(); await h.flush();
  const player = h.instances[0];
  player.ready();
  for (const id of Object.keys(STEP_IDS)) {
    assert.equal(h.node(id).disabled, false, `${id} is enabled with the player`);
    assert.ok(h.node(id).attributes["aria-label"], `${id} has a spoken name`);
  }
  assert.deepEqual(["step-back-fine", "step-back-frame", "step-forward-frame", "step-forward-fine"].map((id) => h.node(id).attributes["aria-label"]),
    ["Back 0.1 seconds", "Back about one frame", "Forward about one frame", "Forward 0.1 seconds"]);
  assert.match(h.node("step-forward-frame").attributes.title, /about one frame \(0\.04 s\)/);

  // The viewer moves the player in YouTube's own controls; the page has read the player since its last step (its 100 ms poll).
  const moveTo = (time) => { h.api.updatePlayer(); player.time = time; };
  for (const [id, step] of Object.entries(STEP_IDS)) {
    moveTo(17.315); player.paused = false;
    await h.node(id).click();
    assert.equal(player.time, Math.round((17.315 + step) * 1000) / 1000, `${id} moves by ${step} s`);
    assert.equal(player.paused, Math.abs(step) < 1, `${id} ${Math.abs(step) < 1 ? "pauses the video" : "leaves playback as it is"}`);
    assert.equal(h.node("current-time").textContent, core.formatTime(17.315 + step, { milliseconds: true }), "the time shown follows the step");
  }

  // The ends of the video, not of a clip: a clip from 10 to 20 s does not hold the steps.
  h.fill("10", "20", "clip"); h.api.saveClip();
  moveTo(0.02);
  await h.node("step-back-frame").click();
  assert.equal(player.time, 0, "a step back ends at the start of the video");
  await h.node("step-back-fine").click();
  assert.equal(player.time, 0);
  moveTo(9.98);
  await h.node("step-forward-frame").click();
  assert.equal(player.time, 10.02, "a clip's start is no limit");
  moveTo(119.97);
  await h.node("step-forward-frame").click();
  assert.equal(player.time, 120, "a step forward ends at the end of the video");
  await h.node("step-forward-fine").click();
  assert.equal(player.time, 120);
  await h.node("seek-forward").click();
  assert.equal(player.time, 120);

  // Steps of whole milliseconds: many frame steps do not drift.
  moveTo(1);
  for (let i = 0; i < 25; i++) await h.node("step-forward-frame").click();
  assert.equal(player.time, 2, "25 frame steps are one second");
});

test("a short seek while the video plays is not taken for arrived on the old reading (issue #35)", async () => {
  const { w, span, all } = await evidenceEditor();
  const player = w.instances.at(-1);
  let asked = null;
  player.seekTo = (time) => { asked = time; };
  player.getPlayerState = () => 1; // playing
  const capture = (edge) => all().find((n) => n.tagName === "BUTTON" && n.attributes["aria-label"] === `Use player time for evidence 1 span 1 ${edge}`);

  player.time = 17.315;
  w.api.seek(17.5);
  assert.equal(asked, 17.5);
  assert.equal(player.time, 17.315, "the player still reports the position from before the seek");
  await capture("start").click();
  assert.equal(span().start_seconds, 17.5, "the capture stores the position asked for, 0.185 s on");
  // The player lands and plays on: its own reading is used again.
  player.time = 17.56;
  await capture("end").click();
  assert.equal(span().end_seconds, 17.56);
});

test("a step or a capture right after a seek goes by the position asked for, until the player reports it (issue #35)", async () => {
  const { w, span, all } = await evidenceEditor();
  const player = w.instances.at(-1);
  // A player that goes on reporting its old position after a seek, as YouTube does for a moment.
  let asked = null;
  player.seekTo = (time) => { asked = time; };
  const land = () => { player.time = asked; };
  const capture = (edge) => all().find((n) => n.tagName === "BUTTON" && n.attributes["aria-label"] === `Use player time for evidence 1 span 1 ${edge}`);

  player.time = 17.315;
  await w.node("step-forward-fine").click();
  assert.equal(asked, 17.415);
  assert.equal(player.time, 17.315, "the player has not moved yet");
  await capture("start").click();
  assert.equal(span().start_seconds, 17.415, "the capture stores the stepped time, not the old position");

  // Quick clicks add up, each from the position asked for by the one before.
  for (let i = 0; i < 3; i++) await w.node("step-forward-frame").click();
  assert.equal(asked, 17.535, "three frame steps before the player reports any of them");
  await capture("end").click();
  assert.equal(span().end_seconds, 17.535);
  await capture("end").fire("pointerenter");
  assert.equal(capture("end").title, "Set the end to the player's position (00:17.535)", "the tooltip names the position a click would take");

  // The Clip panel's buttons read the same position.
  await w.node("capture-start").click();
  assert.equal(w.node("clip-start").value, "00:17.535");

  // Once the player reports the position, its own reading counts again.
  land(); w.api.updatePlayer();
  assert.equal(w.node("current-time").textContent, "00:17.535");
  player.time = 18.2; // the viewer moved the player in YouTube's own controls
  await capture("end").click();
  assert.equal(span().end_seconds, 18.2);

  // A click on the evidence track is a seek as well (listed in #33).
  await w.node("seek-back").click();
  assert.equal(asked, 13.2);
  await capture("start").click();
  assert.equal(span().start_seconds, 13.2, "a capture in the same instant as the seek");

  // A seek the player never confirms is not believed for ever: after 2 s its reading is used.
  player.time = 16;
  await capture("end").click();
  assert.equal(span().end_seconds, 18.2, "still the position asked for, 13.2 s: an end there is refused");
  w.advanceTime(2001);
  await capture("end").click();
  assert.equal(span().end_seconds, 16);
});

test("the capture buttons have the same words in the Clip panel and in the evidence rows (issue #35)", async () => {
  const { w, all } = await evidenceEditor();
  const rowButtons = all().filter((n) => n.tagName === "BUTTON" && n.className === "capture-button");
  assert.deepEqual(rowButtons.map((n) => n.textContent), ["Use player time", "Use player time"]);
  assert.deepEqual(rowButtons.map((n) => n.attributes["aria-label"]), ["Use player time for evidence 1 span 1 start", "Use player time for evidence 1 span 1 end"], "the spoken name says which time");
  for (const [id, edge] of [["capture-start", "start"], ["capture-end", "end"]]) {
    assert.match(html, new RegExp(`class="capture-button" id="${id}"[^>]*aria-label="Use player time for the ${edge} time"[^>]*>Use player time</button>`), `${id} in the Clip panel`);
    assert.match(w.node(id).title, new RegExp(`^Set the ${edge} to the player's position`));
  }
  assert.doesNotMatch(html, /Use current|= now|Set (start|end) here/, "the old names are gone from the page");
  w.instances.at(-1).time = 12.5;
  await rowButtons[0].fire("focus");
  assert.equal(rowButtons[0].title, "Set the start to the player's position (00:12.500)", "the tooltip is brought up to date when the button is pointed at or focused");
});

test("span time edits keep the editor's controls in place (issue #16; events are fired individually, not a real Tab or click)", async () => {
  const { w, all, labelled, button, q, span, type } = await evidenceEditor();
  const attached = (node) => w.node("qa-editor").contains(node);
  const startInput = labelled("Evidence 1 span 1 start");
  const endInput = labelled("Evidence 1 span 1 end");
  const remove = labelled("Remove evidence 1 span 1");
  const markReady = button("Mark Ready");
  const listButton = w.node("qa-list").children[0];
  endInput.focus(); // where a Tab from the start field lands
  await type("Evidence 1 span 1 start", "00:12");
  assert.deepEqual(span().start_seconds, 12);
  assert.equal(w.document.activeElement, endInput, "focus is not disturbed");
  for (const node of [startInput, endInput, remove, markReady]) assert.ok(attached(node), "the control stays attached");
  assert.equal(labelled("Evidence 1 span 1 start"), startInput);
  assert.equal(startInput.value, "00:12.000", "the field shows the normalised time");
  assert.equal(w.node("qa-list").children[0], listButton, "the question list is not rebuilt while the status is unchanged");
  assert.match(all().find((n) => n.className === "qa-span-relative").textContent, /^clip 00:02/, "the clip-relative label follows the edit");

  await type("Evidence 1 span 1 end", "00:05");
  assert.equal(all().find((n) => n.attributes.role === "alert" && n.className === "field-error").hidden, false);
  await type("Evidence 1 span 1 end", "00:15");
  assert.equal(all().find((n) => n.attributes.role === "alert" && n.className === "field-error").hidden, true, "an accepted edit clears the earlier error");
  assert.equal(q().status, "draft");
});

test("a span edit on a Ready question still returns it to Draft in the list (issue #16)", async () => {
  const { w, button, labelled, q, type } = await evidenceEditor();
  Object.assign(q(), { prompt: "Q" });
  q().options.forEach((o, i) => { o.text = `Option ${i}`; }); q().correct_option_id = q().options[0].id;
  labelled("Evidence 1 content").value = "x"; await labelled("Evidence 1 content").fire("input");
  await button("Mark Ready").click();
  assert.equal(q().status, "ready");
  assert.equal(w.node("qa-list").children[0].children[0].textContent, "Q1 · Ready");
  await type("Evidence 1 span 1 start", "00:12");
  assert.equal(q().status, "draft");
  assert.equal(w.node("qa-list").children[0].children[0].textContent, "Q1 · Draft");
  assert.match(w.node("qa-state").textContent, /^Draft/);
});

test("focus returns to the equivalent evidence control after a rebuild (issue #16)", async () => {
  const { w, labelled, button, q } = await evidenceEditor();
  const focused = (node) => { assert.equal(w.document.activeElement, node); assert.ok(w.node("qa-editor").contains(node)); };

  const cue = labelled("Evidence 1 cue");
  cue.focus(); cue.value = "gesture"; await cue.fire("change");
  assert.notEqual(labelled("Evidence 1 cue"), cue, "the cue change rebuilds the editor");
  focused(labelled("Evidence 1 cue"));

  const addSpan = button("+ Add time span");
  addSpan.focus(); await addSpan.click();
  assert.equal(q().annotations[0].spans.length, 2);
  focused(button("+ Add time span"));

  const addEvidence = button("+ Add evidence");
  addEvidence.focus(); await addEvidence.click();
  focused(button("+ Add evidence"));
  assert.equal(q().annotations.length, 2);

  const removeSpan = labelled("Remove evidence 1 span 2");
  removeSpan.focus(); await removeSpan.click();
  assert.equal(w.document.activeElement.textContent, "+ Add time span", "removing a span moves focus to that line's Add button");
  assert.ok(w.node("qa-editor").contains(w.document.activeElement));

  const removeLine = labelled("Remove evidence 2");
  removeLine.focus(); await removeLine.click();
  focused(button("+ Add evidence"));
});

/* ---------- Browse view, running beside the Annotate view in the same page ---------- */

const qaExample = readFileSync(new URL("../examples/omnitalk-qa-example.jsonl", import.meta.url), "utf8");
const qaBad = readFileSync(new URL("./fixtures/qa_bad_lines.jsonl", import.meta.url), "utf8");
const fakeFile = (name, text, type = "") => ({ name, type, size: text.length, text: async () => text });
const BROWSE_DATASETS = "omnitalk.browse.datasets.v1";
async function browseImport(h, ...files) {
  h.node("browse-import-file").files = files;
  await h.node("browse-import-file").fire("change");
  await h.flush();
}
const keydown = (h, key) => h.document.listeners.keydown.forEach((handler) => handler({
  key, code: key === " " ? "Space" : `Key${key.toUpperCase()}`, target: { matches: () => false, closest: () => null }, preventDefault() {},
}));

test("Browse actions never write the Annotate view's storage, and switching views keeps both views' work", async () => {
  const written = [];
  const h = workspace([], { browse: true, beforeSetItem: (key) => written.push(key) });
  h.api.addVideo("M7lc1UVf-VE");
  h.fill("1", "5", "Saved clip", "A");
  h.api.saveClip();
  h.fill("6", "7", "Unfinished draft");
  const annotateKeys = [...h.storage.keys()].filter((key) => key.startsWith("omnitalk.annotation."));
  const before = new Map(annotateKeys.map((key) => [key, h.storage.get(key)]));
  written.length = 0;

  await h.node("view-browse").fire("click");
  assert.equal(h.document.body.dataset.view, "browse");
  await browseImport(h, fakeFile("example.jsonl", qaExample), fakeFile("bad.jsonl", qaBad));
  assert.equal(h.browseAPI.state().datasets.length, 2);
  assert.match(h.node("browse-import-report-text").textContent, /line 2 .*line 5/);
  assert.match(h.node("browse-import-report-text").textContent, /blank line 3 skipped/);
  assert.equal(h.node("browse-count").textContent, "4 questions");

  // Switch datasets, edit, undo, revert and export.
  const [example, bad] = h.browseAPI.state().datasets;
  assert.equal(h.browseAPI.state().activeId, example.id);
  h.node("browse-dataset").value = bad.id;
  await h.node("browse-dataset").fire("change");
  assert.equal(h.browseAPI.state().activeId, bad.id);
  assert.match(h.node("browse-summary").textContent, /4 with errors/);
  h.node("browse-dataset").value = example.id;
  await h.node("browse-dataset").fire("change");
  const question = h.node("browse-detail").querySelector('[data-key="question"]');
  question.value = "Who orders the soup first?";
  await question.fire("change");
  const saved = JSON.parse(h.storage.get(BROWSE_DATASETS)).datasets[0].lines[0];
  assert.match(saved.c, /"question": "Who orders the soup first\?"/);
  assert.equal(saved.o, qaExample.split("\n")[0]);
  assert.match(h.node("browse-summary").textContent, /1 edited line/);
  await h.node("browse-undo").fire("click");
  assert.equal(JSON.parse(h.storage.get(BROWSE_DATASETS)).datasets[0].lines[0].c, undefined);
  await h.node("browse-export").fire("click");
  const download = h.document.downloads.at(-1);
  assert.equal(download.filename, "example.jsonl");
  assert.equal(await h.blobs.get(download.url).text(), qaExample);

  // A Drive mapping enables the Drive source for mapped clips.
  h.node("browse-drive-file").files = [fakeFile("drive.json", JSON.stringify([{ title: "Demo-001.mp4", id: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345" }, { title: "folder", id: "x" }]))];
  await h.node("browse-drive-file").fire("change");
  await h.flush();
  assert.equal(h.browseAPI.state().drive.map["Demo-001"], "1AbCdEfGhIjKlMnOpQrStUvWxYz012345");
  const stage = h.node("browse-video").querySelector(".browse-stage");
  assert.equal(stage.children[0].src, "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/preview");

  // Remove a dataset.
  const removing = h.node("browse-remove-dataset").fire("click");
  await h.flush();
  assert.equal(h.node("browse-confirm").open, true);
  await h.node("browse-confirm-accept").fire("click");
  await removing;
  assert.deepEqual(Array.from(h.browseAPI.state().datasets, (item) => item.name), ["bad.jsonl"]);

  assert.ok(written.length > 0);
  assert.deepEqual([...new Set(written)].filter((key) => !key.startsWith("omnitalk.browse.")), []);
  for (const [key, value] of before) assert.equal(h.storage.get(key), value, key);

  await h.node("view-annotate").fire("click");
  assert.equal(h.document.body.dataset.view, "annotate");
  assert.equal(h.node("clip-note").value, "Unfinished draft");
  assert.equal(h.api.state().project.videos[0].clips.length, 1);
});

test("Annotate shortcuts do nothing while Browse is shown, and leaving Annotate pauses its player", async () => {
  const h = workspace([], { browse: true });
  h.api.addVideo("M7lc1UVf-VE");
  h.resolveAPI();
  await h.flush();
  h.instances[0].ready();
  h.instances[0].time = 12;
  keydown(h, "i");
  assert.equal(h.node("clip-start").value, "00:12.000");
  h.node("clip-start").value = "";
  await h.node("view-browse").fire("click");
  assert.equal(h.instances[0].paused, true);
  keydown(h, "i");
  assert.equal(h.node("clip-start").value, "", "I does not mark a start while Browse is shown");
  await h.node("view-annotate").fire("click");
  keydown(h, "o");
  assert.equal(h.node("clip-end").value, "00:12.000");
});

const PANELS = ["clip", "questions", "clips"];
const shownPanels = (w) => PANELS.filter((name) => !w.node(`panel-${name}`).hidden);
const selectedTabs = (w) => PANELS.filter((name) => w.node(`tab-${name}`).attributes["aria-selected"] === "true");
const sidebarClip = (w, id) => w.node("video-list").querySelectorAll(".sidebar-clip").find((item) => item.dataset.clipId === id);

test("the clip form, the current clip's questions and the list of all clips are panels, one shown at a time", async () => {
  const w = workspace();
  assert.deepEqual(shownPanels(w), ["clip"]);
  assert.equal(w.node("current-clip").hidden, true, "no clip yet: nothing to name above the panels");
  assert.equal(w.node("clip-scenarios-summary").textContent, "None selected");
  w.api.addVideo("M7lc1UVf-VE");
  await w.node("clip-scenarios").children[2].click();
  assert.equal(w.node("clip-scenarios-summary").textContent, "Food & Dining", "the folded scenario line names the selection");
  w.fill("10", "40", "first"); w.api.saveClip();
  assert.deepEqual(shownPanels(w), ["clip"], "saving a clip keeps the clip form in view");
  assert.equal(w.node("current-clip").hidden, false);
  assert.equal(w.node("current-clip-title").textContent, "Clip 001");
  assert.equal(w.node("current-clip-time").textContent, "00:10.000 – 00:40.000 · 30.000 s");
  assert.equal(w.node("current-clip-detail").textContent, "Food & Dining · first");
  assert.equal(w.node("tab-clips-count").textContent, "1");
  assert.equal(w.node("tab-questions-count").textContent, "0");

  await w.node("qa-add").click();
  assert.deepEqual(shownPanels(w), ["questions"], "adding a question opens the questions");
  assert.deepEqual(selectedTabs(w), ["questions"]);
  assert.equal(w.node("tab-questions-count").textContent, "1");

  await w.node("tab-clips").fire("click");
  assert.deepEqual(shownPanels(w), ["clips"]);
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const inRow = (test) => descendants(w.node("clips-body").children[0]).find(test);
  await inRow((n) => n.attributes["aria-label"] === "Edit clip 001").click();
  assert.deepEqual(shownPanels(w), ["clip"], "editing a clip opens the clip form");
  assert.equal(w.node("editor-title").textContent, "Edit clip 001");
  assert.equal(w.node("current-clip-edit").hidden, true, "the form is already editing the current clip");
  await w.node("tab-clips").fire("click");
  await inRow((n) => /Design QA/.test(n._text ?? "")).click();
  assert.deepEqual(shownPanels(w), ["questions"], "the row's question link opens the questions");
  assert.equal(w.api.state().editingId, w.api.state().project.videos[0].clips[0].id, "an edit of the same clip goes on");

  await w.node("tab-questions").fire("keydown", { key: "ArrowRight" });
  assert.deepEqual(selectedTabs(w), ["clips"]);
  assert.equal(w.document.activeElement, w.node("tab-clips"), "the arrow keys move between the tabs");
  await w.node("tab-clips").fire("keydown", { key: "ArrowRight" });
  assert.deepEqual(selectedTabs(w), ["clip"], "and wrap around");
  assert.deepEqual(PANELS.map((name) => w.node(`tab-${name}`).tabIndex), [0, -1, -1]);
});

test("choosing another clip ends an edit, after asking when it has unsaved changes", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE");
  w.fill("1", "5", "A", "", "R1"); w.api.saveClip();
  w.fill("10", "15", "B"); w.api.saveClip();
  const [a, b] = w.api.state().project.videos[0].clips;
  const state = () => w.api.state();
  assert.equal(w.node("qa-clip-select").value, b.id, "the clip just saved is the current one");
  assert.deepEqual(w.node("video-list").querySelectorAll(".sidebar-clip").map((item) => item.textContent), ["00100:01 – 00:05R1 · 0 questions", "00200:10 – 00:150 questions"]);
  assert.equal(w.node("clip-next").disabled, true);
  assert.equal(w.node("clip-previous").disabled, false);

  await w.api.editClip(b);
  w.node("clip-note").value = "B changed";
  const refused = sidebarClip(w, a.id).fire("click");
  await w.flush();
  assert.equal(w.node("confirm-dialog").open, true, "unsaved changes are not dropped without asking");
  await w.confirm(false); await refused;
  assert.equal(state().editingId, b.id);
  assert.equal(w.node("qa-clip-select").value, b.id, "the selector stays on the clip being edited");
  assert.equal(w.node("clip-note").value, "B changed");
  w.node("qa-clip-select").value = a.id; // the same refusal, this time through the selector, which has already changed
  const refusedInSelector = w.node("qa-clip-select").fire("change");
  await w.flush(); await w.confirm(false); await refusedInSelector;
  assert.equal(w.node("qa-clip-select").value, b.id, "a refused choice in the selector is put back");
  assert.equal(state().editingId, b.id);

  const agreed = sidebarClip(w, a.id).fire("click");
  await w.flush(); await w.confirm(true); await agreed;
  assert.equal(state().editingId, null, "the edit has ended");
  assert.equal(w.node("qa-clip-select").value, a.id);
  assert.equal(sidebarClip(w, a.id).attributes["aria-current"], "true");
  assert.equal(w.node("clip-note").value, "");
  assert.equal(state().project.videos[0].clips[1].note, "B", "the saved clip is unchanged");

  await w.api.editClip(a);
  await w.node("clip-next").fire("click");
  assert.equal(w.node("confirm-dialog").open, false, "an edit without changes ends without a question");
  assert.equal(state().editingId, null);
  assert.equal(w.node("qa-clip-select").value, b.id);

  w.fill("20", "25", "new clip draft");
  await w.node("clip-previous").fire("click");
  assert.equal(w.node("qa-clip-select").value, a.id);
  assert.equal(w.node("clip-note").value, "new clip draft", "a draft of a new clip is kept while the current clip changes");

  w.fill("", "", "");
  await w.api.editClip(b);
  await w.node("qa-clip-select").fire("change"); // the selector still shows b
  const restored = workspace([...w.storage]);
  assert.equal(restored.api.state().editingId, b.id);
  assert.equal(restored.node("qa-clip-select").value, b.id, "after a reload the clip being edited is the current clip");
});

test("I, O and the save shortcut act on the clip form only while it is the panel shown", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE"); h.resolveAPI(); await h.flush(); h.instances.at(-1).ready();
  h.fill("10", "40", "clip"); h.api.saveClip();
  h.instances.at(-1).time = 12;
  const save = () => h.document.listeners.keydown.forEach((handler) => handler({ key: "Enter", metaKey: true, target: { matches: () => false, closest: () => null }, preventDefault() {} }));
  await h.node("tab-questions").fire("click");
  keydown(h, "i"); keydown(h, "o");
  assert.equal(h.node("clip-start").value, ""); assert.equal(h.node("clip-end").value, "");
  h.fill("20", "30", "second");
  save();
  assert.equal(h.api.state().project.videos[0].clips.length, 1, "the save shortcut does not add a clip from a hidden form");
  await h.node("tab-clip").fire("click");
  save();
  assert.equal(h.api.state().project.videos[0].clips.length, 2);
  keydown(h, "i");
  assert.equal(h.node("clip-start").value, "00:12.000");
});

test("the evidence timeline under the player follows the current question's rows", async () => {
  const { w, all, labelled, type } = await evidenceEditor();
  const card = w.node("evidence-timeline");
  const keys = (root) => root.querySelectorAll(".ev-key").map((key) => key.children.map((part) => part.textContent).join(" "));
  const bar = () => card.querySelector(".ev-seg");
  assert.equal(card.hidden, false, "shown with the questions");
  assert.deepEqual(keys(card), ["1 SC"]);
  assert.deepEqual(keys(w.node("qa-editor")), ["1 SC"], "the row carries the same number and code as its lane");
  assert.equal(card.querySelector(".timeline-context").textContent, "Clip 001 · Q1 · 1 row");
  assert.deepEqual([bar().style.left, bar().style.width], ["0%", "100%"], "the span covers the clip");

  const start = labelled("Evidence 1 span 1 start");
  const firstBar = bar();
  await type("Evidence 1 span 1 start", "00:25");
  assert.equal(labelled("Evidence 1 span 1 start"), start, "a span edit leaves the editor's fields in place");
  assert.equal(bar(), firstBar, "and moves the bar in place, so a click that is under way still lands on it");
  assert.deepEqual([bar().style.left, bar().style.width], ["50%", "50%"]);
  assert.match(bar().title, /clip 00:15\.000–00:30\.000/);
  assert.notEqual(bar().tabIndex, -1, "a bar can be reached with the keyboard");

  w.instances.at(-1).time = 32.5;
  labelled("Evidence 1 cue").value = "gaze"; await labelled("Evidence 1 cue").fire("change");
  assert.deepEqual(keys(card), ["1 GZ"]);
  assert.deepEqual(card.querySelectorAll(".ev-legend-group").map((group) => group.textContent), ["VisualGZGaze"]);
  assert.ok(bar().className.includes("visual"));
  const head = card.querySelector(".ev-playhead");
  assert.equal(head.hidden, false); assert.equal(head.style.left, "75%", "the playhead is at the player position within the clip");
  assert.ok(bar().className.includes("is-now"));
  const row = () => w.node("qa-editor").querySelector(".qa-evidence");
  assert.ok(row().className.includes("is-now"), "the row in the editor is marked with its bar");
  await bar().fire("mouseenter");
  assert.ok(row().className.includes("is-linked") && bar().className.includes("is-linked"), "pointing at a bar marks its row");
  await bar().fire("mouseleave"); await row().fire("mouseenter");
  assert.ok(bar().className.includes("is-linked"), "and pointing at a row marks its bar");
  await row().fire("mouseleave");
  assert.ok(!bar().className.includes("is-linked"));

  const loaded = [];
  w.instances.at(-1).loadVideoById = (range) => loaded.push(JSON.parse(JSON.stringify(range)));
  await bar().fire("click");
  assert.deepEqual(loaded, [{ videoId: "M7lc1UVf-VE", startSeconds: 25, endSeconds: 40 }], "a bar plays its span");

  labelled("Evidence 1 cue").value = "subtitles"; await labelled("Evidence 1 cue").fire("change");
  assert.deepEqual(keys(card), ["1"], "a cue without a code has its number only");
  assert.deepEqual(card.querySelectorAll(".ev-legend-group").map((group) => group.textContent), ["Subtitles"]);

  await w.node("tab-clip").fire("click");
  assert.equal(card.hidden, true, "not shown beside the clip form");
  assert.equal(card.children.length, 0);
  await w.node("tab-questions").fire("click");
  assert.equal(card.hidden, false);
  await all().find((n) => n.attributes["aria-label"] === "Remove evidence 1").click();
  assert.equal(card.hidden, true, "a question without rows has no timeline");
});

test("the timeline shows no player position while the player is not ready or holds another video", async () => {
  const { w } = await evidenceEditor();
  const card = w.node("evidence-timeline");
  const head = () => card.querySelector(".ev-playhead");
  const bar = () => card.querySelector(".ev-seg");
  const track = () => card.querySelector(".ev-overview");
  w.instances.at(-1).time = 20;
  await w.node("tab-clip").fire("click"); await w.node("tab-questions").fire("click"); // draws the timeline again
  assert.equal(head().hidden, false);
  assert.ok(bar().className.includes("is-now"));
  assert.ok(!track().className.includes("is-static"));

  await w.node("retry-player").fire("click"); // the player is loaded again and is not ready yet
  assert.equal(head().hidden, true, "no position from a player that is not ready");
  assert.ok(!bar().className.includes("is-now"));
  assert.ok(track().className.includes("is-static"), "and the track does not look clickable");
  await w.flush(); w.instances.at(-1).ready();
  assert.ok(!track().className.includes("is-static"));

  // A second video whose player is ready and far into it, then back to the first before its player is.
  const first = w.api.state().activeId;
  w.api.addVideo("dQw4w9WgXcQ"); await w.flush(); w.instances.at(-1).ready(); w.instances.at(-1).time = 20;
  w.api.selectVideo(first);
  assert.equal(card.hidden, false, "the first video's question is shown again");
  assert.equal(head().hidden, true, "the other video's position is not drawn on it");
  assert.ok(!bar().className.includes("is-now"));
});

test("the clip form's heading follows the clip's number, and Edit on the clip in edit opens its form", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE");
  for (const [start, end, note] of [["1", "5", "A"], ["10", "15", "B"], ["20", "25", "C"]]) { w.fill(start, end, note); w.api.saveClip(); }
  const c = w.api.state().project.videos[0].clips.find((clip) => clip.note === "C");
  await w.api.editClip(c);
  w.node("clip-note").value = "C changed";
  assert.equal(w.node("editor-title").textContent, "Edit clip 003");
  const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
  const rowButton = (label) => descendants(w.node("clips-body")).find((n) => n.attributes["aria-label"] === label);
  await w.node("tab-clips").fire("click");
  const removed = rowButton("Delete clip 001").click();
  await w.flush(); await w.confirm(true); await removed;
  assert.equal(w.api.state().editingId, c.id, "the edit goes on");
  assert.equal(w.node("clip-note").value, "C changed");
  assert.equal(w.node("current-clip-title").textContent, "Clip 002");
  assert.equal(w.node("editor-title").textContent, "Edit clip 002", "the heading names the clip by its number now");

  assert.deepEqual(shownPanels(w), ["clips"]);
  await rowButton("Edit clip 002").click();
  assert.deepEqual(shownPanels(w), ["clip"], "Edit on the clip that is already being edited opens its form");
  assert.equal(w.document.activeElement, w.node("clip-start"));
  assert.equal(w.node("clip-note").value, "C changed", "without touching the unsaved changes");
});

test("Space on a fold or a button is left to it; elsewhere it plays or pauses", async () => {
  const h = workspace();
  h.api.addVideo("M7lc1UVf-VE"); h.resolveAPI(); await h.flush(); h.instances.at(-1).ready();
  h.instances.at(-1).getPlayerState = () => 2;
  const space = (inside) => {
    let prevented = false;
    h.document.listeners.keydown.forEach((handler) => handler({ key: " ", code: "Space", target: { matches: () => false, closest: (selector) => selector.split(",").includes(inside) ? {} : null }, preventDefault() { prevented = true; } }));
    return prevented;
  };
  assert.equal(space("summary"), false, "a fold opens or closes");
  assert.equal(space("button"), false);
  assert.equal(h.instances.at(-1).played ?? 0, 0);
  assert.equal(space("div"), true);
  assert.equal(h.instances.at(-1).played, 1);
});

test("the question editor is one column: question and options, evidence rows, then the modality labels", async () => {
  const { w, all, q } = await evidenceEditor();
  const fold = () => w.node("qa-editor").querySelector(".qa-modalities");
  assert.deepEqual(w.node("qa-editor").children.slice(0, 3).map((node) => node.className), ["qa-answer-panel", "qa-evidence-editor", "qa-modalities"]);
  assert.equal(fold().open, false, "folded once the rows have filled the labels in");
  assert.equal(fold().querySelector(".qa-modalities-summary").textContent, "Audio: Speech Content");
  const chip = (label) => fold().querySelectorAll(".qa-chip").find((node) => node.textContent === label);
  await fold().children[0].fire("click"); // the summary line
  await chip("Visual").click();
  assert.equal(fold().open, true, "the fold stays open while labels are changed by hand");
  assert.deepEqual(JSON.parse(JSON.stringify(q().required_modalities)), ["audio", "visual"], "a label can be set without an evidence row");
  assert.equal(fold().querySelector(".qa-modalities-summary").textContent, "Audio: Speech Content · Visual");
  assert.ok(all().some((node) => node.attributes["aria-label"] === "Why are these needed? · Optional"));
});

test("a question without evidence rows shows its modality labels open", async () => {
  const w = workspace();
  w.api.addVideo("M7lc1UVf-VE");
  w.fill("10", "40", "clip"); w.api.saveClip();
  await w.node("qa-add").click();
  const fold = w.node("qa-editor").querySelector(".qa-modalities");
  assert.equal(fold.open, true);
  assert.equal(fold.querySelector(".qa-modalities-summary").textContent, "None selected");
  assert.equal(w.node("evidence-timeline").hidden, true);
});

test("Browse restores its files, edits and view from its own keys after a reload", async () => {
  const first = workspace([], { browse: true });
  await first.node("view-browse").fire("click");
  await browseImport(first, fakeFile("example.jsonl", qaExample));
  const choice = first.node("browse-detail").querySelector('[data-key="choice:A"]');
  choice.value = "Le monsieur au manteau gris";
  await choice.fire("change");
  const reloaded = workspace([...first.storage], { browse: true });
  assert.equal(reloaded.document.body.dataset.view, "browse");
  const [dataset] = reloaded.browseAPI.state().datasets;
  assert.equal(dataset.lines[0].data.choices.A, "Le monsieur au manteau gris");
  assert.ok(jsonl.isEdited(dataset.lines[0]));
  assert.equal(jsonl.exportJsonl(dataset).split("\n").slice(1).join("\n"), qaExample.split("\n").slice(1).join("\n"));
  // Annotate opens as usual with its own (empty) project.
  assert.equal(reloaded.api.state().project.videos.length, 0);
});

test("Browse collapses the question list to a rail, steps through the listed questions with the arrows, and remembers the choice", async () => {
  const h = workspace([], { browse: true });
  await h.node("view-browse").fire("click");
  await browseImport(h, fakeFile("example.jsonl", qaExample));
  const detail = (harness = h) => harness.node("browse-detail");
  const shownLine = () => h.browseAPI.state().datasets[0].lines.findIndex((line) => line.data.question_id === detail().querySelector(".browse-detail-title").textContent);
  const position = (harness = h) => detail(harness).querySelector(".browse-step-position");
  const arrows = (harness = h) => detail(harness).querySelectorAll(".browse-step-button");
  assert.equal(h.node("browse-list-body").hidden, false, "the list is open at first");
  assert.equal(h.node("browse-list-toggle").attributes["aria-expanded"], "true");
  // The arrows are there with the list open.
  assert.equal(arrows().length, 2);
  assert.equal(position().textContent, "1 / 4");
  assert.equal(arrows()[0].disabled, true);
  await h.node("browse-list-toggle").fire("click");
  assert.equal(h.node("browse-list-body").hidden, true);
  assert.equal(h.node("browse-list-card").hidden, false, "the rail with the toggle stays");
  assert.equal(h.node("browse-list-toggle").attributes["aria-expanded"], "false");
  assert.ok(h.node("browse-grid").className.includes("list-collapsed"));
  await arrows()[1].fire("click");
  assert.equal(shownLine(), 1);
  assert.equal(position().textContent, "2 / 4");
  await arrows()[1].fire("click"); await arrows()[1].fire("click");
  assert.equal(shownLine(), 3);
  assert.equal(arrows()[1].disabled, true);
  await arrows()[0].fire("click");
  assert.equal(shownLine(), 2);
  // A filter narrows what the arrows step through.
  h.node("browse-search").value = "Demo-001"; await h.node("browse-search").fire("input");
  assert.equal(position().textContent, "1 / 2");
  assert.equal(position().title, "Question 1 of 2 listed (4 in the file)");
  // The choice survives a reload; the data is untouched.
  const reloaded = workspace([...h.storage], { browse: true });
  assert.equal(reloaded.node("browse-list-body").hidden, true);
  assert.equal(jsonl.exportJsonl(reloaded.browseAPI.state().datasets[0]), qaExample);
  await reloaded.node("browse-list-toggle").fire("click");
  assert.equal(reloaded.node("browse-list-body").hidden, false);
  assert.ok(!reloaded.node("browse-grid").className.includes("list-collapsed"));
});

test("Browse choices are text areas that wrap, stay one line of text, and finish on Enter", async () => {
  const h = workspace([], { browse: true });
  await h.node("view-browse").fire("click");
  await browseImport(h, fakeFile("example.jsonl", qaExample));
  const choice = h.node("browse-detail").querySelector('[data-key="choice:A"]');
  assert.equal(choice.tagName, "TEXTAREA");
  assert.equal(choice.rows, 1);
  assert.ok(choice.className.includes("choice-text"));
  let prevented = false; let blurred = false;
  choice.blur = () => { blurred = true; };
  await choice.fire("keydown", { key: "Enter", preventDefault() { prevented = true; } });
  assert.ok(prevented && blurred, "Enter does not add a line break; it leaves the field");
  choice.value = "The man in the grey coat,\n  who sits by the door";
  await choice.fire("change");
  assert.equal(h.browseAPI.state().datasets[0].lines[0].data.choices.A, "The man in the grey coat, who sits by the door");
  assert.equal(choice.value, "The man in the grey coat, who sits by the door");
});

test("Browse edits stay on the shown line when a filter stops matching it, and filters do not reload the player", async () => {
  const h = workspace([], { browse: true });
  await h.node("view-browse").fire("click");
  await browseImport(h, fakeFile("bad.jsonl", qaBad));
  h.node("browse-status").value = "errors";
  await h.node("browse-status").fire("change");
  await h.node("browse-list").querySelector('[data-index="0"]').fire("click");
  // Line 1 only has the duplicate question_id error; fixing it makes the line stop matching "With errors".
  const id = h.node("browse-detail").querySelector('[data-key="question_id"]');
  id.value = "Demo-001_Q9";
  await id.fire("change");
  const question = h.node("browse-detail").querySelector('[data-key="question"]');
  question.value = "Edited after the fix";
  await question.fire("change");
  const lines = JSON.parse(h.storage.get(BROWSE_DATASETS)).datasets[0].lines;
  assert.match(lines[0].c, /"question_id": "Demo-001_Q9".*"question": "Edited after the fix"/);
  assert.equal(lines[2].c, undefined, "the next matching line is untouched");
  assert.ok(h.node("browse-list").querySelector('[data-index="0"]'), "the edited line stays listed while selected");
  h.node("browse-status").value = "";
  await h.node("browse-status").fire("change");
  const frame = h.node("browse-video").querySelector(".browse-stage").children[0];
  h.node("browse-search").value = "Demo";
  await h.node("browse-search").fire("input");
  // Compare identity with ok(): a failing equal() on these DOM doubles would try to print their whole cyclic tree.
  assert.ok(h.node("browse-video").querySelector(".browse-stage").children[0] === frame, "typing a search that still matches keeps the player");
  h.node("browse-search").value = "Demo-003";
  await h.node("browse-search").fire("input");
  assert.equal(h.browseAPI.state().datasets[0].lines[2].data.video_clip_id, "Demo-003");
  assert.match(h.node("browse-detail").textContent, /Line 4 of/, "a search that excludes the selected line moves to the first match");
});

test("Browse keeps warning about QA edits that could not be saved, even after a preference is saved", async () => {
  const h = workspace([], { browse: true });
  await h.node("view-browse").fire("click");
  await browseImport(h, fakeFile("example.jsonl", qaExample));
  const set = h.storage.set.bind(h.storage);
  h.storage.set = (key, value) => { if (key === BROWSE_DATASETS) throw new Error("quota"); return set(key, value); };
  const choice = h.node("browse-detail").querySelector('[data-key="choice:A"]');
  choice.value = "Edited while storage is full";
  await choice.fire("change");
  assert.ok(h.browseAPI.state().datasetsUnsaved, "the failed save is remembered");
  assert.equal(h.browseAPI.state().storageBlocked, false, "this is not the cross-tab lock");
  assert.equal(h.node("browse-storage-warning").hidden, false);
  h.node("browse-hide-answers").checked = true;
  await h.node("browse-hide-answers").fire("change");
  assert.ok(h.storage.get("omnitalk.browse.prefs.v1").includes('"hide_answers":true'), "the preference itself was saved");
  assert.equal(h.node("browse-storage-warning").hidden, false, "saving a preference does not hide the warning");
  assert.ok(h.browseAPI.state().datasetsUnsaved);
  h.storage.set = set;
  const again = h.node("browse-detail").querySelector('[data-key="choice:B"]');
  again.value = "Edited after space came back";
  await again.fire("change");
  assert.equal(h.browseAPI.state().datasetsUnsaved, "", "a later successful save clears it");
  assert.equal(h.node("browse-storage-warning").hidden, true);
  assert.match(JSON.parse(h.storage.get(BROWSE_DATASETS)).datasets[0].lines[0].c, /Edited while storage is full.*Edited after space came back/);
});

test("Browse shows the video again after switching between the field form and the line text", async () => {
  const h = workspace([], { browse: true });
  await h.node("view-browse").fire("click");
  await browseImport(h, fakeFile("example.jsonl", qaExample));
  assert.ok(h.node("browse-video").querySelector(".browse-stage"), "the player is there to begin with");
  const toggle = () => h.node("browse-detail").querySelector(".browse-detail-actions").children.find((node) => /Edit (line text|fields)/.test(node.textContent));
  await toggle().fire("click");
  assert.equal(toggle().textContent, "Edit fields");
  assert.ok(h.node("browse-video").querySelector(".browse-stage"), "the player is rebuilt in line-text mode");
  await toggle().fire("click");
  assert.equal(toggle().textContent, "Edit line text");
  assert.ok(h.node("browse-video").querySelector(".browse-stage"), "and again back in the field form");
});

const evidenceExample = readFileSync(new URL("../examples/omnitalk-evidence-example.jsonl", import.meta.url), "utf8");
const BROWSE_EVIDENCE = "omnitalk.browse.evidence.v1";

test("Browse joins an evidence file to the open QA file, marks and filters questions, and plays a span on YouTube", async () => {
  const h = workspace([], { browse: true });
  h.resolveAPI();
  await h.node("view-browse").fire("click");
  // Both files through Import JSONL: the evidence file is recognised by its shape and not opened as a QA file.
  await browseImport(h, fakeFile("example.jsonl", qaExample), fakeFile("evidence.jsonl", evidenceExample));
  assert.equal(h.browseAPI.state().datasets.length, 1);
  const report = h.node("browse-import-report-text").textContent;
  assert.match(report, /Evidence annotations evidence\.jsonl: 4 lines read · 4 questions · 0 not valid/);
  assert.match(report, /4 of 4 question_ids match example\.jsonl/);
  assert.equal(h.node("browse-evidence-status").textContent, "Evidence: 4 questions · 4 in this file");
  assert.equal(h.node("browse-evidence-clear").hidden, false);
  assert.ok(JSON.parse(h.storage.get(BROWSE_EVIDENCE)).text === evidenceExample, "the file is stored as read");
  const items = h.node("browse-list").querySelectorAll(".browse-item");
  assert.deepEqual(items.map((item) => item.querySelector(".evidence")?.textContent), ["Evidence · 3", "Evidence · 3", "Evidence · 4", "Evidence · 4"]);

  // The first question: rows beside the player in time order, the timeline under it.
  const cards = h.node("browse-evidence").querySelectorAll(".ev-row");
  assert.deepEqual(cards.map((card) => card.dataset.row), ["2", "1", "3"], "rows are sorted by their first span");
  assert.match(cards[0].textContent, /Gaze.*00:06\.000–00:09\.500.*F2\.1Speaker Resolution/);
  assert.doesNotMatch(cards[0].textContent, /00:00:06/, "times under one hour are shown as MM:SS.mmm");
  assert.equal(cards[2].querySelectorAll(".ev-seg").length, 2, "one bar per span");
  assert.equal(h.node("browse-video").querySelectorAll(".evidence-strip").length, 1);
  assert.equal(h.node("browse-video").querySelector(".ev-overview").querySelectorAll(".ev-seg").length, 4);
  // Before each lane, and on each card, the row's number in the file and the code of its modality.
  const strip = h.node("browse-video").querySelector(".evidence-strip");
  const keys = (root) => root.querySelectorAll(".ev-key").map((key) => key.children.map((part) => part.textContent).join(" "));
  assert.deepEqual(keys(strip.querySelector(".ev-gutter")), ["2 GZ", "1 SC", "3 AC"]);
  assert.deepEqual(cards.map((card) => keys(card)[0]), ["2 GZ", "1 SC", "3 AC"]);
  assert.ok(strip.querySelector(".ev-gutter").querySelector(".ev-code").className.includes("visual"));
  assert.deepEqual(strip.querySelectorAll(".ev-lane").map((lane) => lane.style.height), ["14px", "14px", "14px"]);
  // The legend lists only this question's modalities, by group.
  assert.deepEqual(strip.querySelectorAll(".ev-legend-group").map((group) => group.textContent), ["AudioSCSpeech Content", "VisualGZGazeACAction"]);

  // A span plays from start_time + span start (Demo-001 starts at 00:00:10.000).
  const player = h.instances.at(-1);
  player.ready();
  await cards[0].querySelector(".ev-seg").fire("click");
  assert.equal(player.time, 16);
  assert.equal(player.played, 1);
  assert.match(h.node("browse-video").querySelector(".ev-current").textContent, /Row 2 · Gaze · 00:06\.000–00:09\.500/);

  // The evidence filter only appears with an evidence file.
  assert.equal(h.node("browse-evidence-filter").hidden, false);
  h.node("browse-evidence-filter").value = "without";
  await h.node("browse-evidence-filter").fire("change");
  assert.equal(h.node("browse-count").textContent, "0 of 4 questions");
  h.node("browse-evidence-filter").value = "with";
  await h.node("browse-evidence-filter").fire("change");
  assert.equal(h.node("browse-count").textContent, "4 questions");

  // After a reload the evidence is still there.
  const reloaded = workspace([...h.storage], { browse: true });
  assert.equal(reloaded.node("browse-evidence-status").textContent, "Evidence: 4 questions · 4 in this file");
  assert.equal(reloaded.node("browse-evidence").querySelectorAll(".ev-row").length, 3);

  // Clear removes it from storage and from the page.
  const clearing = h.node("browse-evidence-clear").fire("click");
  await h.flush();
  await h.node("browse-confirm-accept").fire("click");
  await clearing;
  assert.equal(h.node("browse-evidence-status").textContent, "No evidence file");
  assert.equal(JSON.parse(h.storage.get(BROWSE_EVIDENCE)).text, "");
  assert.equal(h.node("browse-evidence").children.length, 0);
  assert.equal(h.node("browse-evidence-filter").hidden, true);
});

test("?functions=off leaves function chips and function warnings out of Browse", async () => {
  const withBadName = evidenceExample.replace("F2.1 Speaker Resolution", "F2.1 Who speaks");
  for (const [search, chips, warned] of [["", true, true], ["?view=browse&functions=off", false, false]]) {
    const h = workspace([], { browse: true, search });
    await h.node("view-browse").fire("click");
    await browseImport(h, fakeFile("example.jsonl", qaExample), fakeFile("evidence.jsonl", withBadName));
    const panel = h.node("browse-evidence");
    assert.equal(panel.querySelectorAll(".ev-row").length, 3, "the rows are shown either way");
    assert.equal(panel.querySelectorAll(".ev-fn").length > 0, chips, search);
    assert.equal(/F2\.1 is “Speaker Resolution”/.test(panel.textContent), warned, search);
    assert.equal(/problem.* in the rows of/.test(h.node("browse-import-report-text").textContent), warned, search);
    const importButton = h.node("browse-evidence-import");
    assert.equal(/function codes/.test(importButton.title ?? importButton.attributes.title), chips, search);
  }
});

test("?ids=off shows neutral labels in place of IDs and file names, and edits still reach the real line", async () => {
  const h = workspace([], { browse: true, search: "?view=browse&ids=off" });
  h.resolveAPI();
  await h.node("view-browse").fire("click");
  // The second line repeats the first question_id, so the file also has a problem whose message quotes an ID.
  const lines = qaExample.split("\n");
  const repeated = [lines[0], lines[1].replace("Demo-001_Q2", "Demo-001_Q1"), ...lines.slice(2)].join("\n");
  await browseImport(h, fakeFile("example.jsonl", repeated), fakeFile("evidence.jsonl", evidenceExample));
  const items = h.node("browse-list").querySelectorAll(".browse-item");
  assert.deepEqual(items.map((item) => item.querySelector(".browse-item-title").textContent), ["Clip 1 · Q1", "Clip 1 · Q2", "Clip 2 · Q1", "Clip 3 · Q1"]);
  assert.equal(h.node("browse-detail").querySelector(".browse-detail-title").textContent, "Clip 1 · Q1");
  assert.match(h.node("browse-detail").textContent, /Line 1 of QA file 1/);
  assert.equal(h.node("browse-dataset").children[0].textContent, "QA file 1 · 4 lines");
  assert.equal(h.node("browse-detail").querySelector('[data-key="video_clip_id"]'), null, "the ID fields are not shown");
  assert.equal(h.node("browse-detail").querySelector('[data-key="question_id"]'), null);
  assert.ok(h.node("browse-detail").querySelector('[data-key="url"]'), "the other fields are");
  const descendants = (node) => [node, ...node.children.flatMap(descendants)];
  const shown = ["browse-detail", "browse-list", "browse-dataset", "browse-import-report-text", "browse-evidence-status", "browse-drive-status", "browse-local-status", "browse-summary"]
    .flatMap((id) => descendants(h.node(id))).filter((node) => !node.dataset.key)
    .flatMap((node) => [node._text, node.title, node.attributes.title, node.attributes["aria-label"]]).filter((text) => typeof text === "string").join("\n");
  assert.doesNotMatch(shown, /Demo-0|example\.jsonl|evidence\.jsonl/, "no ID or file name anywhere on the page");
  assert.ok(!descendants(h.node("browse-detail")).some((node) => node.tagName === "BUTTON" && node.textContent === "Edit line text"));
  assert.match(h.node("browse-import-report-text").textContent, /^Import finished\. The report names files and IDs/);
  assert.match(h.node("browse-detail").textContent, /question_id is non-empty and unique in the file\. \(rule question_id\)/);
  assert.equal(h.node("browse-evidence").querySelectorAll(".ev-row").length, 3, "evidence still joins by the real question_id");
  // An edit changes the real line and nothing else; the labels are never written.
  const choice = h.node("browse-detail").querySelector('[data-key="choice:A"]');
  choice.value = "The man in the green coat";
  await choice.fire("change");
  const [dataset] = h.browseAPI.state().datasets;
  assert.equal(dataset.lines[0].data.question_id, "Demo-001_Q1");
  assert.equal(dataset.lines[0].data.video_clip_id, "Demo-001");
  assert.equal(jsonl.exportJsonl(dataset).split("\n").slice(1).join("\n"), repeated.split("\n").slice(1).join("\n"));
  assert.doesNotMatch(jsonl.exportJsonl(dataset), /Clip 1/);
  // The search box still works on the real IDs.
  h.node("browse-search").value = "Demo-003"; await h.node("browse-search").fire("input");
  assert.deepEqual(h.node("browse-list").querySelectorAll(".browse-item-title").map((node) => node.textContent), ["Clip 3 · Q1"]);
});

test("Browse reports evidence ids that do not match, names near misses, and shows rows only on the Drive source", async () => {
  const h = workspace([], { browse: true });
  await h.node("view-browse").fire("click");
  await browseImport(h, fakeFile("example.jsonl", qaExample));
  const odd = [
    JSON.stringify({ question_id: "Demo_001_Q1", question: "", evidence_annotations: [] }),
    JSON.stringify({ question_id: "Demo-001_Q1", question: "", evidence_annotations: [{ modality: "Telepathy", evidence_description: "x", evidence_spans: [{ start: "00:00:30.000", end: "00:00:40.000" }] }] }),
    "not json",
  ].join("\n");
  h.node("browse-evidence-file").files = [fakeFile("template.jsonl", odd)];
  await h.node("browse-evidence-file").fire("change");
  await h.flush();
  const report = h.node("browse-import-report-text").textContent;
  assert.match(report, /3 lines read · 2 questions · 1 not valid: line 3 \(not valid JSON/);
  assert.match(report, /1 of 2 question_ids match example\.jsonl/);
  assert.match(report, /Not in example\.jsonl: Demo_001_Q1\./);
  assert.match(report, /Demo_001_Q1 ≈ Demo-001_Q1/);
  assert.match(report, /1 span reaches past the clip end: Demo-001_Q1 row 1/);
  const card = h.node("browse-evidence").querySelector(".ev-row");
  assert.ok(card.querySelector(".ev-mod").className.includes("other"), "an unknown modality is shown neutrally");
  assert.equal(card.querySelector(".ev-code"), null, "and gets no code");
  assert.deepEqual(h.node("browse-video").querySelectorAll(".ev-legend-group").map((group) => group.textContent), ["Unknown modality name"]);
  assert.ok(card.querySelector(".ev-seg").className.includes("outside"));
  assert.match(card.textContent, /Outside clip/);
  assert.match(h.node("browse-evidence").textContent, /Row 1: unknown modality “Telepathy”/);

  // A QA file given to the evidence button is refused without replacing the evidence.
  h.node("browse-evidence-file").files = [fakeFile("qa-again.jsonl", qaExample)];
  await h.node("browse-evidence-file").fire("change");
  await h.flush();
  assert.match(h.node("browse-import-report-text").textContent, /not an evidence annotation file/);
  assert.equal(JSON.parse(h.storage.get(BROWSE_EVIDENCE)).name, "template.jsonl");

  // On Drive the bars stay, without playback, and one click switches to YouTube.
  h.node("browse-drive-file").files = [fakeFile("drive.json", JSON.stringify({ "Demo-001": "1AbCdEfGhIjKlMnOpQrStUvWxYz012345" }))];
  await h.node("browse-drive-file").fire("change");
  await h.flush();
  const note = h.node("browse-video").querySelector(".ev-needs-player");
  assert.match(note.textContent, /span playback needs the YouTube or local source/);
  assert.ok(h.node("browse-evidence").querySelector(".ev-track").className.includes("is-static"));
  await note.querySelector(".button").fire("click");
  assert.ok(h.node("browse-video").querySelector(".browse-stage").children[0].src.startsWith("https://www.youtube.com/embed/"));
  assert.equal(h.node("browse-video").querySelector(".ev-needs-player"), null);
  assert.ok(h.node("browse-video").querySelector(".ev-controls"));
});

test("the style sheets set no text below 11 px, and the page carries no slogans", () => {
  for (const name of ["styles.css", "browse.css", "downloads.css"]) {
    const css = readFileSync(new URL(`../src/annotation_toolkit/static/${name}`, import.meta.url), "utf8");
    const sizes = [...css.matchAll(/font(?:-size)?:[^;}]*?(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1]));
    assert.ok(sizes.length > 0 && Math.min(...sizes) >= 11, `${name}: smallest font size is ${Math.min(...sizes)}px`);
  }
  assert.doesNotMatch(html, /class="eyebrow"|section-kicker|heading-dot|brand-period/);
  assert.equal((html.match(/<h1\b/g) || []).length, 2, "each view keeps one heading");
});
