'use strict';
/**
 * Toy-only pose library. Loads data/asb/poses_toys.json
 * Keep separate from explicit_poses — only mix in when a toy is selected.
 */
const fs = require('node:fs');
const path = require('node:path');
const DATA_FILE = path.join(__dirname, '..', 'data', 'asb', 'poses_toys.json');
let cached = null;

function load() {
  if (cached) return cached;
  if (!fs.existsSync(DATA_FILE)) {
    cached = { version: 1, poses: [] };
    return cached;
  }
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  const poses = [];
  for (const entry of raw.poses || []) {
    const id = String(entry.id || '').trim();
    const prompt = String(entry.prompt || '').replace(/\s+/g, ' ').trim();
    if (!id || !prompt) continue;
    poses.push({
      id: id.startsWith('toy:') ? id : `toy:${id}`,
      type: String(entry.type || entry._pose_class || 'fingering').toLowerCase(),
      stage: 'toy',
      prompt,
      framing: String(entry.framing || 'full_body'),
      camera_angle: String(entry.camera_angle || 'eye_level'),
      min_level: Number.isFinite(entry.min_level) ? entry.min_level : 3,
      max_level: Number.isFinite(entry.max_level) ? entry.max_level : 4,
      toy_category: entry.toy_category || '',
      _pose_class: String(entry._pose_class || entry.type || 'fingering'),
      _source: 'toy_library',
    });
  }
  cached = { version: raw.version || 1, poses };
  return cached;
}

function clearCache() { cached = null; }
function forLevel(levelId) {
  const lv = Math.max(0, Math.min(4, Number(String(levelId).replace('level_', '')) || 0));
  return load().poses.filter((p) => lv >= p.min_level && lv <= p.max_level);
}
function all() { return load().poses.slice(); }
function count() { return load().poses.length; }

module.exports = { DATA_FILE, load, clearCache, forLevel, all, count };
