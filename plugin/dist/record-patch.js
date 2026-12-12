// plugin/src/ui/client/record-patch.js
function fieldValue(type, field) {
  if (type === "bool") return field.checked;
  const text = field.value.trim();
  if (type === "words") return text.split(/[\s,]+/).filter(Boolean);
  if (type === "lines")
    return text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (type === "command") return text ? fieldValue("lines", { value: text }) : null;
  if (!text) return void 0;
  if (type === "int") return Number(text);
  if (type === "json") return JSON.parse(text);
  return text;
}
function put(value, path, next) {
  const keys = path.split(".");
  const last = keys.pop();
  const trail = [];
  let at = value;
  for (const key of keys) {
    if (typeof at[key] !== "object" || at[key] === null || Array.isArray(at[key])) at[key] = {};
    trail.push([at, key]);
    at = at[key];
  }
  if (next === void 0) delete at[last];
  else at[last] = next;
  for (const [parent, key] of trail.reverse()) if (!Object.keys(parent[key]).length) delete parent[key];
}
function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function keyed(old = [], now = [], change) {
  const out = {};
  const prior = new Map(old.map((item) => [item.id, item]));
  for (const item of now) {
    if (!item.id) throw Error("Give each new item an ID.");
    if (item.id in out) throw Error(`The ID ${item.id} is used twice.`);
    const was = prior.get(item.id);
    if (was && same(was, item)) continue;
    const fields = change(was, item);
    if (Object.keys(fields).length) out[item.id] = fields;
  }
  for (const id of prior.keys()) if (!now.some((item) => item.id === id)) out[id] = null;
  return Object.keys(out).length ? out : void 0;
}
function order(old = [], now = []) {
  const ids = now.map((item) => item.id);
  return same(
    old.map((item) => item.id),
    ids
  ) ? void 0 : ids;
}
function changed(was = {}, item, keys, clearable = []) {
  const out = {};
  for (const key of keys) {
    if (key in item) {
      if (!same(was[key], item[key])) out[key] = item[key];
    } else if (key in was && clearable.includes(key)) out[key] = null;
  }
  return out;
}
function objectPatch(old, now) {
  const out = {};
  for (const key of /* @__PURE__ */ new Set([...Object.keys(old), ...Object.keys(now)]))
    if (!same(old[key], now[key])) out[key] = now[key] ?? null;
  return Object.keys(out).length ? out : null;
}
var assertionKeys = ["check", "checkKind", "observe", "expected", "request", "observeFrom"];
var clearableAssertionKeys = ["observe", "expected", "request", "observeFrom"];
var stepKeys = ["body", "target", "instance", "accountRole"];
var testKeys = ["title", "requirementIds", "capability", "operations", "dependsOn", "metadata", "body"];
function assertionChange(was, assertion) {
  return changed(was, assertion, assertionKeys, clearableAssertionKeys);
}
function assertionChanges(was = [], now = []) {
  if (was.length && !now.length) return null;
  return keyed(was, now, assertionChange);
}
function stepChange(was, step) {
  const out = changed(was, step, stepKeys, ["target", "instance", "accountRole"]);
  const assertions = assertionChanges(was?.assertions, step.assertions);
  if (assertions !== void 0) out.assertions = assertions;
  const assertionsOrder = order(was?.assertions, step.assertions);
  if (assertionsOrder?.length) out.assertionsOrder = assertionsOrder;
  return out;
}
function testChange(was, test) {
  const out = changed(was, test, testKeys);
  const steps = keyed(was?.steps, test.steps, stepChange);
  if (steps) out.steps = steps;
  const stepsOrder = order(was?.steps, test.steps);
  if (stepsOrder?.length) out.stepsOrder = stepsOrder;
  const assertions = keyed(was?.assertions, test.assertions, assertionChange);
  if (assertions) out.assertions = assertions;
  const assertionsOrder = order(was?.assertions, test.assertions);
  if (assertionsOrder?.length) out.assertionsOrder = assertionsOrder;
  return out;
}
function planPatch(old, now) {
  const patch = {};
  const request = {};
  for (const key of /* @__PURE__ */ new Set([...Object.keys(old.request ?? {}), ...Object.keys(now.request ?? {})]))
    if (!same(old.request?.[key], now.request?.[key])) request[key] = now.request?.[key] ?? null;
  if (!same(old.references ?? [], now.references ?? [])) request.references = now.references ?? [];
  if (Object.keys(request).length) patch.request = request;
  if (now.target && now.target !== old.target) patch.target = now.target;
  const requirements = keyed(
    old.requirements,
    now.requirements,
    (was, item) => changed(was, item, ["text", "source", "area", "metadata"])
  );
  const gaps = keyed(
    old.gaps,
    now.gaps,
    (was, item) => changed(was, item, ["severity", "requirementIds", "testIds", "question", "consequence"])
  );
  const tests = keyed(old.tests, now.tests, testChange);
  if (requirements) patch.requirements = requirements;
  if (gaps) patch.gaps = gaps;
  if (tests) patch.tests = tests;
  for (const [list, key] of [
    ["requirements", "requirementsOrder"],
    ["tests", "testsOrder"],
    ["gaps", "gapsOrder"]
  ]) {
    const ids = order(old[list], now[list]);
    if (ids) patch[key] = ids;
  }
  return Object.keys(patch).length ? { patch } : null;
}
var builders = {
  plan: planPatch,
  references: (old, now) => same(old, now) ? null : { patch: { request: { references: now.references } } },
  target: (old, now) => {
    if (now.reset && !now.reset.owner) delete now.reset;
    const profile = objectPatch(old, now);
    return profile && { profile };
  },
  instance: (old, now) => {
    const instance = objectPatch(old, now);
    return instance && { instance };
  },
  resource: (old, now) => {
    const resource = objectPatch(old, now);
    return resource && { resource };
  }
};
function replyNotes(reply) {
  const data = reply.data ?? {};
  const notes = [...data.warnings ?? [], ...(reply.reasons ?? []).map((reason) => reason.replace(/^warning: /, ""))];
  const links = [];
  if (data.invalidated?.approval)
    notes.push(`The approval of ${data.invalidated.approval} does not carry over. The new revision needs approval.`);
  if (data.invalidated?.decisions?.length)
    notes.push(`The edit reopened the decisions ${data.invalidated.decisions.join(", ")}.`);
  if (data.removed?.length) notes.push(`Removed ${data.removed.join(", ")}.`);
  for (const gap of data.closedGaps ?? []) notes.push(`${gap.gapId}: ${gap.reason}`);
  if (data.pinned?.runs?.length) {
    notes.push("A run in progress keeps the record that it started with.");
    for (const runId of data.pinned.runs) links.push({ label: `Run ${runId} in progress`, href: `/runs/${runId}` });
  }
  if (data.pinned?.leases?.length)
    notes.push(`${data.pinned.leases.length} granted lease(s) keep the record that they started with.`);
  return { notes, links };
}
export {
  builders,
  fieldValue,
  put,
  replyNotes
};
