/**
 * @webster/cli — library surface of the `wv` command line (the binary is dist/wv.mjs, a self-contained bundle).
 * Contracts: ADR-0650.
 */
export { main, processIo, parseStdinInput, CLI_VERSION } from './cli.js';
export type { Io } from './cli.js';
export { EXIT } from './contract.js';
export type { CompileJsonOutput, CompileStatsJson, CompileStdinInput, AssetBindingJson, VerifyJsonOutput, ExitCode } from './contract.js';
export { formatDiagnostic, summarize } from './diagfmt.js';
export { selectEntry, loadDir, loadTarget } from './project.js';
export { registerOfficialStdlib } from './stdlib.js';
export { TEMPLATES } from './templates.generated.js';
