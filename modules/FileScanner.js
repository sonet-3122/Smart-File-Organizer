const fs = require('node:fs');
const path = require('node:path');
const FileValidator = require('./FileValidator');

class FileScanner {
    constructor(store, validator) {
        this.store = store;
        this.validator = validator;
        this.stopped = false;
    }

    stop() {
        this.stopped = true;
    }

    buildExtensionMap(rules) {
        const map = new Map();
        for (const [category, extensions] of Object.entries(rules)) {
            for (const ext of extensions) {
                map.set(ext, category);
            }
        }
        return map;
    }

    categorize(fileName, extensionMap) {
        return extensionMap.get(path.extname(fileName).toLowerCase()) || FileValidator.OTHER_CATEGORY;
    }

    async scan(config) {
        const extensionMap = this.buildExtensionMap(config.rules);
        const files = [];
        const skipped = [];
        const errors = [];
        const pending = [config.source];
        while (pending.length > 0 && !this.stopped) {
            const dir = pending.pop();
            let entries;
            try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch (err) {
                errors.push({ path: dir, error: err.code || err.message });
                continue;
            }
            for (const entry of entries) {
                const full = path.join(dir, entry.name);
                if (entry.isSymbolicLink()) {
                    skipped.push({ path: full, reason: 'symlink' });
                } else if (entry.isDirectory()) {
                    if (full !== config.target) {
                        pending.push(full);
                    }
                } else if (!entry.isFile()) {
                    skipped.push({ path: full, reason: 'not-regular-file' });
                } else {
                    try {
                        const stat = await fs.promises.stat(full);
                        files.push({
                            path: full,
                            name: entry.name,
                            ext: path.extname(entry.name).toLowerCase(),
                            size: stat.size,
                            mtimeMs: stat.mtimeMs,
                            category: this.categorize(entry.name, extensionMap)
                        });
                    } catch (err) {
                        errors.push({ path: full, error: err.code || err.message });
                    }
                }
            }
        }
        files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        const counts = new Map();
        for (const file of files) {
            counts.set(file.category, (counts.get(file.category) || 0) + 1);
        }
        const categories = Object.fromEntries(counts);
        this.store.set('scanned', files);
        this.store.set('categories', categories);
        return { files, skipped, errors, categories };
    }
}

module.exports = FileScanner;
