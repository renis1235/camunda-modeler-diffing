import { state, dom } from './diff-state.js';
import { compareElements, collectLayout, compareLayout, collectDescendants, wordDiff } from './diff-details.js';

// ─── Data ─────────────────────────────────────────────────────────────────────

/** Layout maps are built once per loaded diff (keyed by the parsed model). */
let layoutCache = {base: null, target: null, baseModel: null, targetModel: null};

function getLayouts() {
    if (layoutCache.baseModel !== state.baseModel || layoutCache.targetModel !== state.targetModel) {
        layoutCache = {
            baseModel: state.baseModel,
            targetModel: state.targetModel,
            base: state.baseModel ? collectLayout(state.baseModel.rootElement) : new Map(),
            target: state.targetModel ? collectLayout(state.targetModel.rootElement) : new Map()
        };
    }
    return layoutCache;
}

/**
 * All field-level changes of one entry of the diff result.
 *
 * @param {string} id          BPMN element id.
 * @param {string} sectionKey  '_added' | '_removed' | '_changed' | '_layoutChanged'.
 * @returns {import('./diff-details.js').FieldChange[]}
 */
export function getFieldChanges(id, sectionKey) {
    const base = state.baseModel && state.baseModel.elementsById[id];
    const target = state.targetModel && state.targetModel.elementsById[id];

    let rows = [];
    if (sectionKey === '_added') rows = compareElements(undefined, target);
    else if (sectionKey === '_removed') rows = compareElements(base, undefined);
    else if (sectionKey === '_changed') rows = compareElements(base, target);

    // Position / size / waypoints only make sense for elements present on both sides.
    if (base && target) {
        const layouts = getLayouts();
        rows = rows.concat(compareLayout(layouts.base.get(id), layouts.target.get(id)));
    }
    return rows;
}

/** 'bpmn:ServiceTask' -> 'Service Task' */
function typeName(element) {
    if (!element || !element.$type) return '';
    return element.$type.replace(/^.*:/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

/**
 * Field changes of an entry and, for added or removed elements, of everything
 * inside it (the diff library only reports the outermost element).
 *
 * @param {string} id
 * @param {string} sectionKey
 * @returns {Array<{ id: string, name: string, typeLabel: string, depth: number, rows: import('./diff-details.js').FieldChange[] }>}
 */
export function getChangeTree(id, sectionKey) {
    const base = state.baseModel && state.baseModel.elementsById[id];
    const target = state.targetModel && state.targetModel.elementsById[id];
    const root = sectionKey === '_added' ? target : sectionKey === '_removed' ? base : null;

    const nodes = [{
        id: id,
        name: (target || base || {}).name || '',
        typeLabel: typeName(target || base),
        depth: 0,
        rows: getFieldChanges(id, sectionKey)
    }];

    if (root) {
        collectDescendants(root, 0).forEach(function (d) {
            const child = d.element;
            nodes.push({
                id: child.id || '',
                name: child.name || '',
                typeLabel: typeName(child),
                depth: d.depth,
                rows: sectionKey === '_added' ? compareElements(undefined, child) : compareElements(child, undefined)
            });
        });
    }
    return nodes;
}

// ─── Rendering ────────────────────────────────────────────────────────────────

function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
}

/** Fill a table cell with plain text or with word-level highlights. */
function fillCell(td, value, parts, cls) {
    if (value === null) {
        td.appendChild(el('span', 'dp-none', '—'));
        return;
    }
    if (!parts) {
        td.textContent = value;
        return;
    }
    parts.forEach(function (p) {
        if (p.changed) td.appendChild(el('span', cls, p.text));
        else td.appendChild(document.createTextNode(p.text));
    });
}

/**
 * Show the details of one change in the details panel.
 *
 * @param {{ id: string, sectionKey: string, sectionLabel: string, name: string, typeLabel: string, impact: string }} info
 */
export function showDetails(info) {
    const nodes = getChangeTree(info.id, info.sectionKey);
    const totalRows = nodes.reduce((n, node) => n + node.rows.length, 0);
    const panel = dom.detailsPanel;
    panel.innerHTML = '';

    // Header: name, type, id, kind of change, impact
    const head = el('div', 'dp-head');
    head.appendChild(el('span', 'dp-title', info.name || info.id));
    if (info.typeLabel) head.appendChild(el('span', 'dp-type', info.typeLabel));
    head.appendChild(el('span', 'dp-kind dp-kind-' + info.sectionKey.replace('_', ''), info.sectionLabel));
    head.appendChild(el('span', 'ci-impact ci-impact-' + info.impact, info.impact));
    panel.appendChild(head);
    panel.appendChild(el('div', 'dp-id', 'id: ' + info.id));

    if (totalRows === 0) {
        panel.appendChild(el('p', 'dp-placeholder',
            'No field differences found for this element. The element is flagged by the diff, ' +
            'but only the order or the structure of its children changed.'));
        return;
    }

    const elementsText = nodes.length > 1 ? nodes.length + ' elements, ' : '';
    panel.appendChild(el('div', 'dp-count',
        elementsText + totalRows + (totalRows === 1 ? ' field change' : ' field changes')));

    // One block per element: the selected element first, then everything inside it.
    nodes.forEach(function (node) {
        const block = el('div', 'dp-node');
        block.style.marginLeft = Math.min(node.depth, 6) * 14 + 'px';

        if (nodes.length > 1) {
            const title = el('div', 'dp-node-head' + (node.depth === 0 ? ' dp-node-root' : ''));
            title.appendChild(el('span', 'dp-node-name', node.name || node.id));
            if (node.typeLabel) title.appendChild(el('span', 'dp-type', node.typeLabel));
            title.appendChild(el('span', 'dp-node-id', node.id));
            block.appendChild(title);
        }

        if (node.rows.length > 0) block.appendChild(buildTable(node.rows));
        panel.appendChild(block);
    });
}

/** Table with one row per field change. */
function buildTable(rows) {
    const table = el('table', 'dp-table');
    const thead = el('thead');
    const hr = el('tr');
    ['Field', 'Before', 'After'].forEach(h => hr.appendChild(el('th', null, h)));
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    rows.forEach(function (r) {
        const tr = el('tr', 'dp-row dp-row-' + r.kind);
        tr.appendChild(el('td', 'dp-field', r.label));

        const tdOld = el('td', 'dp-old');
        const tdNew = el('td', 'dp-new');
        let diffParts = null;
        if (r.kind === 'changed') diffParts = wordDiff(r.before, r.after);
        fillCell(tdOld, r.before, diffParts && diffParts.before, 'dp-del');
        fillCell(tdNew, r.after, diffParts && diffParts.after, 'dp-ins');
        tr.appendChild(tdOld);
        tr.appendChild(tdNew);
        tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    return table;
}

/** Reset the details panel to its empty state. */
export function clearDetails() {
    dom.detailsPanel.innerHTML = '';
    dom.detailsPanel.appendChild(el('p', 'dp-placeholder', 'Select a change to see its details.'));
}
