import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Asset-budget measurement for the built web app (docs/TECHNICAL_DESIGN.md §18,
 * P6-perf-budgets, P6-perf-script). Pure measurement functions exported for
 * tests; the CLI branch runs only when the file is invoked directly:
 *
 *   node scripts/measure-assets.mjs [--root <repo-root>]
 *
 * Exit codes: 0 when budgets pass or zero custom assets (budgets not exercised),
 * 1 when any budget fails, 2 when `apps/web/.next/static` is absent — measuring
 * nothing must not look like a clean measurement.
 */

export const TRANSFER_BUDGET_BYTES = 10 * 1024 * 1024;
export const AVATAR_BUDGET_BYTES = 5 * 1024 * 1024;
export const MAX_TEXTURE_DIMENSION_PX = 2048;
export const NOT_EXERCISED_MESSAGE = 'budgets not exercised: zero custom assets';

const BUILD_OUTPUT_RELATIVE = 'apps/web/.next/static';
const PUBLIC_ASSETS_RELATIVE = 'apps/web/public';

const AVATAR_EXTENSIONS = new Set(['.glb', '.gltf', '.fbx', '.vrm']);
const TEXTURE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_HEADER_BYTES = 24;

/**
 * Reads width and height from the PNG IHDR header with no dependency: 8-byte
 * signature, 4-byte chunk length, `IHDR` type, then big-endian width and height.
 * Throws on anything that is not a PNG header so callers fail closed.
 */
export function parsePngDimensions(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < PNG_HEADER_BYTES) {
    throw new Error('not a PNG: fewer than 24 bytes, so the IHDR header cannot be read');
  }
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) {
      throw new Error('not a PNG: signature mismatch');
    }
  }
  const chunkType = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (chunkType !== 'IHDR') {
    throw new Error(`not a PNG: first chunk is ${chunkType}, expected IHDR`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) {
    throw new Error('PNG IHDR declares a zero width or height');
  }
  return { width, height };
}

function extensionOf(filePath) {
  const name = filePath.slice(filePath.lastIndexOf(sep) + 1);
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

function classify(filePath) {
  const ext = extensionOf(filePath);
  if (AVATAR_EXTENSIONS.has(ext)) return 'avatar';
  if (TEXTURE_EXTENSIONS.has(ext)) return 'texture';
  return 'other';
}

function readPngDimensions(filePath) {
  const handle = openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(PNG_HEADER_BYTES);
    const read = readSync(handle, header, 0, PNG_HEADER_BYTES, 0);
    return parsePngDimensions(header.subarray(0, read));
  } finally {
    closeSync(handle);
  }
}

function walkFiles(directory, collected) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) walkFiles(fullPath, collected);
    else if (entry.isFile()) collected.push(fullPath);
  }
}

/**
 * Walks `apps/web/.next/static` (required) and `apps/web/public` (when present)
 * under `root`, totals transfer bytes, and classifies avatars (.glb .gltf .fbx
 * .vrm), textures (.png .jpg .jpeg .webp) and other. Scaffolding — .next JS/CSS/
 * fonts/ico and public placeholder .svg — stays in `other` and is not custom art.
 */
export function measureBuiltAssets(root) {
  const rootPath = resolve(root);
  const buildOutput = join(rootPath, BUILD_OUTPUT_RELATIVE);
  if (!existsSync(buildOutput) || !statSync(buildOutput).isDirectory()) {
    throw new Error(
      `missing build output directory: ${BUILD_OUTPUT_RELATIVE} (looked under ${rootPath}); run pnpm build first`,
    );
  }

  const measuredDirectories = [BUILD_OUTPUT_RELATIVE];
  const publicDirectory = join(rootPath, PUBLIC_ASSETS_RELATIVE);
  if (existsSync(publicDirectory) && statSync(publicDirectory).isDirectory()) {
    measuredDirectories.push(PUBLIC_ASSETS_RELATIVE);
  }

  const files = [];
  for (const relativeDirectory of measuredDirectories) {
    walkFiles(join(rootPath, relativeDirectory), files);
  }
  files.sort();

  const counts = { avatars: 0, textures: 0, other: 0, customAssets: 0 };
  const bytes = { avatars: 0, textures: 0, other: 0, totalTransfer: 0 };
  const assets = [];

  for (const fullPath of files) {
    const path = relative(rootPath, fullPath).split(sep).join('/');
    const kind = classify(fullPath);
    const size = statSync(fullPath).size;
    let width = null;
    let height = null;
    let dimensionError = null;

    if (kind === 'texture') {
      if (extensionOf(fullPath) === '.png') {
        try {
          const dimensions = readPngDimensions(fullPath);
          width = dimensions.width;
          height = dimensions.height;
        } catch (error) {
          dimensionError = error instanceof Error ? error.message : String(error);
        }
      } else {
        dimensionError = `dimensions cannot be parsed for ${extensionOf(fullPath)} texture`;
      }
    }

    assets.push({ path, kind, bytes: size, width, height, dimensionError });
    bytes.totalTransfer += size;
    if (kind === 'avatar') {
      bytes.avatars += size;
      counts.avatars += 1;
    } else if (kind === 'texture') {
      bytes.textures += size;
      counts.textures += 1;
    } else {
      bytes.other += size;
      counts.other += 1;
    }
  }

  counts.customAssets = counts.avatars + counts.textures;
  return { root: rootPath, measuredDirectories, counts, bytes, assets };
}

function formatMb(byteCount) {
  return `${(byteCount / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Applies the three §18 budgets: 10 MB total transfer, 5 MB per avatar asset,
 * 2048 px maximum texture dimension. Zero custom assets (zero avatars and zero
 * textures) returns `not-exercised` with no pass or fail verdict; a texture in
 * a format whose dimensions cannot be parsed fails closed naming the file.
 */
export function budgetStatus(measurement) {
  if (
    measurement === null ||
    typeof measurement !== 'object' ||
    measurement.counts === undefined ||
    measurement.bytes === undefined ||
    !Array.isArray(measurement.assets)
  ) {
    throw new Error('budgetStatus requires a measurement returned by measureBuiltAssets');
  }

  if (measurement.counts.customAssets === 0) {
    return { status: 'not-exercised', message: NOT_EXERCISED_MESSAGE, violations: [] };
  }

  const violations = [];

  if (measurement.bytes.totalTransfer > TRANSFER_BUDGET_BYTES) {
    const largest = [...measurement.assets].sort((left, right) => right.bytes - left.bytes)[0];
    const file = largest === undefined ? 'unknown' : largest.path;
    const largestBytes = largest === undefined ? 0 : largest.bytes;
    violations.push({
      budget: 'total-transfer',
      file,
      message: `Total transfer ${formatMb(measurement.bytes.totalTransfer)} exceeds the 10 MB total transfer budget; largest offending file: ${file} (${formatMb(largestBytes)}).`,
    });
  }

  for (const asset of measurement.assets) {
    if (asset.kind === 'avatar' && asset.bytes > AVATAR_BUDGET_BYTES) {
      violations.push({
        budget: 'avatar-size',
        file: asset.path,
        message: `Avatar ${asset.path} is ${formatMb(asset.bytes)}, exceeding the 5 MB per-avatar asset budget.`,
      });
    }
    if (asset.kind !== 'texture') continue;
    if (asset.width === null || asset.height === null) {
      violations.push({
        budget: 'texture-dimensions',
        file: asset.path,
        message: `Texture ${asset.path} dimensions cannot be parsed (${asset.dimensionError ?? 'unreadable header'}); failing closed against the 2048 px texture dimension budget.`,
      });
    } else if (asset.width > MAX_TEXTURE_DIMENSION_PX || asset.height > MAX_TEXTURE_DIMENSION_PX) {
      violations.push({
        budget: 'texture-dimensions',
        file: asset.path,
        message: `Texture ${asset.path} is ${asset.width}x${asset.height} px, exceeding the 2048 px maximum texture dimension budget.`,
      });
    }
  }

  if (violations.length > 0) {
    return {
      status: 'fail',
      message: `${violations.length} asset budget violation(s)`,
      violations,
    };
  }
  return { status: 'pass', message: 'all asset budgets met', violations: [] };
}

function parseRootArgument(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--root' && argv[index + 1] !== undefined) return argv[index + 1];
    if (argument.startsWith('--root=')) return argument.slice('--root='.length);
  }
  return fileURLToPath(new URL('..', import.meta.url));
}

function runCli(argv) {
  const root = parseRootArgument(argv);
  let measurement;
  try {
    measurement = measureBuiltAssets(root);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const verdict = budgetStatus(measurement);
  const report = {
    root: measurement.root,
    measuredDirectories: measurement.measuredDirectories,
    counts: measurement.counts,
    bytes: measurement.bytes,
    budgets: {
      totalTransferBytes: TRANSFER_BUDGET_BYTES,
      avatarBytes: AVATAR_BUDGET_BYTES,
      maxTextureDimensionPx: MAX_TEXTURE_DIMENSION_PX,
    },
    status: verdict.status,
    message: verdict.message,
    violations: verdict.violations,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return verdict.status === 'fail' ? 1 : 0;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
