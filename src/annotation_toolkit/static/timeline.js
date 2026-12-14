/**
 * Evidence timeline drawing, shared by the Browse and Annotate views: the key before a lane (row number and modality
 * code), the legend, a time track with a playhead, a bar for one span, and the lanes. A view passes in its rows and
 * what a click does; nothing here reads a file, a project or a player. The styles are the .ev-* rules in browse.css.
 */
function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** The row's number and the two-letter code of its modality: the same pair before a lane and on the row itself. */
export function evidenceKey({ number, code = "", group = "other", name = "", numberTitle = "" }) {
  const key = el("span", "ev-key");
  const numberNode = el("span", "ev-num mono", String(number));
  if (numberTitle) numberNode.title = numberTitle;
  key.append(numberNode);
  if (code) key.append(el("span", `ev-code mono ${group}`, code));
  key.setAttribute("aria-label", `Row ${number}, ${name}`);
  return key;
}

/** Only the modalities of these rows, by group, each with the code its lanes carry. Rows: { code, group, name, known }. */
export function evidenceLegend(rows, groupLabels, unknownLabel = "Unknown modality name") {
  const legend = el("div", "ev-legend");
  for (const group of Object.keys(groupLabels)) {
    const used = new Map();
    for (const row of rows) if (row.group === group && row.code) used.set(row.code, row.name);
    if (!used.size) continue;
    const line = el("div", `ev-legend-group ${group}`);
    line.append(el("span", "ev-legend-swatch"), el("span", "ev-legend-name", groupLabels[group]));
    for (const [code, name] of used) {
      const item = el("span", "ev-legend-item");
      item.append(el("span", `ev-code mono ${group}`, code), el("span", "", name));
      line.append(item);
    }
    legend.append(line);
  }
  if (rows.some((row) => !row.known)) {
    const line = el("div", "ev-legend-group other");
    line.append(el("span", "ev-legend-swatch"), el("span", "ev-legend-name", unknownLabel));
    legend.append(line);
  }
  return legend;
}

/** A track over the clip. A click on it calls onSeek with the clicked position as a fraction of its width. */
export function timeTrack({ className, label, playable = true, onSeek = null }) {
  const node = el("div", `ev-track ${className}${playable ? "" : " is-static"}`);
  node.setAttribute("aria-label", label);
  node.addEventListener("click", (event) => {
    if (!playable) return;
    const box = node.getBoundingClientRect();
    if (box.width > 0) onSeek?.(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
  });
  const head = el("span", "ev-playhead");
  head.hidden = true;
  return { node, head };
}

/** One span as a bar on a track. place: { left, width } in percent of the track. */
export function spanBar({ group = "other", outside = false, place, title = "", label = "", focusable = true, onClick }) {
  const node = el("button", `ev-seg ${group}${outside ? " outside" : ""}`);
  node.type = "button";
  node.addEventListener("click", (event) => { event?.stopPropagation?.(); onClick?.(event); });
  node.style.left = `${place.left}%`;
  node.style.width = `${place.width}%`;
  if (title) node.title = title;
  if (label) node.setAttribute("aria-label", label);
  if (!focusable) node.tabIndex = -1;
  return node;
}

/**
 * One lane per row on the overview track, and before each lane its key. More than 12 rows get slightly lower lanes.
 * key(row, index) returns the key node, bars(row, index) the row's bars.
 */
export function evidenceLanes({ rows, overview, key, bars }) {
  const dense = rows.length > 12;
  const laneHeight = dense ? 12 : 14;
  const gutter = el("div", "ev-gutter");
  const lanes = el("div", `ev-lanes${dense ? " is-dense" : ""}`);
  rows.forEach((row, index) => {
    const lane = el("div", "ev-lane");
    lane.style.height = `${laneHeight}px`;
    lane.append(...bars(row, index));
    overview.node.append(lane);
    const keyNode = key(row, index);
    keyNode.style.height = `${laneHeight}px`;
    gutter.append(keyNode);
  });
  overview.node.append(overview.head);
  lanes.append(gutter, overview.node);
  return lanes;
}
