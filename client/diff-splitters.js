import { state } from './diff-state.js';

// ─── Resizable panes ──────────────────────────────────────────────────────────
// Three drag handles:
//   #split-panes   between the base and target diagram       (column resize)
//   #split-list    between the changes list and the details  (column resize)
//   #split-drawer  on top of the changes drawer              (row resize)
// Double-click on a handle restores its default size. Sizes are remembered in
// localStorage between sessions.

const STORAGE_KEY = 'bpmnDiff.layout';

const DEFAULTS = {panes: 50, list: 40, drawer: 320};

const MIN_PANE_PCT = 15;   // each diagram pane keeps at least 15 % of the width
const MIN_LIST_PCT = 15;   // list and details keep at least 15 % of the width
const MIN_DRAWER_PX = 120;
const MIN_PANES_AREA_PX = 120;

let layout = Object.assign({}, DEFAULTS, loadLayout());

function loadLayout() {
    try {
        return JSON.parse(window.localStorage.getItem(STORAGE_KEY)) || {};
    } catch (_) {
        return {};
    }
}

function saveLayout() {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch (_) {
        // storage not available: sizes simply reset on next start
    }
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

// ─── Applying sizes ───────────────────────────────────────────────────────────

function applyPanes() {
    document.getElementById('left-pane').style.flex = '0 0 ' + layout.panes + '%';
}

function applyList() {
    document.getElementById('changes-list').style.flex = '0 0 ' + layout.list + '%';
}

function applyDrawer() {
    document.getElementById('changes-panel').style.height = layout.drawer + 'px';
}

/** The diagram viewers must be told when their container changes size. */
let resizeScheduled = false;

function resizeViewers() {
    if (resizeScheduled) return;
    resizeScheduled = true;
    window.requestAnimationFrame(function () {
        resizeScheduled = false;
        [state.leftViewer, state.rightViewer].forEach(function (viewer) {
            if (!viewer) return;
            try {
                viewer.get('canvas').resized();
            } catch (_) {
                // viewer not fully initialised yet
            }
        });
    });
}

// ─── Drag handling ────────────────────────────────────────────────────────────

/**
 * @param {HTMLElement} handle
 * @param {{ axis: 'x'|'y', onStart: function(): *, onMove: function(number, *): void, onReset: function(): void }} cfg
 */
function makeSplitter(handle, cfg) {
    handle.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        handle.classList.add('active');
        document.body.classList.add('resizing', cfg.axis === 'x' ? 'resizing-col' : 'resizing-row');

        const start = cfg.axis === 'x' ? e.clientX : e.clientY;
        const context = cfg.onStart();

        function move(ev) {
            cfg.onMove((cfg.axis === 'x' ? ev.clientX : ev.clientY) - start, context);
            resizeViewers();
        }

        function stop(ev) {
            handle.releasePointerCapture(ev.pointerId);
            handle.classList.remove('active');
            document.body.classList.remove('resizing', 'resizing-col', 'resizing-row');
            handle.removeEventListener('pointermove', move);
            handle.removeEventListener('pointerup', stop);
            handle.removeEventListener('pointercancel', stop);
            saveLayout();
            resizeViewers();
        }

        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', stop);
        handle.addEventListener('pointercancel', stop);
    });

    handle.addEventListener('dblclick', function () {
        cfg.onReset();
        saveLayout();
        resizeViewers();
    });
}

// ─── Initialisation ───────────────────────────────────────────────────────────

export function initSplitters() {
    const panes = document.getElementById('panes');
    const leftPane = document.getElementById('left-pane');
    const changesBody = document.getElementById('changes-body');
    const changesList = document.getElementById('changes-list');
    const drawer = document.getElementById('changes-panel');

    applyPanes();
    applyList();
    applyDrawer();

    // Diagram panes: base | target
    makeSplitter(document.getElementById('split-panes'), {
        axis: 'x',
        onStart: () => ({total: panes.getBoundingClientRect().width, startPx: leftPane.getBoundingClientRect().width}),
        onMove: function (dx, c) {
            layout.panes = clamp(Math.round((c.startPx + dx) / c.total * 1000) / 10, MIN_PANE_PCT, 100 - MIN_PANE_PCT);
            applyPanes();
        },
        onReset: function () {
            layout.panes = DEFAULTS.panes;
            applyPanes();
        }
    });

    // Changes list | details
    makeSplitter(document.getElementById('split-list'), {
        axis: 'x',
        onStart: () => ({total: changesBody.getBoundingClientRect().width, startPx: changesList.getBoundingClientRect().width}),
        onMove: function (dx, c) {
            layout.list = clamp(Math.round((c.startPx + dx) / c.total * 1000) / 10, MIN_LIST_PCT, 100 - MIN_LIST_PCT);
            applyList();
        },
        onReset: function () {
            layout.list = DEFAULTS.list;
            applyList();
        }
    });

    // Drawer height (drag up = taller)
    makeSplitter(document.getElementById('split-drawer'), {
        axis: 'y',
        onStart: () => ({startPx: drawer.getBoundingClientRect().height, maxPx: window.innerHeight - MIN_PANES_AREA_PX - 90}),
        onMove: function (dy, c) {
            layout.drawer = Math.round(clamp(c.startPx - dy, MIN_DRAWER_PX, Math.max(MIN_DRAWER_PX, c.maxPx)));
            applyDrawer();
        },
        onReset: function () {
            layout.drawer = DEFAULTS.drawer;
            applyDrawer();
        }
    });

    // Window resize and any other layout change of the canvases.
    if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(resizeViewers);
        observer.observe(document.getElementById('left-canvas'));
        observer.observe(document.getElementById('right-canvas'));
    }
}
