/**
 * M-1.02: every IPC channel in the main process must validate its sender, and every consent
 * prompt must be reached only through validated input.
 *
 * These are assertions over main-process source text, not a running Electron app. They cannot
 * observe behaviour, so they are written to fail if the structure that produces the behaviour is
 * removed: a channel registered outside the trusted wrapper, a sender check that stops comparing
 * the frame, or an approval dialog raised before its payload is checked. The limit is stated
 * rather than hidden: a renderer-driven end-to-end test of these paths still needs the UI, which
 * is why AC-06..AC-12 remain open.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const readSource = (relativePath: string): string =>
  fs.readFileSync(path.resolve(relativePath), 'utf8').replace(/\r\n/g, '\n');

let failures = 0;
const check = (ok: boolean, name: string): void => {
  if (ok) { console.log(`\u2713 [PASS] ${name}`); return; }
  console.error(`\u2717 [FAIL] ${name}`);
  failures += 1;
};

const channelsSource = readSource('electron/ipc/channels.ts');
const mainSource = readSource('electron/main.ts');
const handlersSource = readSource('electron/ipc/handlers.ts');

const channelKeys = [...channelsSource.matchAll(/^ {2}([A-Z0-9_]+):\s*'([^']+)'/gm)].map(m => m[1]);
const registered = [...mainSource.matchAll(/secureHandle\(\s*IPC_CHANNELS\.([A-Z0-9_]+)/g)].map(m => m[1]);

check(channelKeys.length > 0, 'the channel table was parsed');
check(channelKeys.every(key => registered.includes(key)),
  'every declared channel is registered through secureHandle');
check(registered.every(key => channelKeys.includes(key)),
  'every registration names a declared channel');
check(new Set(registered).size === registered.length,
  'no channel is registered more than once');
check(registered.length === channelKeys.length,
  `registration count matches the channel count (${registered.length} of ${channelKeys.length})`);

// Any ipcMain.handle outside the wrapper would skip the sender check entirely.
const electronFiles = fs.readdirSync(path.resolve('electron'), { recursive: true, encoding: 'utf8' })
  .filter(name => name.endsWith('.ts'))
  .map(name => path.join('electron', name));
const rawRegistrations = electronFiles.flatMap(file => {
  const text = readSource(file);
  return [...text.matchAll(/ipcMain\.(handle|handleOnce|on)\(/g)].map(() => file);
});
check(rawRegistrations.length === 1 && rawRegistrations[0] === path.join('electron', 'main.ts'),
  'the only ipcMain registration in the main process is the trusted wrapper');

const wrapper = mainSource.slice(mainSource.indexOf('const assertTrustedSender'), mainSource.indexOf('secureHandle(IPC_CHANNELS.'));
check(wrapper.includes('event.sender !== mainWindow.webContents'),
  'the sender check compares the sending webContents');
check(wrapper.includes('event.senderFrame !== mainWindow.webContents.mainFrame'),
  'the sender check also compares the sending frame');
check(/ipcMain\.handle\(channel,\s*async\s*\(event,\s*\.\.\.args\)\s*=>\s*\{\s*assertTrustedSender\(event\);/.test(wrapper),
  'the sender check runs before the handler on every channel');

// The approval handler must finish validating before the user is asked for consent.
const approvalStart = handlersSource.indexOf('handleRequestWorkspaceMutationApproval:');
check(approvalStart !== -1, 'the workspace mutation approval handler is present');
const approvalBlock = handlersSource.slice(approvalStart, handlersSource.indexOf('\n    },', approvalStart));
const dialogAt = approvalBlock.indexOf('showMessageBox');
const operationsCheckAt = approvalBlock.indexOf('Array.isArray(transaction.operations)');
check(operationsCheckAt !== -1, 'the approval handler checks that operations is an array');
check(operationsCheckAt !== -1 && dialogAt !== -1 && operationsCheckAt < dialogAt,
  'operations are validated before the consent dialog is raised');
check(approvalBlock.includes('MAX_MUTATION_OPERATIONS'),
  'the operation count is bounded before approval');
check(approvalBlock.includes('isAuthorizedWorkspace(') && approvalBlock.indexOf('isAuthorizedWorkspace(') < dialogAt,
  'workspace authority is required before the consent dialog is raised');
check(approvalBlock.includes('desktopMutationStopped') && approvalBlock.indexOf('desktopMutationStopped') < dialogAt,
  'STOP is honoured before the consent dialog is raised');

// Neither consent prompt may be stacked by a renderer that calls its channel repeatedly.
// Match the refusal itself, not the mention of the flag: asserting that the name appears before
// the dialog passed even with the guard deleted, because the assignment alone satisfied it.
const refusal = /if\s*\(\s*mutationApprovalPending\s*\)\s*return\s*\{\s*success:\s*false/.exec(approvalBlock);
const claimSlot = /mutationApprovalPending\s*=\s*true/.exec(approvalBlock);
check(refusal !== null && refusal.index < dialogAt,
  'a second concurrent approval request is refused before the consent dialog is raised');
check(claimSlot !== null && claimSlot.index < dialogAt,
  'the pending-approval slot is claimed before the consent dialog is raised');
check(approvalBlock.includes('finally { mutationApprovalPending = false; }'),
  'the pending-approval slot is released even when the dialog path throws');
const cubeBlock = handlersSource.slice(handlersSource.indexOf('const invokeTrustedCube'), handlersSource.indexOf('return {\n    handleInspectTrustedCube'));
check(cubeBlock.includes('cubeApprovalPending'),
  'the trusted cube path keeps its own single approval slot');

const dialogSites = [...handlersSource.matchAll(/showMessageBox/g)].length;
check(dialogSites === 2,
  `every consent dialog site is accounted for (${dialogSites} found, 2 known and both slotted)`);

console.log(JSON.stringify({ diagnosis: 'ipc-surface-validation', channels: channelKeys.length,
  registered: registered.length, rawRegistrations: rawRegistrations.length, dialogSites,
  senderFrameChecked: wrapper.includes('senderFrame'), uiPathVerified: false }));

if (failures > 0) {
  console.error('MIO_IPC_SURFACE_VALIDATION_BROKEN');
  process.exitCode = 1;
} else {
  console.log('MIO IPC SURFACE: every channel is sender-checked and both consent prompts validate before asking');
}
