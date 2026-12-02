import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(projectRoot, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts');
const destination = resolve(projectRoot, 'public/excalidraw/fonts');

mkdirSync(resolve(projectRoot, 'public/excalidraw'), { recursive: true });
rmSync(destination, { recursive: true, force: true });
cpSync(source, destination, { recursive: true });
