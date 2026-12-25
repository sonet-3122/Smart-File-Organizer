const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_RULES = Object.freeze({
    Images: ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg', '.tiff', '.ico'],
    Documents: ['.pdf', '.doc', '.docx', '.txt', '.rtf', '.odt', '.md', '.xls', '.xlsx', '.ppt', '.pptx', '.csv'],
    Audio: ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a'],
    Video: ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm'],
    Archives: ['.zip', '.tar', '.gz', '.rar', '.7z', '.bz2'],
    Code: ['.js', '.ts', '.py', '.java', '.c', '.cpp', '.go', '.rs', '.json', '.html', '.css', '.sh']
});
const DUPLICATE_POLICIES = Object.freeze(['skip', 'quarantine', 'keep']);
const OTHER_CATEGORY = 'Other';
const DUPLICATE_FOLDER = 'Duplicates';

class ValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ValidationError';
    }
}

class FileValidator {
    constructor(store) {
        this.store = store;
    }

    static isInside(root, candidate) {
        const rel = path.relative(root, candidate);
        return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
    }

    async realResolve(target) {
        let current = path.resolve(target);
        const rest = [];
        for (;;) {
            try {
                const real = await fs.promises.realpath(current);
                return path.join(real, ...rest.reverse());
            } catch (err) {
                if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
                    throw err;
                }
                const parent = path.dirname(current);
                if (parent === current) {
                    throw err;
                }
                rest.push(path.basename(current));
                current = parent;
            }
        }
    }

    async assertWithin(root, target) {
        const resolvedRoot = path.resolve(root);
        const resolvedTarget = path.resolve(target);
        if (!FileValidator.isInside(resolvedRoot, resolvedTarget)) {
            throw new ValidationError(`Path escapes allowed root: ${target}`);
        }
        const [realRoot, realTarget] = await Promise.all([this.realResolve(resolvedRoot), this.realResolve(resolvedTarget)]);
        if (!FileValidator.isInside(realRoot, realTarget)) {
            throw new ValidationError(`Resolved path escapes allowed root: ${target}`);
        }
        return resolvedTarget;
    }

    async assertRegularFile(file, root) {
        const stat = await fs.promises.lstat(file);
        if (stat.isSymbolicLink()) {
            throw new ValidationError(`Symbolic links are not allowed: ${file}`);
        }
        if (!stat.isFile()) {
            throw new ValidationError(`Not a regular file: ${file}`);
        }
        await this.assertWithin(root, file);
        return stat;
    }

    sanitizeCategory(name) {
        if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(name) || name.includes('..')) {
            throw new ValidationError(`Invalid category name: ${JSON.stringify(name)}`);
        }
        if (name === DUPLICATE_FOLDER) {
            throw new ValidationError(`Category name is reserved: ${name}`);
        }
        return name;
    }

    normalizeRules(rules) {
        if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
            throw new ValidationError('Category rules must be an object mapping category names to extension arrays');
        }
        const normalized = {};
        const owners = new Map();
        for (const [category, extensions] of Object.entries(rules)) {
            const name = this.sanitizeCategory(category);
            if (!Array.isArray(extensions) || extensions.some((ext) => typeof ext !== 'string' || !ext.trim())) {
                throw new ValidationError(`Extensions for category ${name} must be an array of non-empty strings`);
            }
            const list = extensions.map((ext) => {
                const lower = ext.trim().toLowerCase();
                return lower.startsWith('.') ? lower : '.' + lower;
            });
            for (const ext of list) {
                if (!/^[.][a-z0-9_+~-]+$/.test(ext)) {
                    throw new ValidationError(`Invalid extension in category ${name}: ${ext}`);
                }
                if (owners.has(ext) && owners.get(ext) !== name) {
                    throw new ValidationError(`Extension ${ext} is mapped to both ${owners.get(ext)} and ${name}`);
                }
                owners.set(ext, name);
            }
            normalized[name] = list;
        }
        if (Object.keys(normalized).length === 0) {
            throw new ValidationError('Category rules must define at least one category');
        }
        return normalized;
    }

    async loadRules(file) {
        try {
            return JSON.parse(await fs.promises.readFile(path.resolve(file), 'utf8'));
        } catch (err) {
            throw new ValidationError(`Cannot load rules file ${file}: ${err.message}`);
        }
    }

    async assertDirectory(dir, label, mustExist) {
        try {
            const stat = await fs.promises.stat(dir);
            if (!stat.isDirectory()) {
                throw new ValidationError(`${label} is not a directory: ${dir}`);
            }
            return true;
        } catch (err) {
            if (err instanceof ValidationError) {
                throw err;
            }
            if (err.code === 'ENOENT' && !mustExist) {
                return false;
            }
            throw new ValidationError(`${label} is not accessible: ${dir} (${err.code || err.message})`);
        }
    }

    async validateConfig(raw) {
        if (!raw || typeof raw !== 'object') {
            throw new ValidationError('Configuration must be an object');
        }
        for (const key of ['source', 'target']) {
            if (typeof raw[key] !== 'string' || !raw[key].trim() || raw[key].includes('\0')) {
                throw new ValidationError(`Configuration value "${key}" must be a non-empty path string`);
            }
        }
        const dryRun = raw.dryRun === undefined ? false : raw.dryRun;
        if (typeof dryRun !== 'boolean') {
            throw new ValidationError('Configuration value "dryRun" must be a boolean');
        }
        const duplicates = raw.duplicates === undefined ? 'skip' : String(raw.duplicates).toLowerCase();
        if (!DUPLICATE_POLICIES.includes(duplicates)) {
            throw new ValidationError(`Duplicate policy must be one of: ${DUPLICATE_POLICIES.join(', ')}`);
        }
        const source = path.resolve(raw.source);
        const target = path.resolve(raw.target);
        await this.assertDirectory(source, 'Source directory', true);
        await this.assertDirectory(target, 'Target directory', false);
        try {
            await fs.promises.access(source, dryRun ? fs.constants.R_OK : fs.constants.R_OK | fs.constants.W_OK);
        } catch (err) {
            throw new ValidationError(`Source directory has insufficient permissions: ${source}`);
        }
        const [realSource, realTarget] = await Promise.all([this.realResolve(source), this.realResolve(target)]);
        if (realSource === realTarget) {
            throw new ValidationError('Source and target directories must be different');
        }
        let rules = raw.rules;
        if (rules === undefined && raw.rulesFile) {
            rules = await this.loadRules(raw.rulesFile);
        }
        const config = Object.freeze({
            source,
            target,
            realSource,
            realTarget,
            rules: this.normalizeRules(rules === undefined ? DEFAULT_RULES : rules),
            dryRun,
            duplicates
        });
        this.store.set('config', config);
        return config;
    }
}

FileValidator.ValidationError = ValidationError;
FileValidator.DEFAULT_RULES = DEFAULT_RULES;
FileValidator.DUPLICATE_POLICIES = DUPLICATE_POLICIES;
FileValidator.OTHER_CATEGORY = OTHER_CATEGORY;
FileValidator.DUPLICATE_FOLDER = DUPLICATE_FOLDER;

module.exports = FileValidator;
