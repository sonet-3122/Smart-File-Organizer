const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const FileOrganizer = require('./modules/FileOrganizer');

let organizer = null;
let shuttingDown = false;

function parseBool(value, name) {
    if (value === undefined) {
        return undefined;
    }
    const text = String(value).toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(text)) {
        return true;
    }
    if (['0', 'false', 'no', 'off', ''].includes(text)) {
        return false;
    }
    throw new FileOrganizer.ValidationError(`Invalid boolean for ${name}: ${value}`);
}

function readConfig(argv, env) {
    const { values } = parseArgs({
        args: argv,
        options: {
            source: { type: 'string' },
            target: { type: 'string' },
            duplicates: { type: 'string' },
            rules: { type: 'string' },
            'dry-run': { type: 'boolean' },
            help: { type: 'boolean', short: 'h' }
        },
        allowPositionals: false
    });
    if (values.help) {
        return { help: true };
    }
    const explicitSource = values.source || env.ORGANIZER_SOURCE;
    return {
        help: false,
        explicitSource: Boolean(explicitSource),
        config: {
            source: explicitSource || path.join(process.cwd(), 'input'),
            target: values.target || env.ORGANIZER_TARGET || path.join(process.cwd(), 'organized'),
            duplicates: values.duplicates || env.ORGANIZER_DUPLICATES || undefined,
            rulesFile: values.rules || env.ORGANIZER_RULES || undefined,
            dryRun: values['dry-run'] === true ? true : parseBool(env.ORGANIZER_DRY_RUN, 'ORGANIZER_DRY_RUN')
        }
    };
}

function printHelp() {
    console.log([
        'Smart File Organizer',
        'Usage: node organizer.js [--source DIR] [--target DIR] [--duplicates skip|quarantine|keep] [--rules FILE.json] [--dry-run]',
        'Environment: ORGANIZER_SOURCE, ORGANIZER_TARGET, ORGANIZER_DUPLICATES, ORGANIZER_RULES, ORGANIZER_DRY_RUN',
        'Defaults: source ./input, target ./organized, duplicates skip'
    ].join('\n'));
}

function printSummary(report) {
    const { config, stats, moved, skipped, errors } = report;
    const lines = [
        '=== Smart File Organizer summary ===',
        `Mode: ${config.dryRun ? 'DRY RUN (no files changed)' : 'LIVE'}`,
        `Source: ${config.source}`,
        `Target: ${config.target}`,
        `Duplicate policy: ${config.duplicates}`,
        `Scanned files: ${stats.scanned}`
    ];
    for (const [category, count] of Object.entries(stats.categories)) {
        lines.push(`  ${category}: ${count}`);
    }
    lines.push(`Duplicate groups: ${stats.duplicateGroups} (${stats.duplicateFiles} redundant files)`);
    lines.push(`${config.dryRun ? 'Planned moves' : 'Moved'}: ${stats.moved}`);
    for (const item of moved) {
        lines.push(`  ${path.relative(config.source, item.from)} -> ${path.relative(config.target, item.to)}`);
    }
    lines.push(`Skipped: ${stats.skipped}`);
    for (const item of skipped) {
        lines.push(`  ${item.path} (${item.reason})`);
    }
    lines.push(`Errors: ${stats.errors}`);
    for (const item of errors) {
        lines.push(`  ${item.path}: ${item.error}`);
    }
    if (stats.stopped) {
        lines.push('Run was interrupted before completion.');
    }
    console.log(lines.join('\n'));
}

function shutdown(signal) {
    if (shuttingDown) {
        process.exit(130);
    }
    shuttingDown = true;
    process.exitCode = 130;
    console.error(`Received ${signal}, stopping gracefully...`);
    if (organizer) {
        organizer.stop();
    }
    setTimeout(() => process.exit(130), 5000).unref();
}

function fatal(label, error) {
    console.error(`${label}: ${error && error.stack ? error.stack : error}`);
    if (organizer) {
        organizer.stop();
    }
    process.exit(1);
}

async function main() {
    const parsed = readConfig(process.argv.slice(2), process.env);
    if (parsed.help) {
        printHelp();
        return;
    }
    if (!parsed.explicitSource) {
        await fs.promises.mkdir(parsed.config.source, { recursive: true });
    }
    organizer = new FileOrganizer();
    const stats = await organizer.run(parsed.config);
    printSummary(organizer.getReport());
    if (stats.stopped) {
        process.exitCode = 130;
    } else if (stats.errors > 0 && !process.exitCode) {
        process.exitCode = 1;
    }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => fatal('Unhandled rejection', reason));
process.on('uncaughtException', (error) => fatal('Uncaught exception', error));

main().catch((err) => {
    const usage = err.name === 'ValidationError' || String(err.code).startsWith('ERR_PARSE_ARGS');
    console.error(`${usage ? 'Configuration error' : 'Fatal error'}: ${err.message}`);
    process.exitCode = usage ? 2 : 1;
});
