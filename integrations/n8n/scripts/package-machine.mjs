import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

// Bundle the same decision logic used by the built-in-node workflow export.
const source = new URL('../../../apps/n8n/lead-intake-rehearsal/machine.mjs', import.meta.url);
const destination = new URL('../dist/nodes/FetchSandbox/leadIntakeMachine.js', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: 'leadIntakeMachine.ts',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
writeFileSync(destination, outputText);
copyFileSync(
  new URL('../nodes/FetchSandbox/FetchSandbox.node.json', import.meta.url),
  new URL('../dist/nodes/FetchSandbox/FetchSandbox.node.json', import.meta.url),
);
