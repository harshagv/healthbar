// Lays out the extension the way the release zip does, in a folder of its own.
import { constants, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { temporaryFolder } from './temporary.mjs';

const EXTENSION = fileURLToPath(new URL('../../../', import.meta.url));
const BUNDLE = 'src/vendor/vision_bundle.mjs';

export const modelsAreMissing = !existsSync(join(EXTENSION, BUNDLE)) &&
  'src/vendor is empty: run extensions/snap-vanish/scripts/fetch-vendor.sh first';

/**
 * Stand-ins touch nothing but src/vendor, which is not this project's code:
 *   missing        as if fetch-vendor.sh had never run
 *   slow           MediaPipe takes SLOW_MODELS ms to load, as on a weak laptop
 *   scripted hand  real segmenter, but see in-page/scripted-hand.js
 */
const SLOW_MODELS = 8000;

export function stageExtension(models) {
  const folder = temporaryFolder('extension');
  for (const part of ['manifest.json', 'icons', 'src']) {
    cpSync(join(EXTENSION, part), join(folder, part), { recursive: true, mode: constants.COPYFILE_FICLONE });
  }
  const rewriteBundle = (rewrite) => {
    const file = join(folder, BUNDLE);
    writeFileSync(file, rewrite(readFileSync(file, 'utf8')));
  };
  if (models === 'missing') {
    rmSync(join(folder, 'src/vendor'), { recursive: true, force: true });   // a fresh clone has none
    mkdirSync(join(folder, 'src/vendor'));
  } else if (models === 'slow') {
    rewriteBundle((source) => `await new Promise((done) => setTimeout(done, ${SLOW_MODELS}));\n${source}`);
  } else if (models === 'scripted hand') {
    const script = readFileSync(new URL('in-page/scripted-hand.js', import.meta.url), 'utf8');
    rewriteBundle((source) => `${source.replace(/(\w+) as HandLandmarker/, '$1 as RealHandLandmarker')}\n${script}`);
  }
  return folder;
}
