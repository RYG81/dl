'use strict';
/**
 * Sex toy catalogue loader.
 * data/asb/toys.json — selectable props for any set.
 */
const fs = require('node:fs');
const path = require('node:path');
const DATA_FILE = path.join(__dirname, '..', 'data', 'asb', 'toys.json');
let cached = null;

function load() {
  if (cached) return cached;
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  const toys = (raw.toys || []).map((t) => ({
    id: String(t.id || '').trim(),
    name: String(t.name || t.id),
    category: String(t.category || 'toy'),
    material: String(t.material || ''),
    color: String(t.color || ''),
    size: String(t.size || ''),
    prompt: String(t.prompt || t.name || '').trim(),
    tags: Array.isArray(t.tags) ? t.tags : [],
    use_levels: Array.isArray(t.use_levels) ? t.use_levels : [3, 4],
  })).filter((t) => t.id && t.prompt);
  cached = { version: raw.version || 1, toys };
  return cached;
}

function clearCache() { cached = null; }
function all() { return load().toys.slice(); }
function byId(id) {
  const key = String(id || '').trim();
  return load().toys.find((t) => t.id === key) || null;
}
function forLevel(levelId) {
  const lv = Math.max(0, Math.min(4, Number(String(levelId).replace('level_', '')) || 0));
  return load().toys.filter((t) => t.use_levels.includes(lv));
}
/** Prompt clause when a toy is selected for a shot. */
function promptClause(toyOrId) {
  const toy = typeof toyOrId === 'string' ? byId(toyOrId) : toyOrId;
  if (!toy || !toy.prompt) return '';
  return toy.prompt;
}
module.exports = { DATA_FILE, load, clearCache, all, byId, forLevel, promptClause };
