import fs from 'node:fs/promises';
import { validateConfig } from './sync-utils.mjs';

const index = process.argv.indexOf('--config');
const configPath = index >= 0 ? process.argv[index + 1] : '';
if (!configPath) throw new Error('Usage: node validate-config.mjs --config <path>');

const config = validateConfig(JSON.parse(await fs.readFile(configPath, 'utf8')));
process.stdout.write(JSON.stringify(config) + '\n');
