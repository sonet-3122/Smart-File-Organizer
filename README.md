# Smart File Organizer

## 1. Project Title and Overview

Smart File Organizer is a standalone Node.js command line application. It scans a source directory, classifies files by extension, detects duplicates by size and SHA-256 hash, and moves files into category folders inside a target directory. It uses CommonJS and only Node.js built-in modules. It does not start an HTTP server or any network service.

## 2. Features

- Startup validation of source, target, category rules, dry-run flag and duplicate policy.
- Asynchronous recursive scanning with `fs.promises`.
- Extension based categorization with configurable rules (default categories plus `Other`).
- Duplicate detection: files are grouped by size first, then hashed with SHA-256 using read streams.
- Duplicate policies: `skip` (default), `quarantine` (moved to `Duplicates`), `keep`.
- Path traversal protection, real path checks, symbolic links are never followed.
- Collision-safe moves: existing files are never overwritten (`name (1).ext`, `name (2).ext`, ...).
- Cross-device safe moves: hard link then unlink, with copy-then-delete fallback.
- Dry-run mode that changes nothing on disk.
- Run state stored in an in-memory DataStore and printed as a summary.
- Graceful shutdown on SIGINT and SIGTERM, handlers for `unhandledRejection` and `uncaughtException`.

## 3. Technology Stack

- Node.js 18.3 or newer (CI uses Node.js 22), CommonJS (`"type": "commonjs"`).
- Built-in modules only: `fs`, `path`, `os`, `crypto`, `util`, `node:test`, `node:assert/strict`.
- No third-party dependencies, nothing to install.

## 4. Project Architecture

- `organizer.js`: entry point. Parses CLI arguments and environment variables, creates `FileOrganizer`, prints the summary, handles signals and fatal errors. It does not require the DataStore.
- `modules/FileOrganizer.js`: coordinator and the only module that requires `modules/DataStore.js`. It builds `FileValidator`, `FileScanner` and `DuplicateDetector` and injects the same DataStore instance into each through their constructors. It also performs the moves.
- `modules/FileValidator.js`: configuration validation, category rule normalization, path containment and symlink checks.
- `modules/FileScanner.js`: recursive directory scan and extension categorization.
- `modules/DuplicateDetector.js`: size grouping and streamed SHA-256 hashing.
- `modules/DataStore.js`: Map-backed in-memory store (singleton export). It was recreated from the described API because the original source was not supplied, so it may differ from the intended original.

Modules never require each other in a cycle. They communicate through plain objects (config, scan result, duplicate groups) and through the shared DataStore keys `config`, `scanned`, `categories`, `duplicates`, `moved`, `skipped`, `errors`, `stats`.

## 5. Folder Structure

```
organizer.js
package.json
README.md
modules/
  DataStore.js
  FileOrganizer.js
  FileScanner.js
  DuplicateDetector.js
  FileValidator.js
tests/
  file-scanner.test.js
  duplicate-detector.test.js
  file-validator.test.js
  file-organizer.test.js
.github/workflows/file-organizer-test.yml
```

## 6. Requirements and Setup

Install Node.js 18.3 or newer. Clone the repository; there are no packages to install, so `npm install` is not needed.

## 7. Configuration

Command line arguments take precedence over environment variables.

| CLI argument | Environment variable | Default |
| --- | --- | --- |
| `--source DIR` | `ORGANIZER_SOURCE` | `./input` (created if missing when not set explicitly) |
| `--target DIR` | `ORGANIZER_TARGET` | `./organized` |
| `--duplicates skip\|quarantine\|keep` | `ORGANIZER_DUPLICATES` | `skip` |
| `--rules FILE.json` | `ORGANIZER_RULES` | built-in rules |
| `--dry-run` | `ORGANIZER_DRY_RUN` (`1/true/yes/on` or `0/false/no/off`) | off |
| `--help` | | |

A rules file is a JSON object mapping category names to extension arrays, for example `{"Notes": [".txt", ".md"]}`. Category names may contain letters, digits, spaces, `_`, `.` and `-`; `Duplicates` is reserved. An extension cannot belong to two categories. Files with unknown extensions go to `Other`.

`API_TOKEN` is an optional environment variable provided by the CI workflow from a repository secret. The application does not read it and never prints it.

## 8. How to Run

```
npm start
node organizer.js --source ./my-files --target ./sorted --duplicates quarantine --dry-run
```

`npm start` with defaults processes `./input` (created empty if absent) and finishes on its own. Exit codes: `0` success, `1` file errors or fatal error, `2` configuration error, `130` interrupted.

## 9. How the Application Works

1. `organizer.js` reads configuration and creates a `FileOrganizer`.
2. `FileValidator.validateConfig` checks the input, resolves real paths, requires source and target to differ and stores the frozen config.
3. `FileScanner.scan` walks the source recursively, skips symbolic links and special files, excludes the target directory when it lies inside the source, and records size, extension and category per file.
4. `DuplicateDetector.findDuplicates` hashes only files that share a size. In each group the first path in sorted order is the original.
5. `FileOrganizer` applies the duplicate policy, checks each file and destination with the validator, and moves it. A move creates a hard link at the destination (which fails if the name exists) and then removes the source; if linking is not possible (for example across devices) it copies with exclusive create and then deletes the source. Name collisions get a numeric suffix.
6. Results are stored in the DataStore and printed as a summary.

## 10. Data Management and Persistence

All state lives in the in-memory DataStore and is lost when the process exits. Nothing is persisted. The store is cleared at the beginning of each run.

## 11. Usage Instructions

Run a preview first with `--dry-run`, review the planned moves in the summary, then run again without it. Put sources and targets on directories you control. Moving is not undone automatically.

## 12. Testing and Verification

```
npm test
```

This runs `node --test`, which discovers every `*.test.js` file. The tests use `node:test` and `node:assert/strict` with temporary directories from `fs.mkdtemp`, removed afterwards. They cover scanning, categorization, SHA-256 duplicate detection, path traversal rejection, collision-safe moves, dry run, invalid directories, DataStore injection and module integration. Symlink tests are skipped on systems where symlinks cannot be created.

## 13. GitHub Actions Workflow

`.github/workflows/file-organizer-test.yml` (name `File-Organizer-Test`) runs on push and pull request to `main` and on manual dispatch, on `ubuntu-latest` with Node.js 22 and a 10 minute timeout. Steps in order:

1. Checkout and Node.js setup.
2. Prepare environment: check required files and create a temporary source and target with sample files including a duplicate pair.
3. Run all tests with `node --test` (every present and future test file is discovered; a failure stops the job).
4. Run `npm start` against the temporary directories with the `quarantine` policy and a 60 second timeout.
5. Verify results: files in the expected category folders, the duplicate in `Duplicates`, empty source, nine files in the target, no errors in the output.
6. Cleanup of the temporary directory (always runs).
7. Print `Completed`, only if all previous steps succeeded.

There is no `continue-on-error`. `API_TOKEN` is an optional repository secret exposed as an environment variable; the workflow works without it.

## 14. Error Handling and Troubleshooting

- Invalid configuration, missing source or non-directory paths produce `Configuration error: ...` and exit code 2.
- Per-file problems (permissions, vanished files, unsafe paths) are recorded under `errors` in the summary and the run continues; the exit code becomes 1.
- Unhandled rejections and uncaught exceptions are logged, the organizer is stopped and the process exits with code 1.
- If the source is not writable, use `--dry-run` or fix its permissions.

## 15. Graceful Shutdown

On SIGINT or SIGTERM the organizer stops scanning, destroys open hash streams, finishes the current file and prints the summary marked as interrupted; the exit code is 130. A second signal exits immediately and a 5 second unref'd timer forces exit if shutdown stalls. No timers, streams or handles remain open otherwise.

## 16. Limitations and Important Notes

- State is in memory only; there is no undo or move journal.
- Duplicates are detected within the scanned source only, not against files already in the target.
- Symbolic links and special files are skipped.
- Categorization is by extension only, not by file content.
- The tests and workflow were written but not executed while this document was produced, so run `npm test` yourself to confirm.
