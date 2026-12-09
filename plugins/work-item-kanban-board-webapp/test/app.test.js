import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as i18n from '../app/i18n.js';

const source = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8')
    .replace(/^import\s*\{[\s\S]*?\}\s*from\s*'[^']+';\s*/gm, '')
    .replace('import.meta.env.DEV', 'false');

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function createHarness({ preserveRenderBoard = false } = {}) {
    const elements = new Map();
    const cards = [];
    const renders = [];
    const pendingUpdates = [];
    const context = vm.createContext({
        URLSearchParams,
        Intl,
        ...i18n,
        window: { location: { origin: 'http://localhost', search: '?demo=0' } },
        document: {
            addEventListener() {},
            getElementById(id) {
                if (!elements.has(id)) {
                    elements.set(id, {
                        children: [],
                        setAttribute() {},
                        removeAttribute() {},
                        appendChild(child) { this.children.push(child); },
                    });
                }
                return elements.get(id);
            },
            createElement() {
                return { addEventListener() {}, remove() {} };
            },
            querySelectorAll() { return cards; },
        },
        console: { warn() {}, error() {} },
        createWorkItemClient: config => config,
        createWorkItemConfig: config => config,
        createUserClient: config => config,
        createUserConfig: config => config,
        queryWorkItems: async () => ({ data: { workItems: [{ id: 'probe', state: 'NEW' }] } }),
        queryUsers: async () => ({ data: { users: [{ id: 'user', firstName: 'Alex', lastName: 'Morgan' }] } }),
        updateWorkItems() {
            const request = deferred();
            pendingUpdates.push(request);
            return request.promise;
        },
        recordRender(items) { renders.push(items.map(item => ({ ...item }))); },
    });
    vm.runInContext(source, context);
    vm.runInContext(`
        allWorkItems = [{ id: 'probe', name: 'Probe', state: 'NEW', assignedTo: 'user' }];
        ${preserveRenderBoard ? '' : 'renderBoard = () => recordRender(allWorkItems);'}
        populateTypeFilter = () => {};
        populateAssigneeFilter = () => {};
        showSuccess = () => {};
        showError = () => {};
    `, context);

    return {
        context, cards, renders, pendingUpdates,
        state: () => vm.runInContext('allWorkItems[0].state', context),
        async drop(state) {
            vm.runInContext('draggedItem = allWorkItems[0]', context);
            const completion = context.onDrop({
                preventDefault() {},
                currentTarget: {
                    classList: { remove() {} },
                    closest: () => ({ dataset: { state } }),
                },
            });
            return { completion };
        },
    };
}

async function waitForUpdates(harness, count) {
    for (let attempt = 0; attempt < 20 && harness.pendingUpdates.length < count; attempt += 1) {
        await Promise.resolve();
    }
    assert.equal(harness.pendingUpdates.length, count);
}

for (const firstSucceeds of [false, true]) {
    test(`queued move failure rolls back to the confirmed state (first succeeds: ${firstSucceeds})`, async () => {
        const harness = createHarness();
        const first = await harness.drop('DEFINED');
        await waitForUpdates(harness, 1);
        const second = await harness.drop('REVIEWED');
        if (firstSucceeds) {
            harness.pendingUpdates[0].resolve({ data: { updatedWorkItems: [{ id: 'probe', state: 'DEFINED' }] } });
        } else {
            harness.pendingUpdates[0].reject(new Error('Rejected move'));
        }
        await waitForUpdates(harness, 2);
        harness.pendingUpdates[1].reject(new Error('Rejected move'));
        await Promise.all([first.completion, second.completion]);
        assert.equal(harness.state(), firstSucceeds ? 'DEFINED' : 'NEW');
        assert.equal(harness.renders.at(-1)[0].state, harness.state());
    });
}

for (const succeeds of [false, true]) {
    test(`refresh preserves a pending move and renders its outcome (succeeds: ${succeeds})`, async () => {
        const harness = createHarness();
        const move = await harness.drop('DEFINED');
        await waitForUpdates(harness, 1);
        await harness.context.loadWorkItems();
        assert.equal(harness.state(), 'DEFINED');
        if (succeeds) {
            harness.pendingUpdates[0].resolve({ data: { updatedWorkItems: [{ id: 'probe', state: 'DEFINED' }] } });
        } else {
            harness.pendingUpdates[0].reject(new Error('Rejected move'));
        }
        await move.completion;
        assert.equal(harness.state(), succeeds ? 'DEFINED' : 'NEW');
        assert.equal(harness.renders.at(-1)[0].state, harness.state());
    });
}

test('a successful move renders the returned server state', async () => {
    const harness = createHarness();
    const move = await harness.drop('DEFINED');
    await waitForUpdates(harness, 1);
    harness.pendingUpdates[0].resolve({ data: { updatedWorkItems: [{ id: 'probe', state: 'REVIEWED' }] } });
    await move.completion;
    assert.equal(harness.renders.at(-1)[0].state, 'REVIEWED');
});

test('user loading updates labels without rebuilding active inline editors', async () => {
    const harness = createHarness();
    const label = { textContent: 'Unknown User', title: 'Unknown User' };
    const card = {
        dataset: { workItemId: 'probe' },
        querySelector: () => label,
        setAttribute(name, value) { this[name] = value; },
    };
    const editingCard = { ...card, querySelector: () => null };
    harness.cards.push(card, editingCard);
    await harness.context.loadAllUsers();
    assert.equal(harness.renders.length, 0);
    assert.equal(label.textContent, 'Alex Morgan');
    assert.equal(label.title, 'Alex Morgan');
    assert.match(card['aria-label'], /Alex Morgan/);
});

test('column counts use locale-aware number grouping', () => {
    const harness = createHarness({ preserveRenderBoard: true });
    vm.runInContext(`
        getFilteredItems = () => Array.from({ length: 1000 }, (_, id) => ({
            id: String(id), state: 'NEW', updatedAt: 0,
        }));
        createCard = () => ({});
        renderBoard();
    `, harness.context);
    assert.equal(
        harness.context.document.getElementById('count-NEW').textContent,
        (1000).toLocaleString(i18n.language),
    );
});

test('paged work item queries reuse the first page filter with the continuation token', async () => {
    const harness = createHarness();
    const bodies = [];
    harness.context.recordBody = body => bodies.push({ ...body });
    vm.runInContext(`
        let rangeCalls = 0;
        timeRangeControl = {
            getRange: () => ({ start: new Date(Date.UTC(2026, 0, 1) + (rangeCalls++) * 1000), end: null }),
            getState: () => ({ mode: 'preset', value: '30d' }),
        };
        queryWorkItems = async ({ body }) => {
            recordBody(body);
            return { data: body.continuationToken
                ? { workItems: [{ id: 'b', state: 'NEW' }] }
                : { workItems: [{ id: 'a', state: 'NEW' }], continuationToken: 'next' } };
        };
    `, harness.context);
    await harness.context.loadWorkItems();
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].continuationToken, 'next');
    assert.equal(bodies[1].filter, bodies[0].filter);
});

test('query filter uses the selected date field', () => {
    const harness = createHarness();
    const filter = vm.runInContext(`
        timeRangeControl = {
            getRange: () => ({
                start: new Date('2026-01-01T00:00:00Z'),
                end: new Date('2026-01-08T00:00:00Z'),
            }),
            getState: () => ({ mode: 'custom' }),
        };
        dateFilterField = 'plannedStart';
        getWorkItemQueryFilter();
    `, harness.context);
    assert.match(filter, /schedule\.plannedStartDateTime >= "2026-01-01T00:00:00\.000Z"/);
    assert.match(filter, /schedule\.plannedStartDateTime <= "2026-01-08T00:00:00\.000Z"/);
    assert.doesNotMatch(filter, /createdAt/);
});

test('past presets keep items stamped after the local now, future presets keep their end', () => {
    const harness = createHarness();
    const visibleIds = preset => vm.runInContext(`(() => {
        const now = Date.now();
        const isFuture = ${preset.startsWith('+')};
        timeRangeControl = {
            getRange: () => isFuture
                ? { start: new Date(now), end: new Date(now + 7 * 864e5) }
                : { start: new Date(now - 7 * 864e5), end: new Date(now) },
            getState: () => ({ mode: 'preset', value: '${preset}' }),
        };
        dateFilterField = 'updatedAt';
        allWorkItems = [
            { id: 'moved', state: 'NEW', updatedAt: new Date(now + 5000).toISOString() },
            { id: 'later', state: 'NEW', updatedAt: new Date(now + 30 * 864e5).toISOString() },
        ];
        return getFilteredItems().map(item => item.id).join(',');
    })()`, harness.context);
    assert.equal(visibleIds('7d'), 'moved,later');
    assert.equal(visibleIds('+7d'), 'moved');
});

test('ties and missing dates fall back to most recently updated first', () => {
    const harness = createHarness({ preserveRenderBoard: true });
    const order = vm.runInContext(`(() => {
        const rendered = [];
        getFilteredItems = () => [
            { id: 'old-none', state: 'NEW', updatedAt: '2026-01-01T00:00:00Z' },
            { id: 'due', state: 'NEW', updatedAt: '2026-01-01T00:00:00Z', timeline: { dueDateTime: '2026-02-01T00:00:00Z' } },
            { id: 'new-none', state: 'NEW', updatedAt: '2026-01-05T00:00:00Z' },
        ];
        createCard = item => { rendered.push(item.id); return {}; };
        dateFilterField = 'due';
        columnSortDirections = {};
        renderBoard();
        return rendered.join(',');
    })()`, harness.context);
    assert.equal(order, 'due,new-none,old-none');
});

test('columns sort by the selected date field per column direction and keep missing dates last', () => {
    const harness = createHarness({ preserveRenderBoard: true });
    const order = direction => vm.runInContext(`(() => {
        const rendered = [];
        getFilteredItems = () => [
            { id: 'none', state: 'NEW' },
            { id: 'late', state: 'NEW', timeline: { dueDateTime: '2026-03-01T00:00:00Z' } },
            { id: 'early', state: 'NEW', timeline: { dueDateTime: '2026-01-01T00:00:00Z' } },
        ];
        createCard = item => { rendered.push(item.id); return {}; };
        dateFilterField = 'due';
        columnSortDirections = ${direction ? `{ NEW: '${direction}' }` : '{}'};
        renderBoard();
        return rendered.join(',');
    })()`, harness.context);
    assert.equal(order(null), 'early,late,none');
    assert.equal(order('asc'), 'early,late,none');
    assert.equal(order('desc'), 'late,early,none');
});
