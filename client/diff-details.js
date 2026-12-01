// ─── Field-level change details ───────────────────────────────────────────────
// bpmn-js-differ only reports changes of direct attributes of an element and
// reports them with swapped old/new values; changes inside child objects
// (documentation text, extensionElements such as zeebe:taskDefinition or
// zeebe:ioMapping, condition expressions) are not reported at all.
// This module therefore compares the two bpmn-moddle elements itself and
// returns one row per changed field.
//
// This file has no DOM access, so the comparison logic stays testable.

/**
 * @typedef {{ label: string, kind: 'added'|'removed'|'changed', before: string|null, after: string|null }} FieldChange
 */

/** Properties that are listed as their own change entry or derived from other data. */
const SKIP_PROPS = new Set([
    'id', 'di', 'incoming', 'outgoing', 'flowElements', 'artifacts', 'laneSets',
    'rootElements', 'diagrams', 'extensionDefinitions', 'categoryValue'
]);

/** Properties whose objects are references to other elements: compare by id only. */
function refId(value) {
    return value && value.id ? String(value.id) : String(value);
}

function shortType(node) {
    return node && node.$type ? String(node.$type) : 'value';
}

/** Is this a bpmn-moddle object (element, extension element or generic element)? */
function isNode(value) {
    return value !== null && typeof value === 'object' && typeof value.$type === 'string';
}

/**
 * Stable key for one item of a collection so that inserting an item does not
 * shift all following items (inputs and outputs are matched by their target).
 */
function itemKey(item, index, siblings) {
    const type = shortType(item);
    const attrs = item.$attrs || {};
    const disc = item.id || item.target || attrs.target || item.key || attrs.key || item.name;
    if (disc) return type + '[' + disc + ']';
    const sameType = siblings.filter(s => shortType(s) === type);
    return sameType.length > 1 ? type + '[' + sameType.indexOf(item) + ']' : type;
}

/**
 * Flatten a moddle node into `label -> string value` entries.
 *
 * @param {*}                       node
 * @param {string}                  prefix
 * @param {Map<string, string>}     out
 */
function flatten(node, prefix, out) {
    if (!isNode(node)) return;

    const descriptor = node.$descriptor;
    const props = descriptor && descriptor.properties ? descriptor.properties : [];

    props.forEach(function (p) {
        const name = p.name;
        if (SKIP_PROPS.has(name) || name.startsWith('$')) return;

        let value;
        try {
            value = Object.prototype.hasOwnProperty.call(node, name) ? node[name] : node.get(name);
        } catch (_) {
            return;
        }
        if (p.default !== undefined && value === p.default) return; // schema default, not a real change
        addValue(name, value, prefix, out, p.isReference);
    });

    // Unknown namespaces (for example zeebe:*) are parsed as generic elements
    // without a descriptor: their attributes are plain own properties, further
    // attributes live in $attrs and their content in $children / $body.
    const known = new Set(props.map(p => p.name));
    Object.keys(node).forEach(function (k) {
        if (k.startsWith('$') || known.has(k) || SKIP_PROPS.has(k)) return;
        addValue(k, node[k], prefix, out, false);
    });
    Object.keys(node.$attrs || {}).forEach(function (k) {
        out.set(prefix + '@' + k, String(node.$attrs[k]));
    });
    if (Array.isArray(node.$children)) {
        node.$children.forEach(function (child, i) {
            addValue(itemKey(child, i, node.$children), child, prefix, out, false, true);
        });
    }
    if (typeof node.$body === 'string' && node.$body.trim() !== '') {
        out.set(prefix + 'text', node.$body);
    }
}

/**
 * @param {string}  name       Property name or already-built child label.
 * @param {*}       value
 * @param {string}  prefix
 * @param {Map}     out
 * @param {boolean} isReference
 * @param {boolean} nameIsLabel  True when `name` is already the complete child label.
 */
function addValue(name, value, prefix, out, isReference, nameIsLabel) {
    if (value === undefined || value === null) return;

    if (Array.isArray(value)) {
        if (value.length === 0) return;
        value.forEach(function (item, i) {
            if (isNode(item) && !isReference) {
                flatten(item, prefix + itemLabel(name, item, i, value) + ' › ', out);
            } else {
                out.set(prefix + name + (value.length > 1 ? '[' + i + ']' : ''), refId(item));
            }
        });
        return;
    }

    if (isNode(value)) {
        if (isReference) {
            out.set(prefix + name, refId(value));
        } else {
            flatten(value, prefix + (nameIsLabel ? name : name) + ' › ', out);
        }
        return;
    }

    out.set(prefix + name, String(value));
}

function itemLabel(propName, item, index, siblings) {
    // extensionElements.values: label by the child type (zeebe:taskDefinition ...)
    if (propName === 'values') return itemKey(item, index, siblings);
    if (propName === 'documentation') return siblings.length > 1 ? 'documentation[' + index + ']' : 'documentation';
    return propName + '[' + itemKey(item, index, siblings).replace(/^[^[]*/, '').replace(/^\[|\]$/g, '') + ']';
}

/**
 * Field map of one element (empty map when the element does not exist).
 * @param {*} element
 * @returns {Map<string, string>}
 */
export function describeElement(element) {
    const out = new Map();
    flatten(element, '', out);
    return out;
}

/**
 * Compare two elements and return one entry per differing field.
 *
 * @param {*} before  bpmn-moddle element from the base file, or undefined.
 * @param {*} after   bpmn-moddle element from the target file, or undefined.
 * @returns {FieldChange[]}
 */
export function compareElements(before, after) {
    const a = describeElement(before);
    const b = describeElement(after);
    const labels = [...b.keys(), ...[...a.keys()].filter(k => !b.has(k))];
    const result = [];
    labels.forEach(function (label) {
        const oldV = a.has(label) ? a.get(label) : null;
        const newV = b.has(label) ? b.get(label) : null;
        if (oldV === newV) return;
        result.push({
            label: label,
            kind: oldV === null ? 'added' : newV === null ? 'removed' : 'changed',
            before: oldV,
            after: newV
        });
    });
    return result;
}

// ─── Element tree ─────────────────────────────────────────────────────────────

/**
 * All elements inside `element` (sub process content, pool content, annotations),
 * depth first, in document order. The diff library only reports the outermost
 * added / removed element, so its children have to be collected separately.
 *
 * @param {*} element
 * @param {number} [depth]  Depth of `element` itself.
 * @returns {Array<{ element: *, depth: number }>}
 */
export function collectDescendants(element, depth) {
    const level = (depth || 0) + 1;
    const result = [];
    if (!element) return result;

    // A pool contains the elements of the process it references.
    const container = element.processRef || element;

    ['flowElements', 'artifacts'].forEach(function (prop) {
        (container[prop] || []).forEach(function (child) {
            result.push({element: child, depth: level});
            collectDescendants(child, level).forEach(d => result.push(d));
        });
    });
    (container.laneSets || []).forEach(function (laneSet) {
        (laneSet.lanes || []).forEach(function (lane) {
            result.push({element: lane, depth: level});
        });
    });
    return result;
}

// ─── Layout (diagram interchange) ─────────────────────────────────────────────

/**
 * Map every element id to a readable description of its position/size or waypoints.
 * @param {*} definitions  bpmn:Definitions (rootElement of fromXML).
 * @returns {Map<string, { position?: string, waypoints?: string }>}
 */
export function collectLayout(definitions) {
    const layout = new Map();
    ((definitions && definitions.diagrams) || []).forEach(function (diagram) {
        const planeElements = (diagram.plane && diagram.plane.planeElement) || [];
        planeElements.forEach(function (pe) {
            if (!pe.bpmnElement || !pe.bpmnElement.id) return;
            const entry = layout.get(pe.bpmnElement.id) || {};
            if (pe.bounds) {
                const b = pe.bounds;
                entry.position = 'x=' + b.x + ', y=' + b.y + ', width=' + b.width + ', height=' + b.height;
            }
            if (Array.isArray(pe.waypoint) && pe.waypoint.length) {
                entry.waypoints = pe.waypoint.map(w => '(' + w.x + ', ' + w.y + ')').join(' → ');
            }
            layout.set(pe.bpmnElement.id, entry);
        });
    });
    return layout;
}

/**
 * @param {{position?: string, waypoints?: string}|undefined} before
 * @param {{position?: string, waypoints?: string}|undefined} after
 * @returns {FieldChange[]}
 */
export function compareLayout(before, after) {
    const result = [];
    [['position', 'Position / size'], ['waypoints', 'Waypoints']].forEach(function (pair) {
        const oldV = before && before[pair[0]] != null ? before[pair[0]] : null;
        const newV = after && after[pair[0]] != null ? after[pair[0]] : null;
        if (oldV === newV) return;
        result.push({
            label: '[layout] ' + pair[1],
            kind: oldV === null ? 'added' : newV === null ? 'removed' : 'changed',
            before: oldV,
            after: newV
        });
    });
    return result;
}

// ─── Word-level diff for long texts ───────────────────────────────────────────

const MAX_TOKENS = 1500;

/**
 * Word diff of two strings.
 *
 * @param {string} a
 * @param {string} b
 * @returns {{ before: Array<{text: string, changed: boolean}>, after: Array<{text: string, changed: boolean}> }|null}
 *          null when the texts are too long to be compared word by word.
 */
export function wordDiff(a, b) {
    const ta = a.split(/(\s+)/).filter(s => s !== '');
    const tb = b.split(/(\s+)/).filter(s => s !== '');
    if (ta.length > MAX_TOKENS || tb.length > MAX_TOKENS) return null;

    // Longest common subsequence table.
    const n = ta.length;
    const m = tb.length;
    const lcs = [];
    for (let i = 0; i <= n; i++) lcs.push(new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            lcs[i][j] = ta[i] === tb[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }

    const before = [];
    const after = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (ta[i] === tb[j]) {
            before.push({text: ta[i], changed: false});
            after.push({text: tb[j], changed: false});
            i++;
            j++;
        } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
            before.push({text: ta[i++], changed: true});
        } else {
            after.push({text: tb[j++], changed: true});
        }
    }
    while (i < n) before.push({text: ta[i++], changed: true});
    while (j < m) after.push({text: tb[j++], changed: true});
    return {before: before, after: after};
}
