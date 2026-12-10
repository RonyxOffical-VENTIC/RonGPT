// Registers every built-in tool. Import this module once before using the registry.
import './workspace.js';
import './terminal.js';
import './git.js';
import './web.js';
import './memory.js';
import './data.js';

export * from './registry.js';
