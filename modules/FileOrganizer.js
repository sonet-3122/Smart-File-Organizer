const fs = require('node:fs');
const path = require('node:path');
const DataStore = require('./DataStore');
const FileValidator = require('./FileValidator');
const FileScanner = require('./FileScanner');
const DuplicateDetector = require('./DuplicateDetector');

const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS']);

class FileOrganizer {
    constructor(options = {}) {
        this.store = options.store || DataStore;
        this.validator = new FileValidator(this.store);
        this.scanner = new FileScanner(this.store, this.validator);
        this.detector = new DuplicateDetector(this.store);
        this.safeDirs = new Set();
        this.stopped = false;
    }

    record(key, item) {
        const list = this.store.get(key) || [];
        list.push(item);
        this.store.set(key, list);
    }

    stop() {
        this.stopped = true;
        this.scanner.stop();
        this.detector.stop();
    }

    async run(rawConfig) {
        this.store.clear();
        this.safeDirs.clear();
        for (const key of ['moved', 'skipped', 'errors']) {
            this.store.set(key, []);
        }
        const config = await this.validator.validateConfig(rawConfig);
        const scan = await this.scanner.scan(config);
        scan.skipped.forEach((item) => this.record('skipped', item));
        scan.errors.forEach((item) => this.record('errors', item));
        const { groups, errors } = await this.detector.findDuplicates(scan.files);
        errors.forEach((item) => this.record('errors', item));
        const duplicateOf = new Map();
        for (const group of groups) {
            for (const duplicate of group.duplicates) {
                duplicateOf.set(duplicate, group.original);
            }
        }
        const planned = new Set();
        for (const file of scan.files) {
            if (this.stopped) {
                break;
            }
            await this.processFile(file, config, duplicateOf, planned);
        }
        const stats = {
            scanned: scan.files.length,
            categories: this.store.get('categories') || {},
            duplicateGroups: groups.length,
            duplicateFiles: duplicateOf.size,
            moved: this.store.get('moved').length,
            skipped: this.store.get('skipped').length,
            errors: this.store.get('errors').length,
            dryRun: config.dryRun,
            stopped: this.stopped
        };
        this.store.set('stats', stats);
        return stats;
    }

    getReport() {
        return {
            config: this.store.get('config'),
            stats: this.store.get('stats'),
            moved: this.store.get('moved') || [],
            skipped: this.store.get('skipped') || [],
            errors: this.store.get('errors') || [],
            duplicates: this.store.get('duplicates') || []
        };
    }

    async processFile(file, config, duplicateOf, planned) {
        let category = file.category;
        if (duplicateOf.has(file.path)) {
            if (config.duplicates === 'skip') {
                this.record('skipped', { path: file.path, reason: 'duplicate', duplicateOf: duplicateOf.get(file.path) });
                return;
            }
            if (config.duplicates === 'quarantine') {
                category = FileValidator.DUPLICATE_FOLDER;
            }
        }
        const destDir = path.join(config.target, category);
        if (path.dirname(file.path) === destDir) {
            this.record('skipped', { path: file.path, reason: 'already-organized' });
            return;
        }
        try {
            await this.validator.assertRegularFile(file.path, config.source);
            const dest = await this.moveFile(file, destDir, config, planned);
            this.record('moved', { from: file.path, to: dest, category, dryRun: config.dryRun });
        } catch (err) {
            this.record('errors', { path: file.path, error: err.code || err.message });
        }
    }

    async prepareDirectory(destDir, config) {
        if (this.safeDirs.has(destDir)) {
            return;
        }
        await this.validator.assertWithin(config.target, destDir);
        if (!config.dryRun) {
            await fs.promises.mkdir(destDir, { recursive: true });
            await this.validator.assertWithin(config.target, destDir);
        }
        this.safeDirs.add(destDir);
    }

    async exists(target) {
        try {
            await fs.promises.lstat(target);
            return true;
        } catch (err) {
            if (err.code === 'ENOENT') {
                return false;
            }
            throw err;
        }
    }

    async moveFile(file, destDir, config, planned) {
        await this.prepareDirectory(destDir, config);
        const ext = path.extname(file.name);
        const base = path.basename(file.name, ext);
        for (let attempt = 0; ; attempt++) {
            const name = attempt === 0 ? file.name : `${base} (${attempt})${ext}`;
            const dest = path.join(destDir, name);
            if (config.dryRun) {
                if (planned.has(dest) || (await this.exists(dest))) {
                    continue;
                }
                planned.add(dest);
                return dest;
            }
            if (await this.tryMove(file.path, dest)) {
                return dest;
            }
        }
    }

    async tryMove(src, dest) {
        try {
            await fs.promises.link(src, dest);
        } catch (err) {
            if (err.code === 'EEXIST') {
                return false;
            }
            if (!LINK_FALLBACK_CODES.has(err.code)) {
                throw err;
            }
            try {
                await fs.promises.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
            } catch (copyErr) {
                if (copyErr.code === 'EEXIST') {
                    return false;
                }
                await fs.promises.unlink(dest).catch(() => {});
                throw copyErr;
            }
        }
        try {
            await fs.promises.unlink(src);
        } catch (err) {
            await fs.promises.unlink(dest).catch(() => {});
            throw err;
        }
        return true;
    }
}

FileOrganizer.ValidationError = FileValidator.ValidationError;

module.exports = FileOrganizer;
