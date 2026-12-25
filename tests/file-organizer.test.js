const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DataStore = require('../modules/DataStore');
const FileOrganizer = require('../modules/FileOrganizer');

const BASE = { 'photo.jpg': 'jpgdata', 'doc.txt': 'same text', 'copy.txt': 'same text', 'song.mp3': 'mp3data', 'unknown.xyz': 'xyz' };

async function setup(t, files = BASE) {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fo-org-')));
    t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'source');
    const target = path.join(root, 'target');
    await fs.promises.mkdir(source);
    for (const [name, content] of Object.entries(files)) {
        const file = path.join(source, name);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, content);
    }
    return { root, source, target };
}

const list = (dir) => fs.readdirSync(dir).sort();
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

test('live run moves files into category folders and skips duplicates by default', async (t) => {
    const { source, target } = await setup(t);
    const organizer = new FileOrganizer({ store: DataStore });
    const stats = await organizer.run({ source, target });
    assert.equal(stats.scanned, 5);
    assert.equal(stats.moved, 4);
    assert.equal(stats.skipped, 1);
    assert.equal(stats.errors, 0);
    assert.equal(stats.duplicateGroups, 1);
    assert.equal(stats.duplicateFiles, 1);
    assert.equal(stats.dryRun, false);
    assert.equal(read(target, 'Images', 'photo.jpg'), 'jpgdata');
    assert.equal(read(target, 'Audio', 'song.mp3'), 'mp3data');
    assert.equal(read(target, 'Other', 'unknown.xyz'), 'xyz');
    assert.deepEqual(list(path.join(target, 'Documents')), ['copy.txt']);
    assert.deepEqual(list(source), ['doc.txt']);
    const report = organizer.getReport();
    assert.equal(report.skipped[0].reason, 'duplicate');
    assert.equal(report.skipped[0].path, path.join(source, 'doc.txt'));
    assert.equal(report.skipped[0].duplicateOf, path.join(source, 'copy.txt'));
    assert.equal(report.duplicates.length, 1);
});

test('quarantine policy moves duplicates into the Duplicates folder', async (t) => {
    const { source, target } = await setup(t);
    const stats = await new FileOrganizer({ store: DataStore }).run({ source, target, duplicates: 'quarantine' });
    assert.equal(stats.moved, 5);
    assert.deepEqual(list(path.join(target, 'Documents')), ['copy.txt']);
    assert.deepEqual(list(path.join(target, 'Duplicates')), ['doc.txt']);
    assert.deepEqual(list(source), []);
});

test('keep policy moves every duplicate to its normal category', async (t) => {
    const { source, target } = await setup(t);
    const stats = await new FileOrganizer({ store: DataStore }).run({ source, target, duplicates: 'keep' });
    assert.equal(stats.moved, 5);
    assert.deepEqual(list(path.join(target, 'Documents')), ['copy.txt', 'doc.txt']);
    assert.equal(fs.existsSync(path.join(target, 'Duplicates')), false);
});

test('name collisions never overwrite existing files', async (t) => {
    const { source, target } = await setup(t, { 'a.txt': 'one', 'sub/a.txt': 'two' });
    await fs.promises.mkdir(path.join(target, 'Documents'), { recursive: true });
    await fs.promises.writeFile(path.join(target, 'Documents', 'a.txt'), 'old');
    const stats = await new FileOrganizer({ store: DataStore }).run({ source, target });
    assert.equal(stats.moved, 2);
    assert.equal(stats.errors, 0);
    const docs = path.join(target, 'Documents');
    assert.deepEqual(list(docs), ['a (1).txt', 'a (2).txt', 'a.txt']);
    assert.equal(read(docs, 'a.txt'), 'old');
    assert.equal(read(docs, 'a (1).txt'), 'one');
    assert.equal(read(docs, 'a (2).txt'), 'two');
});

test('dry run plans moves without touching the filesystem', async (t) => {
    const { source, target } = await setup(t);
    const organizer = new FileOrganizer({ store: DataStore });
    const stats = await organizer.run({ source, target, dryRun: true });
    assert.equal(stats.dryRun, true);
    assert.equal(stats.moved, 4);
    assert.equal(fs.existsSync(target), false);
    assert.deepEqual(list(source), Object.keys(BASE).sort());
    assert.equal(organizer.getReport().moved[0].dryRun, true);
});

test('dry run plans unique names for colliding files', async (t) => {
    const { source, target } = await setup(t, { 'a.txt': 'one', 'sub/a.txt': 'two' });
    const organizer = new FileOrganizer({ store: DataStore });
    await organizer.run({ source, target, dryRun: true });
    const destinations = organizer.getReport().moved.map((m) => m.to);
    assert.equal(new Set(destinations).size, 2);
    assert.equal(fs.existsSync(target), false);
});

test('DataStore is injected and records the run state', async (t) => {
    const { source, target } = await setup(t);
    const organizer = new FileOrganizer({ store: DataStore });
    assert.equal(organizer.store, DataStore);
    assert.equal(organizer.validator.store, DataStore);
    assert.equal(organizer.scanner.store, DataStore);
    assert.equal(organizer.detector.store, DataStore);
    const stats = await organizer.run({ source, target, duplicates: 'quarantine' });
    assert.deepEqual(DataStore.get('stats'), stats);
    assert.equal(DataStore.get('scanned').length, 5);
    assert.equal(DataStore.get('moved').length, 5);
    assert.deepEqual(DataStore.get('errors'), []);
    assert.equal(DataStore.get('duplicates').length, 1);
    assert.equal(DataStore.get('config').duplicates, 'quarantine');
    assert.deepEqual(DataStore.get('categories'), { Images: 1, Documents: 2, Audio: 1, Other: 1 });
});

test('a custom injected store receives all state', async (t) => {
    const { source, target } = await setup(t);
    const data = new Map();
    const store = { get: (k) => data.get(k), set: (k, v) => data.set(k, v), clear: () => data.clear() };
    await new FileOrganizer({ store }).run({ source, target, dryRun: true });
    for (const key of ['config', 'scanned', 'categories', 'duplicates', 'moved', 'skipped', 'errors', 'stats']) {
        assert.ok(data.has(key), key);
    }
});

test('invalid configuration and missing directories are rejected', async (t) => {
    const { root, source, target } = await setup(t);
    const organizer = new FileOrganizer({ store: DataStore });
    const invalid = { name: 'ValidationError' };
    await assert.rejects(organizer.run({ source: path.join(root, 'missing'), target }), invalid);
    await assert.rejects(organizer.run({ source: path.join(source, 'photo.jpg'), target }), invalid);
    await assert.rejects(organizer.run({ source, target: source }), invalid);
    await assert.rejects(organizer.run({ source, target, duplicates: 'nope' }), invalid);
    await assert.rejects(organizer.run({ target }), invalid);
    assert.deepEqual(list(source), Object.keys(BASE).sort());
});

test('target inside source is excluded from later scans', async (t) => {
    const { source } = await setup(t);
    const target = path.join(source, 'sorted');
    const organizer = new FileOrganizer({ store: DataStore });
    const first = await organizer.run({ source, target });
    assert.equal(first.moved, 4);
    const second = await new FileOrganizer({ store: DataStore }).run({ source, target });
    assert.equal(second.scanned, 1);
    assert.equal(fs.existsSync(path.join(target, 'Images', 'photo.jpg')), true);
});

test('symbolic links are skipped and never followed', async (t) => {
    const { root, source, target } = await setup(t, { 'real.jpg': 'real' });
    const outside = path.join(root, 'outside.jpg');
    await fs.promises.writeFile(outside, 'secret');
    try {
        await fs.promises.symlink(outside, path.join(source, 'ln.jpg'));
    } catch {
        t.skip('symlinks unavailable');
        return;
    }
    const organizer = new FileOrganizer({ store: DataStore });
    const stats = await organizer.run({ source, target });
    assert.equal(stats.moved, 1);
    assert.equal(organizer.getReport().skipped.some((s) => s.reason === 'symlink'), true);
    assert.equal(read(outside), 'secret');
    assert.deepEqual(list(path.join(target, 'Images')), ['real.jpg']);
});

test('stopping the organizer interrupts the run without moving files', async (t) => {
    const { source, target } = await setup(t);
    const organizer = new FileOrganizer({ store: DataStore });
    organizer.stop();
    const stats = await organizer.run({ source, target });
    assert.equal(stats.stopped, true);
    assert.equal(stats.moved, 0);
    assert.deepEqual(list(source), Object.keys(BASE).sort());
});

test('custom rules and an already organized file are handled', async (t) => {
    const { source, target } = await setup(t, { 'a.log': 'log' });
    const stats = await new FileOrganizer({ store: DataStore }).run({ source, target, rules: { Logs: ['LOG'] } });
    assert.equal(stats.moved, 1);
    assert.equal(read(target, 'Logs', 'a.log'), 'log');
    assert.deepEqual(DataStore.get('categories'), { Logs: 1 });
});
