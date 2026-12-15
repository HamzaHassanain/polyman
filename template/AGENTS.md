# AGENTS.md

Start at [`CLAUDE.md`](./CLAUDE.md). It explains the layout, the components, and what each is for, then points to per-component references in [`instructions/`](./instructions/) — read those only when the current task touches the component they cover.

For function/interactive/communication/output-only tasks, also read the optional
local task modes section of `CLAUDE.md`. Do not treat answer directories or ZIPs
as source programs, or link a private interactor into the contestant executable.

Default to `.in`/`.out` pairs and Thai statement metadata with full coded titles from TeX; remove English.
Statement content/examples require an explicit request; see `CLAUDE.md`.

Statement default: Thai (`thai`), with the complete coded TeX title and no English
entry. Keep name-only metadata unless body/examples are explicitly requested.
`removeEnglishStatement: true` removes English remotely only after Thai saves.

User problem rules: Thai statement metadata with full coded titles; name-only by
default; never inline testlib. Never publish Polygon attachments/materials without
explicit `--attachments` (even `--all` does not publish them). Function/API,
interactive and communication graders require private random-key protection
against direct participant stdin/stdout bypass; keep keys out of public folders.
Local problemset releases go to `output/pdfs/` and per-problem ZIPs in `output/attachements/`.
See workspace `docs/ProblemGuidelines.md` for the complete user guidelines.

Local attachment archives: generate `output/attachements/<EnglishName>-Attachments.zip` only
when contestant files are required and the public folder is nonempty. Standard
tasks default to no ZIP; other task modes default to enabled. The local
`attachmentsRequired` boolean overrides selection. Each ZIP has its files at
the archive root, preserving any public subdirectories. Never create one combined ZIP.


Before a source/test push, Polyman automatically regenerates/verifies tests, runs
configured checker and validator self-tests, validates upload inputs, and compiles
the exact export. The whole problemset passes before any member uploads. Do not
bypass failures. Dry-run is a read-only comparison, not server-write verification.
Keep exact-empty checker cases locally tested; they are reported as local-only
on upload. Set `skipDuplicatedTestsValidation: true` only for intentional repeated
inputs; otherwise fix duplicates before pushing.

Upload verified testcase inputs as manual `.in` files by default. Keep generator
programs and generation scripts local unless their upload is explicitly requested.
`--all` excludes generators; `--generators` explicitly opts in. Preserve local
recipes, testcase indices, groups, points, sample metadata, and dependencies.

Keep logs, JSON command results, diagnostic histories and verification/build
reports outside release `output/`. Use the problemset's `logs/` directory and
root `report.md`; reserve `output/pdfs/` and `output/attachements/` for releases.

Name statement PDFs from the complete coded English name in the sixth
`\begin{problem}` argument. Build only public per-problem attachment ZIPs with
`polyman problemset attachments zip "<problemset>" --json` (no PDF compilation).

Public communication attachments may use a one-process sample grader that calls
Alice then Bob, with a single executable invocation from the run script. Do not
implement a public two-run relay unless explicitly requested. The official/private
grader still enforces separate fresh runs, private authentication and state
isolation; explain that distinction in the public README.

## Public attachment scripts and answer files

- Whenever attachments provide a `.sh` compile/run helper, provide the equivalent `.bat` helper for Windows. Use `.exe` for Windows executables and propagate compiler/runtime failure exit codes.
- Make `.sh` helpers compatible with macOS and Linux: use POSIX `#!/bin/sh`, LF line endings, standard utilities, and the native `c++` compiler by default with a `CXX` executable override. Avoid Bash-only syntax and GNU-only flags/utilities. Public C++ graders and templates should use standard headers.
- Quote paths and support directories with spaces. Resolve default source/executable files beside the script; resolve optional relative source arguments from the caller's working directory. Windows helpers use CRLF, `%~dp0` and disabled delayed expansion.
- Do not add any `.out` file to public `attachments/`, attachment ZIPs, or explicitly published Polygon attachment materials, including sample answers and uppercase `.OUT` variants. Keep expected answers in private `tests/` or `manual/tests/`. Public `.in` files are allowed. Polyman excludes `.out` files when packaging and exporting attachments.
- Check public helpers after extracting the ZIP. Test compiler overrides, paths with spaces and failure exit codes; test Linux execution by default. Provide the required Windows/macOS helpers, but run Windows-specific tests only when explicitly requested.
- Run helpers must inherit standard input from the terminal so users can type their testcase. Never automatically redirect `sample.in` or any other file, and do not select a default input file. Document explicit caller redirection (`sh run.sh < sample.in` or `run.bat < sample.in`) only as an optional user action.

Use `polyman problemset output update [target] --json` to rebuild PDFs, public
ZIPs and `output/drive-upload/` together; use `polyman problemset drive-upload
[target] --json` to arrange existing releases only. Targets default to the
current directory. Problems with ZIPs get a folder named with the complete
coded English TeX name (spaces retained) containing their PDF and ZIP; other
PDFs go directly at the Drive root. These commands operate locally. Preserve
managed receipts and keep diagnostic logs outside output/.

## Grader runtime failures and target verification

- Require a correct model to exit with code **0** and produce output accepted by the checker on the first test and every configured test. A runtime verdict of OK with a nonzero process exit is a failure. Compilation alone is insufficient.
- Test the exact staged/exported model, private grader, headers/resources and checker together. Include both statement/manual inputs and generated tests, plus supported newline formats. Verify random-key input/result consistency before uploading.
- Give private grader failure categories stable, documented nonzero exit codes. Separate startup/capture, stream violations, authentication, argument validation and trusted-result writes. Diagnostic messages must never expose keys, trusted input or authenticated result frames.
- Use an allowed judge working directory for Linux capture creation, with exclusive creation and immediate unlinking; do not assume global `/tmp` access. For an explicitly requested Windows target, CRT `tmpfile()`/`tmpfile_s()` may attempt the drive root. Use an exclusively created capture in an allowed working directory with correct descriptor ownership/cleanup and delete-on-close. Never replace an existing file. Preserve early input isolation and output capture before participant constructors, random-key protection and independent private/public graders.
- Reproduce capture denial, stream/descriptor failures and malformed/forged frames through fault tests. Check that valid models still exit zero and standard-I/O/constructor bypasses remain rejected. Use native Linux fault tests by default. Windows API shims/cross-compilation/execution require an explicit request; do not introduce a Windows coverage gap into Linux grader reports.
- After a grader runtime repair, use an explicitly authorized Polyman push for the grader/linked solutions and synchronized inputs, then commit and verify a fresh package. Use `--force` when recovering from a previously uploaded bad runtime. Do not declare Polygon verification complete until its model exits zero and package verification succeeds. If target access is unavailable, report the precise remaining step instead of blindly retrying.

Windows CRT behavior reference: [Microsoft tmpfile documentation](https://learn.microsoft.com/en-us/cpp/c-runtime-library/reference/tmpfile).

## Judge operating system and requested platform tests

- **Linux is the default grader/judge target.** Compile and run native Linux tests, including exact exported models, process exit codes, checker results, constructor/I/O protections and sandbox-friendly capture creation.
- Do not run Windows tests, cross-compilers, Wine or Windows API-shim simulations unless the user explicitly requests Windows testing. Do not install or search for a Windows toolchain by default, and do not report missing Windows coverage as a blocker for Linux graders.
- **Local contestant attachments:** whenever compile/run helpers are provided, include `compile.bat` and `run.bat` for Windows, plus portable `compile.sh` and `run.sh` for Linux/macOS. Keep public sample graders/headers compatible with these local helpers.
- **Official server graders:** run on Linux. Server `.bat` helpers and Windows-specific server-grader implementations are not required. Build and test the private judge on Linux; do not infer server requirements from the contestant attachment platforms.
- Providing local `.bat` files does not authorize Windows server-grader testing. Windows-specific tests remain opt-in only.
