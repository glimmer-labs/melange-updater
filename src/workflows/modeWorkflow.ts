import { RuntimeInputs } from '../core/inputs';
import { redactSecrets } from '../core/redaction';
import { bumpWithMelangeTool } from '../integrations/melange';
import { PackageError, PackageMap, WorkflowContext } from './types';
import { UpdateMap } from '../types';

export interface NonPrModeResult {
  handled: boolean;
  mode: string;
  packageErrors: PackageError[];
}

export async function handleNonPrModes(
  ctx: WorkflowContext,
  inputs: RuntimeInputs,
  packages: PackageMap,
  updates: UpdateMap,
  packageErrors: PackageError[],
): Promise<NonPrModeResult> {
  const updateEntries = Object.entries(updates);

  if (updateEntries.length === 0) {
    ctx.logger.info('No updates detected.');
    if (inputs.dryRun) ctx.logger.info('Dry run mode: nothing was changed.');
    return { handled: true, mode: 'no-updates', packageErrors };
  }

  if (inputs.dryRun) {
    ctx.logger.info('Dry run enabled - the following updates would be applied:');
    ctx.logger.info(JSON.stringify(updates, null, 2));
    return { handled: true, mode: 'dry-run', packageErrors };
  }

  if (inputs.preview) {
    const errors = [...packageErrors];
    for (const [name, update] of Object.entries(updates)) {
      if (update.manual) continue;
      const pkg = packages[name];
      if (!pkg) continue;
      try {
        await bumpWithMelangeTool({
          repoPath: ctx.absRepoPath,
          packageFile: pkg.file,
          version: update.to,
          expectedCommit: update.commit,
          getBinary: () => ctx.melangeInstaller.getBinary(),
        });
      } catch (error) {
        const message = redactSecrets(error instanceof Error ? error.message : String(error));
        ctx.logger.warn(`${name}: preview bump failed: ${message}`);
        errors.push({ name, phase: 'melange bump', message });
      }
    }
    ctx.logger.info('Preview mode: updates applied locally; no branch/commit/push/PR.');
    return { handled: true, mode: 'preview', packageErrors: errors };
  }

  return { handled: false, mode: 'pr', packageErrors };
}
