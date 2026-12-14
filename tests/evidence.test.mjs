import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as e from "../src/annotation_toolkit/static/evidence.js";
import * as j from "../src/annotation_toolkit/static/jsonl.js";
import { CUE_HELP, MODALITIES } from "../src/annotation_toolkit/static/core.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const example = read("../examples/omnitalk-evidence-example.jsonl");
const qa = j.parseJsonl(read("../examples/omnitalk-qa-example.jsonl")).lines;
const line = (value) => JSON.stringify(value);

test("the example evidence file reads without problems and matches every question in the QA example", () => {
  const parsed = e.parseEvidenceJsonl(example);
  assert.equal(parsed.read, 4);
  assert.deepEqual(parsed.invalid, []);
  assert.deepEqual(parsed.duplicates, []);
  assert.deepEqual(parsed.records.flatMap((record) => record.problems), []);
  const join = e.joinEvidence(parsed, qa);
  assert.deepEqual(join.matched, ["Demo-001_Q1", "Demo-001_Q2", "Demo-002_Q1", "Demo-003_Q1"]);
  assert.deepEqual(join.unmatched, []);
  assert.deepEqual(e.spansOutsideClips(parsed, qa), [], "the example's spans lie inside their clips");
  assert.ok(e.looksLikeEvidence(example));
  assert.ok(!e.looksLikeEvidence(read("../examples/omnitalk-qa-example.jsonl")), "a QA file is not taken for evidence");
});

test("rows are sorted by their earliest span and keep modality group, help and function names", () => {
  const record = e.parseEvidenceJsonl(line({ question_id: "X_Q1", question: "", evidence_annotations: [
    { modality: "Action", evidence_description: "late", evidence_spans: [{ start: "00:00:09.000", end: "00:00:10.000" }], functions: ["F5.1 Enact or Advance an Activity"] },
    { modality: "Speech Content", evidence_description: "early", evidence_spans: [{ start: "00:00:07.000", end: "00:00:08.000" }, { start: "00:00:01.500", end: "00:00:02.000" }] },
    { modality: "gaze", evidence_description: "no spans", evidence_spans: [], functions: ["F2.1"] },
    { modality: "Written language", evidence_description: "sign", evidence_spans: [{ start: "00:00:01.500", end: "00:00:01.900" }], functions: ["F3.3 Establish Information Source"] },
  ] })).records[0];
  assert.deepEqual(record.rows.map((row) => row.description), ["sign", "early", "late", "no spans"]);
  const [sign, speech, action, gaze] = record.rows;
  assert.equal(speech.modality.group, "audio");
  assert.equal(speech.modality.help, CUE_HELP.speech_content);
  assert.equal(sign.modality.group, "visual", "Written language is a visual signal in the evidence export");
  assert.equal(gaze.modality.name, "Gaze", "names are matched without regard to case");
  assert.deepEqual(action.functions[0], { code: "F5.1", name: "Enact or Advance an Activity", written: "F5.1 Enact or Advance an Activity", known: true, nameMatches: true });
  assert.equal(gaze.functions[0].name, "Speaker Resolution", "a bare code gets its name from the table");
  assert.deepEqual(record.problems, ["row 3 has no evidence_spans."]);
});

test("odd rows are reported as problems and rendered neutrally, never thrown", () => {
  const parsed = e.parseEvidenceJsonl([
    line({ question_id: "Y_Q1", evidence_annotations: [
      { modality: "Telepathy", evidence_description: "x", evidence_spans: [{ start: "00:00:01.000", end: "00:00:02.000" }], functions: ["F9.9 Read Minds", "Points at the cup"] },
      { modality: "Action", evidence_description: "", evidence_spans: [{ start: "0:01", end: "00:00:02.000" }, { start: "00:00:05.000", end: "00:00:04.000" }, "00:00:06.000", { start: "00:00:07.000", end: "00:00:07.000" }] },
      "not a row",
      { modality: "Speech Content", evidence_description: "y", evidence_spans: [{ start: "00:00:01.000", end: "00:00:02.000" }], functions: ["F1.1 Identify Human Referent"] },
      { modality: "Gaze", evidence_description: "z", evidence_spans: [{ start: "00:00:01.000", end: "00:00:02.000" }], functions: "F2.1" },
      { modality: "Gaze", evidence_description: "z", evidence_spans: [{ start: "00:00:01.000", end: "00:00:02.000" }], functions: ["F2.1 Who speaks"] },
    ] }),
  ].join("\n"));
  const [record] = parsed.records;
  assert.equal(record.rows.length, 6);
  // Problems about function labels are also listed apart, so a page that hides the labels can hide them.
  assert.equal(record.functionProblems.length, 5);
  assert.ok(record.functionProblems.every((message) => record.problems.includes(message) && /function/i.test(message)));
  assert.ok(record.problems.filter((message) => !record.functionProblems.includes(message)).every((message) => !/function/i.test(message)));
  const telepathy = record.rows.find((row) => row.description === "x");
  assert.deepEqual([telepathy.modality.known, telepathy.modality.group, telepathy.modality.name], [false, null, "Telepathy"]);
  assert.deepEqual(telepathy.functions.map((item) => [item.code, item.name, item.known]), [["F9.9", "Read Minds", false], [null, "", false]]);
  const action = record.rows.find((row) => row.modality.name === "Action");
  assert.deepEqual(action.spans, [{ startMs: 7000, endMs: 7000 }], "only readable, ordered spans are kept");
  for (const pattern of [/unknown modality “Telepathy”/, /unknown function code F9\.9/, /“Points at the cup” has no code/, /row 2 has no evidence_description/,
    /row 2 span 1: start and end must be HH:MM:SS\.mmm/, /row 2 span 2 ends before it starts/, /row 2 span 3: start and end/, /row 2 span 4 has no length/,
    /row 3 is not an object/, /row 4 is Speech Content but has functions/, /row 5: functions is not a list/, /“F2\.1 Who speaks”; F2\.1 is “Speaker Resolution”/]) {
    assert.ok(record.problems.some((text) => pattern.test(text)), pattern);
  }
});

test("lines that are not records are counted as invalid; duplicate ids keep the first line", () => {
  const parsed = e.parseEvidenceJsonl(["﻿" + line({ question_id: "A_Q1", evidence_annotations: [] }), "", "{oops", "[1]", line({ question: "no id", evidence_annotations: [] }),
    line({ question_id: "B_Q1", evidence_annotations: {} }), line({ question_id: "A_Q1", evidence_annotations: [{ modality: "Gaze" }] })].join("\r\n"));
  assert.equal(parsed.read, 6, "blank lines are not counted");
  assert.deepEqual(parsed.invalid.map((item) => [item.number, item.error.replace(/ \(.*/, "")]), [[3, "not valid JSON"], [4, "not a JSON object"], [5, "no question_id"], [6, "evidence_annotations is not a list"]]);
  assert.deepEqual(parsed.duplicates, [{ number: 7, question_id: "A_Q1", first: 1 }]);
  assert.equal(parsed.byId.get("A_Q1").rows.length, 0);
});

test("ids are joined exactly; a near miss is named but not rewritten", () => {
  const parsed = e.parseEvidenceJsonl([line({ question_id: "Demo_001_Q1", evidence_annotations: [] }), line({ question_id: "Demo-002_Q1", evidence_annotations: [] }), line({ question_id: "Other_Q1", evidence_annotations: [] })].join("\n"));
  const join = e.joinEvidence(parsed, qa);
  assert.deepEqual(join.matched, ["Demo-002_Q1"]);
  assert.deepEqual(join.unmatched, [{ question_id: "Demo_001_Q1", similar: "Demo-001_Q1" }, { question_id: "Other_Q1", similar: null }]);
  assert.equal(join.qaQuestions, 4);
});

test("clip time converts to original time, and spans past the clip end are outside it to the millisecond", () => {
  const data = qa.find((item) => item.data.question_id === "Demo-002_Q1").data; // 00:01:05.250 to 00:01:31.550
  const length = e.clipLengthMs(data);
  assert.equal(length, 26300);
  assert.equal(e.toOriginalMs(j.parseClock(data.start_time), e.parseSpanTime("00:00:05.000")), 70250);
  assert.equal(e.clipLengthMs({ duration: 12.5 }), 12500, "duration is used when the times are unusable");
  assert.equal(e.clipLengthMs({}), null);
  assert.equal(e.spanOutside({ startMs: 25000, endMs: 26300 }, length), false);
  assert.equal(e.spanOutside({ startMs: 25000, endMs: 26301 }, length), true);
  assert.equal(e.spanOutside({ startMs: 25000, endMs: 99999 }, null), false, "no length, no judgement");
  assert.deepEqual(e.placeSpan({ startMs: 0, endMs: 13150 }, length), { left: 0, width: 50 });
  assert.deepEqual(e.placeSpan({ startMs: 20000, endMs: 40000 }, 26300).left + e.placeSpan({ startMs: 20000, endMs: 40000 }, 26300).width, 100, "the part past the clip is cut off");
  assert.equal(e.placeSpan({ startMs: 26300, endMs: 26300 }, 26300).width, 0.6, "a span at the very end stays visible");
  assert.deepEqual(e.playRange({ startMs: 25000, endMs: 26900 }, length), { start: 25, end: 26.3 }, "playback stops at the clip end");
  assert.deepEqual(e.playRange({ startMs: 4000, endMs: 4000 }, length), { start: 4, end: 5 }, "a span without length plays one second");
  assert.deepEqual(e.playRange({ startMs: 26000, endMs: 26000 }, length), { start: 26, end: 26.3 }, "the one second does not run past the clip end");
  assert.equal(e.playRange({ startMs: 26300, endMs: 28000 }, length), null, "a span that starts at the clip end has nothing to play");
  assert.equal(e.playRange({ startMs: 30000, endMs: 32000 }, length), null, "nor one that starts after it");
  assert.deepEqual(e.playRange({ startMs: 30000, endMs: 32000 }, null), { start: 30, end: 32 }, "without a clip length the span plays as written");
  const record = e.parseEvidenceJsonl(line({ question_id: "Z_Q1", evidence_annotations: [{ modality: "Gaze", evidence_description: "d", evidence_spans: [{ start: "00:00:03.000", end: "00:00:07.250" }] }] })).records[0];
  assert.equal(e.timelineScaleMs(record, null), 7250);
  assert.equal(e.timelineScaleMs(record, 26300), 26300);
  const outside = e.parseEvidenceJsonl(line({ question_id: "Demo-002_Q1", evidence_annotations: [{ modality: "Gaze", evidence_description: "d", evidence_spans: [{ start: "00:00:26.000", end: "00:00:26.338" }] }] }));
  assert.deepEqual(e.spansOutsideClips(outside, qa), [{ question_id: "Demo-002_Q1", row: 1, span: { startMs: 26000, endMs: 26338 } }]);
});

test("the modality table maps every Doc name to an Annotate cue, and EVIDENCE_FORMAT.md lists the tables", () => {
  const cues = Object.values(MODALITIES).flatMap((group) => Object.keys(group.cues));
  assert.equal(e.EVIDENCE_MODALITIES.length, 14);
  for (const item of e.EVIDENCE_MODALITIES) {
    assert.ok(cues.includes(item.cue), item.name);
    assert.ok(["audio", "visual"].includes(item.group), item.name);
  }
  assert.equal(new Set(e.EVIDENCE_MODALITIES.map((item) => item.cue)).size, 14);
  assert.equal(Object.keys(e.FUNCTION_NAMES).length, 33);
  const doc = read("../EVIDENCE_FORMAT.md");
  for (const item of e.EVIDENCE_MODALITIES) assert.ok(doc.includes(`| ${item.name} | ${item.code} | ${e.GROUP_LABELS[item.group]} | \`${item.cue}\` | ${(item.aliases ?? []).join(", ")}${item.aliases ? " " : ""}|`), item.name);
  for (const item of e.COMBINED_MODALITIES) assert.ok(doc.includes(`| ${item.name} | ${item.code} | ${e.GROUP_LABELS[item.group]} | ${item.cues.map((cue) => e.EVIDENCE_MODALITIES.find((entry) => entry.cue === cue).name).join(", ")} |`), item.name);
  const codes = [...e.EVIDENCE_MODALITIES, ...e.COMBINED_MODALITIES].map((item) => item.code);
  assert.equal(new Set(codes).size, codes.length, "every code names one entry");
  assert.ok(codes.every((code) => /^[A-Z]{2}$/.test(code)));
  for (const [code, name] of Object.entries(e.FUNCTION_NAMES)) assert.ok(doc.includes(`| ${code} | ${name} |`), code);
  assert.ok(doc.includes(example.split("\n")[0]), "the documented example is the sample file's first line");
});

test("other spellings of a modality are read as its entry; Action & Event is known without becoming a fifteenth entry", () => {
  const info = (name) => { const { name: entry, written, code, group, known } = e.modalityInfo(name); return [entry, written, code, group, known]; };
  assert.deepEqual(info("Prosody"), ["Prosody", "Prosody", "PR", "audio", true]);
  assert.deepEqual(info("Prosodic & Paralinguistic Cues"), ["Prosody", "Prosodic & Paralinguistic Cues", "PR", "audio", true]);
  assert.deepEqual(info("(Non-Verbal) Vocalization"), ["Vocalization", "(Non-Verbal) Vocalization", "VO", "audio", true]);
  assert.deepEqual(info(" gesture "), ["Body Gesture", "gesture", "BG", "visual", true]);
  assert.deepEqual(info("Written language"), ["Written Language", "Written language", "WL", "visual", true]);
  assert.deepEqual(info("Action"), ["Action", "Action", "AC", "visual", true]);
  assert.deepEqual(info("Event"), ["Event", "Event", "EV", "visual", true]);
  assert.deepEqual(info("Action & Event"), ["Action & Event", "Action & Event", "AE", "visual", true]);
  assert.match(e.modalityInfo("Action & Event").help, /activity or behavior.*occurrence or change/);
  assert.deepEqual(info("Telepathy"), ["Telepathy", "Telepathy", null, null, false]);
  const record = e.parseEvidenceJsonl(line({ question_id: "A_Q1", evidence_annotations: ["Prosody", "Vocalization", "Gesture", "Action & Event"].map((modality) => ({ modality, evidence_description: "d", evidence_spans: [{ start: "00:00:01.000", end: "00:00:02.000" }] })) })).records[0];
  assert.deepEqual(record.problems, [], "none of these names is reported as unknown");
});

test("a seek back to a short span's start is not taken as arrived while the player still reports the old end", () => {
  const replay = { target: 4, stopAt: 4.2, before: 4.2 };
  assert.equal(e.seekLanded({ ...replay, now: 4.2, waitedMs: 50 }), false, "the old end point just after the seek");
  assert.equal(e.seekLanded({ ...replay, now: 4.2, waitedMs: 900 }), false, "and for as long as the reading has not moved");
  assert.equal(e.seekLanded({ ...replay, now: 4.26, waitedMs: 100 }), false, "a player still running on from the old place");
  assert.equal(e.seekLanded({ ...replay, now: 4.02, waitedMs: 50 }), true, "a reading inside the span");
  assert.equal(e.seekLanded({ ...replay, now: 4.23, waitedMs: 400 }), true, "a new reading past the end after 300 ms: the span was missed and is stopped");
  assert.equal(e.seekLanded({ ...replay, now: 4.2, waitedMs: 2001 }), true, "nothing is waited for longer than 2 s");
  assert.equal(e.seekLanded({ now: 9.5, target: 4, stopAt: 4.2, before: 9.5, waitedMs: 100 }), false, "far from the target");
  assert.equal(e.seekLanded({ now: 4.2, target: 4.2, stopAt: null, before: 4.21, waitedMs: 50 }), true, "the seek to the end after a stop");
  assert.equal(e.seekLanded({ now: 12.1, target: 12, waitedMs: 50 }), true, "a seek without a stop");
});
