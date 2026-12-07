'use strict';
/**
 * Shared high-intensity explicit pose library (level 3–4).
 * Loads data/asb/poses_explicit.json + poses_explicit_part2.json … part25.json
 * Total target: 2000 unique poses.
 */
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..', 'data', 'asb');
const FILES = [
  path.join(ROOT, 'poses_explicit.json'),
  ...Array.from({ length: 24 }, (_, i) => path.join(ROOT, `poses_explicit_part${i + 2}.json`)),
];
let cached = null;

function fail(message) {
  throw new Error(`poses_explicit: ${message}`);
}

function readPoses(file) {
  if (!fs.existsSync(file)) return [];
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || !Array.isArray(raw.poses)) return [];
  const poses = [];
  for (const entry of raw.poses) {
    if (!entry || typeof entry !== 'object') continue;
    const id = String(entry.id || '').trim();
    const prompt = String(entry.prompt || '').replace(/\s+/g, ' ').trim();
    if (!id || !prompt) continue;
    const min = Number.isFinite(entry.min_level) ? Number(entry.min_level) : 3;
    const max = Number.isFinite(entry.max_level) ? Number(entry.max_level) : 4;
    poses.push({
      id: id.startsWith('exp:') ? id : `exp:${id}`,
      type: String(entry.type || entry._pose_class || 'present').trim().toLowerCase() || 'present',
      stage: String(entry.stage || 'explicit'),
      prompt,
      framing: String(entry.framing || 'full_body'),
      framing_tech: String(entry.framing_tech || entry.framing || ''),
      camera_angle: String(entry.camera_angle || 'eye_level'),
      min_level: min,
      max_level: max,
      _pose_class: String(entry._pose_class || entry.type || 'present'),
      _source: 'explicit_library',
    });
  }
  return poses;
}

function load() {
  if (cached) return cached;
  const poses = FILES.flatMap(readPoses);
  if (!poses.length) fail('no usable poses found');
  const seen = new Set();
  const unique = [];
  for (const p of poses) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    unique.push(p);
  }
  cached = { version: 6, poses: unique };
  return cached;
}

function clearCache() { cached = null; }
function forLevel(levelId) {
  const lv = Math.max(0, Math.min(4, Number(String(levelId).replace('level_', '')) || 0));
  return load().poses.filter((pose) => lv >= pose.min_level && lv <= pose.max_level);
}
function all() { return load().poses.slice(); }
function count() { return load().poses.length; }

module.exports = { DATA_FILE: FILES[0], load, clearCache, forLevel, all, count };
