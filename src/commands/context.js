import fsp from 'node:fs/promises';
import path from 'node:path';
import { CdpClient } from '../core/cdp.js';
import { ExtensionController, readManifestMetadata } from '../core/extension-controller.js';
import { resolveRunningBrowser } from '../core/session.js';
import { CliError, errorMessage } from '../utils/errors.js';
import { expandHome } from '../utils/fs.js';

export function isSwSelector(selector) {
  const lower = String(selector || 'sw').trim().toLowerCase();
  return lower === 'sw' || lower === 'service_worker' || lower === 'service-worker' || lower === 'background';
}

export async function validateExtensionDir(rawDir) {
  const extensionDir = path.resolve(expandHome(rawDir));

  let stats;
  try {
    stats = await fsp.stat(extensionDir);
  } catch {
    throw new CliError(`Extension directory does not exist: ${extensionDir}`);
  }
  if (!stats.isDirectory()) {
    throw new CliError(`Extension path is not a directory: ${extensionDir}`);
  }

  let realExtensionDir;
  try {
    realExtensionDir = await fsp.realpath(extensionDir);
  } catch (error) {
    throw new CliError(`Failed to resolve extension directory: ${errorMessage(error)}`);
  }

  const manifestPath = path.join(realExtensionDir, 'manifest.json');
  let manifestSource;
  try {
    manifestSource = await fsp.readFile(manifestPath, 'utf8');
  } catch {
    throw new CliError(`Extension directory is missing manifest.json: ${extensionDir}`);
  }

  try {
    JSON.parse(manifestSource.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new CliError(`manifest.json is not valid JSON: ${error.message}`);
  }

  return { extensionDir, realExtensionDir };
}

async function resolveOptionalDir(rawDir) {
  if (!rawDir) {
    return null;
  }
  const resolved = path.resolve(expandHome(rawDir));
  try {
    return await fsp.realpath(resolved);
  } catch {
    return resolved;
  }
}

export async function withRunningExtension(options, handler) {
  const realExtensionDir = await resolveOptionalDir(options.dir);
  const browser = await resolveRunningBrowser({
    attach: options.attach,
    profile: options.profile,
    dir: realExtensionDir,
  });

  const client = new CdpClient(browser.wsUrl);
  await client.connect();

  const controller = new ExtensionController({
    client,
    realExtensionDir: realExtensionDir || browser.extensionDir,
    extensionId: options.ext || browser.extensionId,
  });

  try {
    const extension = await controller.resolveExistingExtension();
    const manifestMetadata = await readManifestMetadata(extension.path || realExtensionDir);
    return await handler({ browser, client, controller, extension, manifestMetadata });
  } finally {
    try {
      await controller.closePage();
    } catch {
    }
    try {
      client.close();
    } catch {
    }
  }
}
