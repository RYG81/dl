'use strict';
const OPTIONS = require('../data/options.json');
const { framingBucket, normalizeCameraAngle, editorialBeatForShot, explicitBeatForShot, clothingForLevel, touchBeatForShot, isStoryShot } = require('./set_plan');
const proportions = require('./proportions');
const figures = require('./figures');
const setRefs = require('./set_refs');
const touchBeats = require('./touch_beats');
const photoSetStyles = require('./photo_set_styles');
const toys = require('./toys');

const CHARACTER_SHEET_VIEWS = {
  portrait: { id: 'portrait', width: 1024, height: 1024 },
  front: { id: 'front', width: 1024, height: 1536 },
  profile: { id: 'profile', width: 1024, height: 1536 },
  back: { id: 'back', width: 1024, height: 1536 },
};

// Short tag-pile equivalents of the explicit levels, used by tags_only.
const EXPLICIT_TAGS = {
  3: 'topless, bare breasts, exposed nipples, art nude, open chest, nothing covering her breasts',
  4: 'full nudity, nude art photo, bare breasts, bare hips, open body language, nothing covered, uncensored nude',
};

/**
 * EROTICA — prompt builders for one shot.
 * metart_paragraph: single continuous photograph paragraph
 * minimax_h3: one paragraph of visible content, written for MiniMax H3 Image
 * tags_only: dense tag pile
 * headshot: face-first close portrait framing
 * location_reference: an empty location-only reference photograph
 * outfit_reference: garment-only product flat lay
 * outfit_model: the selected adult model wearing the complete outfit
 */

function nounPhrase(value, noun, existing = noun) {
  const text = String(value || '').trim().replace(/\s+/g, ' ');
  return !text || new RegExp(`\\b(?:${existing})\\b`, 'i').test(text) ? text : `${text} ${noun}`;
}

/**
 * A written description can repeat itself inside one sentence - "Fair with warm undertone skin,
 * Fair warm skin, light freckles across nose" - usually because two passes of the catalog were
 * merged when the record was made. A clause that adds no word the sentence has not already
 * used is dropped: it says nothing new, and to a literal-reading encoder it says the trait
 * twice, with slightly different words, which pulls the render toward the average of both.
 */
function dedupeClauses(text) {
  return String(text)
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim().replace(/[.!?]+$/, ''))
    .filter(Boolean)
    .map((sentence) => {
      const used = new Set();
      const kept = [];
      sentence.split(/,\s*/).forEach((clause) => {
        const tokens = clause.toLowerCase().match(/[a-z']+/g) || [];
        // Keep anything short or odd: a rule that cannot parse it is not allowed to delete it.
        if (tokens.length < 2) {
          kept.push(clause);
          tokens.forEach((token) => used.add(token));
          return;
        }
        const fresh = tokens.filter((token) => !used.has(token));
        if (!fresh.length) return;
        kept.push(clause);
        tokens.forEach((token) => used.add(token));
      });
      return kept.join(', ');
    })
    .join('. ');
}

// Hair descriptors must be tied to hair: "a straight nose" or "wavy eyebrows" is not
// evidence that the model's hairstyle was already described. Reconcile simple standalone
// hair sentences against the catalog hair block, without discarding facial/identity prose.
function hairTokens(value) {
  const normalized = String(value || '').toLowerCase().replace(/\bcentre\b/g, 'center');
  const ignored = new Set(['hair', 'her', 'the', 'a', 'an', 'and', 'with', 'in', 'of', 'at', 'from', 'is', 'its', 'she', 'worn', 'styled', 'falling', 'parted', 'parting', 'to', 'into', 'for']);
  return [...new Set((normalized.match(/[a-z0-9]+/g) || []).filter((word) => word.length > 1 && !ignored.has(word)))];
}

function reconcileIdentityHair(lead, hairValue) {
  const hair = String(hairValue || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  if (!hair) return { lead, covered: false };
  const wanted = hairTokens(hair);
  const hasAll = (text) => {
    const words = new Set(hairTokens(text));
    return wanted.length > 0 && wanted.every((word) => words.has(word));
  };
  // The fully written hair block may omit the word "hair" (e.g. "Jet-black, long,
  // straight ..."). Exact inclusion is still definitive; words elsewhere are not.
  if (String(lead).toLowerCase().includes(hair.toLowerCase())) return { lead, covered: true };
  const unrelated = /\b(?:eyes?|nose|brows?|eyebrows?|lashes|lips?|mouth|cheeks?|jaw|chin|skin|complexion|woman|person|age|figure|body|breasts?|pubic|facial)\b/i;
  const headHair = /\bhair\b|\b(?:tresses|hairstyle|braids?|ponytail|pixie|updo)\b/i;
  const freeHair = /\b(?:waves?|wavy|curls?|curly)\b/i;
  let covered = false;
  const sentences = String(lead || '').split(/(?<=[.!?])\s+/).map((sentence) => {
    const clean = sentence.trim();
    const standalone = !unrelated.test(clean) && (headHair.test(clean) || (freeHair.test(clean) && /\b(?:long|short|part|parted|shoulder|bob)\b/i.test(clean)));
    if (!standalone) return clean;
    if (hasAll(clean)) { covered = true; return clean; }
    covered = true;
    const sourceWords = new Set(hairTokens(clean));
    const desiredWords = new Set(wanted);
    const groups = [
      ['short', 'long', 'medium'],
      ['black', 'brown', 'blonde', 'blond', 'auburn', 'ginger', 'red', 'grey', 'gray', 'silver'],
      ['straight', 'wavy', 'curly', 'waves', 'curls'],
      ['center', 'side'],
    ];
    const conflict = groups.some((group) => {
      const source = group.filter((word) => sourceWords.has(word));
      const desired = group.filter((word) => desiredWords.has(word));
      return source.length && desired.length && !source.some((word) => desired.includes(word));
    });
    if (conflict) return `Her hair: ${hair}.`;
    // Keep the authored sentence when it agrees; add only the missing structured details.
    // This preserves the character's prose rather than replacing a complete description
    // just because it did not mention, for example, the parting or hair texture.
    const details = hair.split(/,\s*/).map((part) => part.trim()).filter((part) =>
      hairTokens(part).some((word) => !sourceWords.has(word)))
      .map((part) => /^(?:center|centre|side)$/i.test(part) ? `${part} part` : part).join(', ');
    return `${clean.replace(/[.!?]+$/, '')}. Hair details: ${details}.`;
  });
  let next = sentences.join(' ').replace(/[.!?]+$/, '');
  if (covered) return { lead: next, covered: true };

  // In mixed sentences only replace an isolated adjective + "hair" span. Do not erase
  // a subject, face, eyes or skin from the description. The catalog is authoritative if
  // the short hair clause is incomplete or contradicts it.
  const words = '(?:jet[- ]black|blue[- ]black|dark|light|deep|medium[- ]length|shoulder[- ]length|waist[- ]length|long|short|straight|wavy|curly|loose|thick|fine|silky|glossy|natural|black|brown|blonde|blond|auburn|chestnut|ginger|red|grey|gray|silver|platinum|honey|ash)';
  const pattern = new RegExp(`\\b(?:${words}[ -]+){1,10}hair\\b`, 'i');
  const match = pattern.exec(next);
  if (match && !/\b(?:pubic|body|facial)\s*$/i.test(next.slice(0, match.index))) {
    // Look at the whole mixed sentence: qualifiers like "straight" may precede a comma.
    const sentence = next.split(/(?<=[.!?])\s+/).find((part) => part.includes(match[0])) || match[0];
    if (hasAll(sentence)) return { lead: next, covered: true };
    const description = `hair (${hair})`;
    next = next.slice(0, match.index) + description + next.slice(match.index + match[0].length);
    return { lead: next, covered: true };
  }
  return { lead: next, covered: false };
}

function identityLine(identity) {
  if (!identity) return 'an adult woman, detailed face, natural skin texture';
  // The written description is the lead, and it may carry a bust claim of its own
  // ("Curvy hourglass, full bust"): the figure policy takes the claim out, because the bust is
  // stated once, further down, in the words the policy allows.
  const chosenFigure = Boolean(identity.figure_id) && identity.figure_id !== figures.FALLBACK;
  const written = figures.sanitizeBody(String(identity.prompt_prefix || ''))
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '');
  const prefix = dedupeClauses(
    // A chosen body variety is the figure of this set: her record's own build words come out of
    // the lead, so the prompt states one body instead of two that disagree.
    (chosenFigure ? figures.withoutFigureClaims(written) : written),
  );
  const age = Number(identity.age);
  const ageText = Number.isFinite(age) && age >= 18 ? `${age}-year-old` : 'adult';
  const ethnicity = String(identity.ethnicity || '').trim();
  const name = String(identity.name || '').trim();
  const baseLead = prefix || [name, ageText, ethnicity, 'woman'].filter(Boolean).join(' ');
  const reconciledHair = reconcileIdentityHair(baseLead, identity.hair);
  const lead = reconciledHair.lead;
  const faceShape = String(identity.face_shape || '').trim();
  const eyeShape = String(identity.eye_shape || '').trim();
  const jaw = String(identity.jaw || '').trim();
  const chin = String(identity.chin || '').trim();
  const smile = String(identity.smile || '').trim();
  const freckles = String(identity.freckles || '').trim();
  const faceShapeText = nounPhrase(faceShape, 'face', 'face|profile|jaw');
  const eyeShapeText = nounPhrase(eyeShape, 'eyes', 'eyes?');
  const eyesText = nounPhrase(identity.eyes, 'eyes', 'eyes?');
  const jawText = nounPhrase(jaw, 'jaw', 'jaw|jawline');
  const chinText = nounPhrase(chin, 'chin');
  const smileText = nounPhrase(smile, 'smile', 'smile|expression|grin|smirk');
  const frecklesText = /^(?:none|n\/a)$/i.test(freckles)
    ? ''
    : /\bfreckles?\b/i.test(freckles) ? freckles : /^light\s+across\s+(.+)$/i.test(freckles)
      ? freckles.replace(/^light\s+across\s+(.+)$/i, 'light freckles across $1')
      : freckles ? `${freckles} freckles` : '';
  // Every descriptor belongs to one attribute of her body. The written description comes
  // first and is trusted to be complete; the structured fields only fill in the attributes it
  // leaves out. Saying her hair as "wavy with a centre part" and then again as "long, black,
  // centre part" is not more specific, it is two instructions where the frame needs one.
  const descriptors = [
    [faceShapeText, 'face_shape'],
    [eyeShapeText, 'eye_shape'],
    [eyesText, 'eyes'],
    [jawText, 'jaw'],
    [chinText, 'chin'],
    [nounPhrase(identity.cheeks, 'cheeks', 'cheek(?:s|bones)?'), 'cheeks'],
    [nounPhrase(identity.brows, 'brows', 'brows?'), 'brows'],
    [nounPhrase(identity.nose, 'nose'), 'nose'],
    [nounPhrase(identity.lips, 'lips', 'lips?'), 'lips'],
    [smileText, 'smile'],
    [frecklesText, 'freckles'],
    [identity.distinguishing, 'mark'],
    // The record's shape and detail, rebuilt through the figure policy: a size the policy
    // allows and nothing above it, whatever the catalog wrote.
    [figures.sanitizeBust(identity.breasts), 'breasts'],
    [identity.skin, 'skin'],
    [identity.hair ? `hair: ${identity.hair}` : '', 'hair'],
    [identity.body, 'body'],
    [identity.vibe || identity.overall_vibe, 'vibe'],
  ]
    .map(([value, attribute]) => [dedupeClauses(String(value || '').trim().replace(/\s+/g, ' ')), attribute])
    .filter(([value]) => Boolean(value));

  // What the written description already says. Cheap keyword tests, deliberately narrow: a
  // false positive drops a clause that was repeating something, a false negative costs one
  // short clause - so the test leans towards silence.
  const ATTRIBUTE_WORDS = {
    skin: /\b(?:skin|complexion|undertone|pores|olive|ivory|porcelain|tanned|sun-kissed)\b/i,
    eyes: /\b(?:eyes?|iris|lids?)\b/i,
    eye_shape: /\b(?:almond|round|wide[- ]set|close[- ]set|deep[- ]set|hooded|upturned|downturned|monolid|slanted|cat[- ]shaped)\b/i,
    face_shape: /\b(?:oval|round|square|heart|diamond|oblong|rectangular|triangular|long)[- ]shaped?\s+face\b|\bface shape\b/i,
    jaw: /\bjaw(?:line)?\b/i,
    chin: /\bchin\b/i,
    cheeks: /\bcheeks?(?:bones)?\b/i,
    brows: /\b(?:brows?|eyebrows?)\b/i,
    nose: /\bnose\b/i,
    lips: /\blips?\b/i,
    smile: /\b(?:smile|smiling|smirk|grin|expression)\b/i,
    freckles: /\bfreckles?\b/i,
    breasts: /\b(?:breasts?|bust|nipples?|areolae?)\b/i,
    body: /\b(?:body|figure|frame|build|slim|slender|curvy|athletic|long-limbed|petite|statuesque|voluptuous|willowy)\b/i,
    vibe: /\b(?:vibe|presence|demeanour|mysterious|composed|playful|reserved|quiet confidence)\b/i,
    mark: /\b(?:mole|beauty mark|dimple|birthmark|tattoo|scar|piercing)\b/i,
  };
  const covered = new Set(Object.keys(ATTRIBUTE_WORDS).filter((attribute) => ATTRIBUTE_WORDS[attribute].test(lead)));
  if (reconciledHair.covered) covered.add('hair');
  const seen = lead.toLowerCase();
  const unique = [...new Map(descriptors.map(([value, attribute]) => [value, attribute])).entries()];
  // The chosen body variety is stated once, in the figure sentence of a frame that shows her
  // figure; repeating it here would be two instructions for one body.
  const distinct = unique
    .filter(([value, attribute]) => !(chosenFigure && attribute === 'body'))
    .filter(([value, attribute]) => {
      const lower = value.toLowerCase();
      if (seen.includes(lower)) return false;
      if (covered.has(attribute)) return false;
      return !unique.some(([other]) => other !== value && other.toLowerCase().length > lower.length && other.toLowerCase().includes(lower));
    })
    .map(([value]) => value);
  if (!distinct.length) return lead;
  return `${lead}. Keep her recognizable identity consistent: ${distinct.join(', ')}`;
}

const {
  ZONE_BY_AESTHETIC_CATEGORY,
  pieceCoveredZones,
  coveredZonesFromWorn,
  fullyWornZones,
  translucentZonesFromWorn,
  fullyWornTranslucentZones,
} = require('./coverage');

/**
 * Zones hidden by the clothing worn at this undress level. Plans carry the
 * precomputed zones on the shot; this is the fallback for callers that build a
 * plan-free prompt, where every garment counts as worn normally.
 */
function aestheticCoverage(outfit, level) {
  const pieces = (outfit && outfit.pieces) || [];
  if (!pieces.length) return { covered: new Set(), clothed: false, sheer: new Set() };
  const hasStates = pieces.some((piece) => piece && piece.states && Object.keys(piece.states).length);
  if (!hasStates) return { covered: fullyWornZones(outfit), clothed: true, sheer: fullyWornTranslucentZones(outfit) };
  const worn = clothingForLevel(outfit, level || 'level_0');
  return {
    covered: coveredZonesFromWorn(worn.pieces),
    clothed: Boolean((worn.pieces || []).length),
    sheer: translucentZonesFromWorn(worn.pieces),
  };
}

function selectedAestheticOptions(selection, groupId) {
  const group = OPTIONS.groups.find((item) => item.id === groupId);
  if (!group) return [];
  const raw = selection && selection[groupId];
  const ids = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  return ids
    .map((id) => group.options.find((option) => option.id === id))
    .filter(Boolean)
    .map((option) => ({
      id: option.id,
      zone: option.zone || ZONE_BY_AESTHETIC_CATEGORY[option.category] || '',
      phrase: String(option.p || option.en || option.id).trim(),
    }))
    .filter((entry) => entry.phrase);
}

function selectedAestheticPhrases(selection, groupId) {
  return selectedAestheticOptions(selection, groupId).map((entry) => entry.phrase);
}

/**
 * A tattoo or piercing named by its design and its place, without its measurements.
 *
 * A detail the clothing hides still has to be named, or the next frame invents one: "some
 * tattoo under the dress" is a different tattoo in every picture. But naming the gauge, the
 * metal and the centimetres is what makes a renderer paint the thing on top of the fabric. So
 * the name is the leading part of the phrase - design, place, side - and the specs, which are
 * always the segments that carry a number, are dropped.
 */
function aestheticName(phrase) {
  const segments = String(phrase || '').split(',').map((part) => part.trim()).filter(Boolean);
  const kept = [];
  for (const segment of segments) {
    // Two segments is the most a name needs ("a small, centered septum ring"); past that the
    // phrase has moved on to describing the ink or the finish.
    if (/\d/.test(segment) || kept.join(', ').length >= 45) break;
    kept.push(segment);
  }
  return (kept.length ? kept : segments).join(', ') || String(phrase || '').trim();
}


/** Optional sex toy clause from the left-side Toys selection (any set). */
function toyDirection(selection) {
  if (!selection) return '';
  const raw = selection.toys != null ? selection.toys : selection.asb_toy;
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id) return '';
  const clause = toys.promptClause(id);
  if (!clause) return '';
  return `She is using ${clause}.`;
}

function aestheticDirection(selection, { consistent = false, covered = new Set(), clothed = false, sheer = new Set() } = {}) {
  if (!selection || !['piercings', 'tattoos'].some((id) => Object.prototype.hasOwnProperty.call(selection, id))) return '';
  const directions = [];
  let hiddenAny = false;
  let throughAny = false;
  for (const [groupId, label, noun, singular, shine] of [
    ['piercings', 'Piercings', 'piercings', 'piercing', 'metal'],
    ['tattoos', 'Tattoos', 'tattoos', 'tattoo', 'ink'],
  ]) {
    if (!Object.prototype.hasOwnProperty.call(selection, groupId)) continue;
    const entries = selectedAestheticOptions(selection, groupId);
    // Bare skin, fabric you can see through, then everything the clothing really hides.
    const visible = entries.filter((entry) => !entry.zone || !covered.has(entry.zone));
    const through = entries.filter((entry) => entry.zone && covered.has(entry.zone) && sheer.has(entry.zone));
    const hiddenEntries = entries.filter((entry) => entry.zone && covered.has(entry.zone) && !sheer.has(entry.zone));
    const hidden = hiddenEntries.length;
    if (hidden > 0) hiddenAny = true;
    if (through.length) throughAny = true;
    // Covered is not the same as absent. "No visible piercings" reads as a woman who has none,
    // which then contradicts the same set's nude frames where her navel ring is listed - so a
    // covered detail is named and placed under the fabric instead of being denied.
    // Covered is not the same as absent: "No visible piercings" reads as a woman who has none,
    // and then contradicts the frames of the same set where the piercing shows. The detail
    // itself is not repeated here either - naming the gauge and the metal is what makes a
    // renderer put it on top of the fabric. The group goes under the clothing, and the frame
    // that undresses to it gets the description.
    // The same detail, in the same place, on the same side, in every frame - including the
    // frames that hide it. A hidden detail that is not named reads as absent, and an absent
    // detail is one the next frame is free to invent in its own design and its own place.
    const hiddenNames = hiddenEntries.map((entry) => aestheticName(entry.phrase)).join('; ');
    const hiddenText = hidden
      ? `The same ${hidden === 1 ? singular : noun} as in every other frame of this set (${hiddenNames}) `
        + `${hidden === 1 ? 'stays' : 'stay'} under the clothing here: the garment stays closed over `
        + `${hidden === 1 ? 'it' : 'them'}, nothing shows through, and nothing is opened to reveal `
        + `${hidden === 1 ? 'it' : 'them'}.`
      : '';
    if (!entries.length) {
      directions.push(`No visible ${noun}.`);
    } else if (!visible.length && !through.length) {
      directions.push(hiddenText);
    } else {
      const parts = [];
      if (visible.length) {
        parts.push(
          `${label}: ${visible.map((entry) => entry.phrase).join('; ')}. ` +
          (consistent ? 'Keep these exact details and placements consistent in every view; add no others.' : 'Show only these selected details; add no others.') +
          (hidden > 0 ? ` ${hiddenText}` : ''),
        );
      }
      if (through.length) {
        // Behind sheer fabric the detail is not bare and not gone: it reads as a soft impression.
        parts.push(
          `${label} under the sheer fabric: ${through.map((entry) => entry.phrase).join('; ')}. ` +
          `The fabric stays closed, and each ${singular} shows only as a faint impression through it, ` +
          `enough to place the shape and a soft glint of ${shine}, with no bare skin where the fabric covers.` +
          (hidden > 0 ? ` ${hiddenText}` : ''),
        );
      }
      directions.push(parts.join(' '));
    }
  }
  if (hiddenAny || throughAny) {
    directions.push(
      throughAny
        ? 'Never open a hole, cut-out or gap in a garment to reveal a piercing or tattoo, and keep anything under sheer fabric to the faint impression described.'
        : 'Never render a piercing or tattoo through fabric, and never open a hole, cut-out or gap in a garment to reveal one.',
    );
  }
  return directions.join(' ');
}

/**
 * The hand gesture this frame was given, or none.
 *
 * A studio set does not stop dressing the frame when the wardrobe does: the frames after the bra
 * are where her own hands find the skin that has just been uncovered, and the tease has the
 * quieter version of the same gesture over the fabric. `data/asb/touch_beats.json` holds the
 * policy and lib/touch_beats.js decides - against this frame's own wardrobe (so a pinned state
 * that puts the bra back on silences it), against the pose (a body whose hands are already
 * braced or holding a thigh gets no third hand) and against the explicit direction the frame is
 * about to be given.
 */
function touchBeatFor(plan, shot) {
  return touchBeatForShot(plan, shot);
}

/** The gesture as a sentence of its own, capitalised, ready to follow the pose. */
function touchSentence(plan, shot) {
  const beat = touchBeatFor(plan, shot);
  return beat ? `${upperFirst(beat.text)}.` : '';
}

function poseSentence(shot) {
  // A catalogued pose arrives with the camera words and the ground clause of the frame family it
  // was authored in, not only with its body position: "feet clearly visible touching the ground"
  // on a pose written for a bed tells the sampler to stand her up, and the renderer splits the
  // difference. The sanitizer removes those words, and knows which surface the frame is on.
  const tidy = (text) => proportions.sanitizeFrameText(String(text || '').trim().replace(/\s+/g, ' '), { surface: shot && shot.surface });
  const direction = tidy(shot && shot.direction);
  if (direction) return `For this shot, follow the shot direction exactly: ${direction.replace(/[.!?]+$/, '')}`;
  const override = tidy(shot && shot.pose_override);
  if (override) return `For this single shot, pose her exactly as follows: ${override.replace(/[.!?]+$/, '')}`;
  const body = tidy(shot.body_emphasis) || 'full figure';
  // Location library pieces are already full pose sentences
  if (shot.pose_source === 'location_piece' && body.length > 40) {
    return body.trim().replace(/[.!?]+$/, '');
  }
  const family = shot.pose_family || 'standing';
  const map = {
    standing: `She is standing, ${body}`,
    leaning: `She is leaning, ${body}`,
    sitting: `She is sitting, ${body}`,
    kneeling: `She is kneeling, ${body}`,
    bending: `She is bent forward from the waist, ${body}`,
    edge_sit: `She is sitting on the edge, ${body}`,
    soft_lie: `She is lying, ${body}`,
    floor: `She is on the floor, ${body}`,
    vertical_support: `She is against a vertical support, ${body}`,
  };
  return map[family] || `She is ${family}, ${body}`;
}

function framingDirection(value) {
  const bucket = framingBucket(value) || 'full_body';
  const directions = {
    wide: 'Keep the whole figure readable, with room around it and the location legible.',
    full_body: 'Keep the whole figure from head to feet in frame, with headroom and the floor visible.',
    medium_full: 'Frame from mid-thigh to just above the head, with the gesture readable and no crop through a joint.',
    medium: 'Use a medium portrait from the waist up, with the face and shoulders clearly readable and comfortable headroom.',
    close_up: 'Use an intentional close portrait of the face and shoulders; keep both eyes clear and avoid accidental edge crops.',
  };
  return directions[bucket] || 'Keep the crop intentional, with natural proportions and no accidentally clipped limbs.';
}

function cameraAngleDirection(value) {
  const angle = normalizeCameraAngle(value);
  const directions = {
    eye_level: "place the camera at the model's eye height, with a neutral perspective and natural proportions",
    eye_level_front: 'place the camera at eye height, facing her squarely with natural proportions',
    three_quarter: 'place the camera at a front three-quarter angle, keeping the face and body direction legible',
    profile: 'place the camera to her side for a clear profile view, without distorting the silhouette',
    slightly_low: 'place the camera just below eye height and angle it gently upward; avoid exaggerated foreshortening',
    low_angle: 'use a modest low camera angle with natural proportions and a clearly readable pose',
    slightly_high: 'place the camera just above eye height and angle it gently downward; keep the face and body proportions natural',
    high_angle: 'use a deliberate high camera position with the complete pose and its silhouette still readable',
    over_shoulder: 'place the camera behind and slightly to the side so her turned face remains visible',
    over_shoulder_rear: 'use a rear three-quarter camera position, with her face turned back into view',
    low_pov: 'place the camera low near the floor and angle it gently upward, keeping the pose legible and proportions natural',
  };
  return directions[angle] || directions.eye_level;
}

function teaseDirectionForShot(plan, shot) {
  // A shot the director scripted already carries its own mood; the automatic
  // beat would compete with it.
  if (shot.pose_override || shot.direction) return '';
  if (shot.tease_direction) return shot.tease_direction;
  const index = Number.isFinite(Number(shot.index)) ? Number(shot.index) : 0;
  const count = Number(plan.count) || (Array.isArray(plan.shots) ? plan.shots.length : 1);
  return editorialBeatForShot(index, count, shot.level, plan.seed == null ? 0 : plan.seed).direction;
}

/**
 * Explicit levels never use a face crop or a waist-up crop that could crop the
 * body out of an art-nude frame.
 */
function explicitFrameText(explicit, shot) {
  if (!explicit) return null;
  const bucket = framingBucket(shot.framing_bucket || shot.framing || shot.frame);
  if (bucket === 'close_up') {
    return {
      frame: 'tight art-nude detail frame across the chest, waist and hips, skin filling the frame',
      framing: 'stay tight on the body: chest, waist and hips fill the frame, with the face turned away or partly out of frame.',
    };
  }
  if (bucket === 'medium') {
    return {
      frame: 'medium art-nude frame from mid-thigh to just above the head, whole torso and hips inside the frame',
      framing: 'frame from mid-thigh up so the breasts, waist and hips all read, with the face still visible and natural proportions.',
    };
  }
  return null;
}

/**
 * The garment this frame has taken off her body but still holds. It is said as its own fact,
 * never inside "she wears": a prompt that lists a dress as worn and as in her hand in the same
 * breath is what makes a renderer put the dress back on in one frame and strip it in the next.
 */
function garmentNoun(piece) {
  if (!piece) return '';
  const name = String(piece.name || '').replace(/\s+/g, ' ').trim();
  // A catalog name says what to call the garment ("black sheer bra"). A generated one is
  // bookkeeping - "<outfit> · <item id>" - and is never spoken.
  if (name && !name.includes('·')) return name;
  const base = String(piece.base || name || '').replace(/\s+/g, ' ').trim();
  if (!base) return '';
  // Otherwise the head of its own description names it: "sand linen shirt dress with a full
  // button front, ..." is the dress, not the whole sentence.
  return base.split(/\s*,\s*|\s+with\s+|\s+that\s+/)[0].trim() || base;
}

// A shoe is not a garment in the same sense as a dress: it is the one thing a frame can crop
// away, and the one thing a renderer is most likely to forget when it sits at the end of a
// five-item list. The outfit already files each piece under a category, so the shoes are read
// from the data rather than guessed from the wording of the frame.
const FOOTWEAR_CATEGORY = /^(?:footwear|shoes?|boots?|sandals?|sneakers?|heels?)$/i;
const FOOTWEAR_ID = /(?:^|_)(?:shoes?|heels?|boots?|sandals?|sneakers?|mules?|stilettos?|pumps?|flats|loafers?)(?:_|$)/i;

/** Ids of the outfit pieces that go on her feet. */
function footwearIds(outfit) {
  const ids = new Set();
  for (const piece of (outfit && Array.isArray(outfit.pieces) ? outfit.pieces : [])) {
    if (!piece || !piece.id) continue;
    if (FOOTWEAR_CATEGORY.test(String(piece.category || '').trim()) || FOOTWEAR_ID.test(String(piece.id))) {
      ids.add(String(piece.id));
    }
  }
  return ids;
}

/** Does this framing show her feet? A wide or full-length frame does; a mid-thigh or tighter one does not. */
function frameShowsFeet(bucket) {
  return bucket === 'wide' || bucket === 'full_body';
}

/**
 * The wardrobe this frame actually renders: the garments, then the shoes.
 *
 * Two things go wrong when a wardrobe is read straight off the plan. A close frame is handed the
 * shoes it cannot show, and the sampler answers by widening the frame or by growing a pair of
 * feet into the crop; a full-length frame is handed its shoes as the last item of a long list,
 * and the sampler, which weights the tail least, leaves her barefoot. So the shoes come out of
 * the list: dropped when the feet are out of frame, and said in their own sentence when they are
 * in it. A frame whose feet show and whose outfit has no shoes says so, because silence there is
 * read as "she probably has shoes on".
 *
 * A piece carries its state's own phrase when it was pinned, and its base plus the clause its
 * level put it in when it came off the arc; both read the same way here, so the sentence says
 * the same thing whichever road the wardrobe came by.
 */
function wardrobeParts(plan, shot, options = {}) {
  const pieces = Array.isArray(shot && shot.clothing_pieces) ? shot.clothing_pieces : [];
  const shoesIds = footwearIds(plan && plan.outfit);
  const text = String((shot && shot.clothing_text) || '').replace(/[.!?]+$/, '').trim();
  const feetVisible = options.feetVisible !== false;
  if (!pieces.length || !shoesIds.size) {
    return { body: text, shoes: '', barefoot: false, feetVisible };
  }
  const phraseOf = (piece) => String((piece && piece.phrase) || [(piece && piece.base) || '', (piece && piece.clause) || '']
    .filter(Boolean).join(', ')).replace(/[.!?]+$/, '').trim();
  const shoes = pieces.filter((piece) => shoesIds.has(String(piece.id))).map(phraseOf).filter(Boolean).join(', ');
  const body = pieces.filter((piece) => !shoesIds.has(String(piece.id))).map(phraseOf).filter(Boolean).join(', ');
  return { body, shoes: feetVisible ? shoes : '', barefoot: feetVisible && !shoes, feetVisible };
}

/** The shoes as a sentence of their own, or the bare feet, or nothing when they are out of frame. */
function shoeSentence(parts) {
  if (parts.shoes) {
    // The clause already says "worn on both feet" when the state does; saying it again reads as
    // a second pair. What is worth saying is that both shoes are actually in the picture.
    const onFeet = /\bon (?:both|her) feet\b/i.test(parts.shoes);
    return onFeet
      ? `Her shoes are ${parts.shoes}, and both of them are clearly visible in the frame.`
      : `Her shoes are ${parts.shoes}, worn on both feet and clearly visible in the frame.`;
  }
  if (parts.barefoot) return 'Her feet are bare in this frame, with no shoes.';
  return '';
}

/** The wardrobe as plain text: the garments, then the shoes, with no verb of its own. */
function wardrobeText(plan, shot, options = {}) {
  const parts = wardrobeParts(plan, shot, options);
  return [parts.body ? `${parts.body}.` : '', shoeSentence(parts)].filter(Boolean).join(' ').trim();
}

/** The wardrobe as a sentence: "She is wearing ... . Her shoes are ..., clearly visible." */
function wardrobeSentence(plan, shot, options = {}) {
  const parts = wardrobeParts(plan, shot, options);
  const shoes = shoeSentence(parts);
  if (parts.body) return [`She is wearing ${parts.body}.`, shoes].filter(Boolean).join(' ').trim();
  if (parts.shoes) return `She is wearing nothing but her shoes: ${parts.shoes}, on her feet and clearly visible in the frame.`;
  if (parts.barefoot) return 'She is wearing no clothes in this frame, and her feet are bare.';
  return '';
}

/** True for a garment that names a pair, so the sentence around it agrees. */
function pluralGarment(garment) {
  return /\b(?:heels|shoes|pumps|sandals|sneakers|boots|slippers|socks|stockings|earrings|studs)\b/i.test(String(garment || ''));
}

function heldGarmentLine(shot) {
  const held = shot && shot.clothing_held;
  if (!held) return '';
  // A catalog name arrives capitalised ("Nude T-Shirt Bra"); inside a sentence it reads as
  // the garment it is, not as a title.
  const garment = garmentNoun(held).toLowerCase();
  if (!garment) return '';
  // Body state belongs to the frame's own coverage line, not to the garment.
  const clauses = String(held.clause || '')
    .split(/\s*,\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    // Bare skin is the coverage line's business - and the shoes' own sentence already says the
    // feet are bare when the state takes them off - so the held garment is not handed it twice.
    .filter((part) => !/\b(?:chest|breasts?|body|torso|midriff|feet|foot|barefoot)\b[^,]*\b(?:bare|visible)\b/i.test(part))
    .filter((part) => !/\bbare\s+(?:feet|foot)\b|\bbarefoot\b/i.test(part));
  const where = clauses.length ? clauses.join(', ') : 'held in one hand';
  // A garment that comes in pairs ("stiletto heels", "thigh-high socks") takes a plural verb;
  // a sentence that says "her heels is off her body" reads like a different garment entirely.
  const plural = pluralGarment(garment);
  return `Her ${garment} ${plural ? 'are' : 'is'} off her body in this frame, ${where}, and ${plural ? 'they stay' : 'it stays'} the same garment as everywhere else in the set.`;
}

/**
 * The tease is in the *step*, not in the wardrobe word: this sentence says exactly how far the
 * undressing has gone in this frame and that it goes no further, so a set reads as a strip in
 * slow motion instead of a list of states.
 */
function undressBeat(shot) {
  const pieces = Array.isArray(shot && shot.clothing_pieces) ? shot.clothing_pieces : [];
  if (!pieces.length) return '';
  const moved = pieces
    .filter((piece) => Number(piece.depth) > 0)
    .sort((a, b) => Number(b.depth) - Number(a.depth) || String(a.id).localeCompare(String(b.id)));
  if (!moved.length) return '';
  // The beat is about the move, not about the deepest garment: the dress opened two levels ago
  // is still deep, while the bra is what this frame actually shifts. The plan says which
  // garment its beat walks, so the sentence names that one.
  const walking = String((shot && shot.clothing_moving) || '');
  const lead = (walking && moved.find((piece) => String(piece.id) === walking)) || moved[0];
  const label = (garmentNoun(lead) || String(lead.name || lead.id || 'the garment')).toLowerCase().replace(/\s+/g, ' ').trim();
  const depth = Number(lead.depth);
  // Every garment in this list is still on her body - one taken off is a held garment, and
  // said separately - so the deepest step says "still on her", never "or in her hand".
  const step = depth === 1
    ? `${label} has given way by one small move, her hand still where it keeps the fabric in place, and it covers exactly what it covered before`
    : depth === 2
      ? `${label} is open but still on her, held where it covers, so this frame is the fabric giving and not anything bare`
      : `${label} has slipped clear of what it covered, still on her, and it goes no further in this frame`;
  const still = pieces.filter((piece) => Number(piece.depth) === 0).length;
  const rest = still ? ', while the rest of the outfit stays exactly as it was' : '';
  return `Undress beat: ${step}${rest}.`;
}

/**
 * MiniMax H3 Image asks for the finished frame narrated, not for camera
 * commands: these are the same framing and viewpoint choices said as the
 * picture, so the H3 style can read as prose.
 */
const H3_FRAMING = {
  wide: 'The frame is wide, with generous space around her and enough of the setting to read the room',
  full_body: 'The frame runs full length from her head to her feet, with headroom above her and floor beneath her feet',
  medium_full: 'The frame is three-quarter, cropped at mid-thigh, with her hands and the whole gesture readable',
  medium: 'The frame is a medium portrait from the waist up, with her face and shoulders clearly readable',
  close_up: 'The frame is a tight portrait of her face and shoulders, both eyes clear and nothing clipped at the edges',
};
const H3_CAMERA = {
  eye_level: "The camera stands at her eye height, so her proportions read naturally",
  eye_level_front: 'The camera faces her squarely at eye height, with her body squared to the lens',
  three_quarter: 'The camera is at a front three-quarter angle, so her face and the direction of her body both read',
  profile: 'The camera is at her side for a clean profile, with an undistorted silhouette',
  slightly_low: 'The camera sits just below eye height and tilts gently upward, without exaggerating her height',
  low_angle: 'The camera is low and looks gently up at her, with the pose still fully legible',
  slightly_high: 'The camera sits just above eye height and looks gently down, keeping her proportions natural',
  high_angle: 'The camera is high and looks down, with the whole pose and its silhouette still readable',
  over_shoulder: 'The camera is behind her and slightly to the side, so her turned face stays visible',
  over_shoulder_rear: 'The camera is at a rear three-quarter position, with her face turned back into view',
  low_pov: 'The camera is near the floor, tilted gently upward, and the pose stays legible',
};

function lowerFirst(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  if (!value) return '';
  return value.charAt(0).toLowerCase() + value.slice(1);
}

function upperFirst(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return '';
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * MiniMax H3 Image (h3-image-prompt-writing, T2I guide): one paragraph of
 * visible content, in the order a viewer reads the frame — format, framing and
 * viewpoint, the single frozen moment, wardrobe and materials, the set, the
 * light, then the palette — with no field labels and no camera commands.
 */
/**
 * The pictures this run carries, named by the role the reference pack gave them.
 * `<Picture 1>` is her identity, `<Picture 2>` her wardrobe, `<Picture 3>` the room, and a
 * chained frame's canvas comes after them - so a run that attaches four pictures still says
 * "her identity is <Picture 1>". Returns null when the run carries no roles at all, which is
 * how every text-only template and every older caller behaves.
 */
function pictureLegend(options) {
  const roles = options && options.refRoles;
  if (!roles || typeof roles !== 'object') return null;
  const identity = setRefs.pictureName(roles, 'identity');
  const outfit = setRefs.pictureName(roles, 'outfit');
  const location = setRefs.pictureName(roles, 'location');
  const continuity = setRefs.pictureName(roles, 'continuity');
  const pictures = setRefs.pictureCount(roles);
  if (!pictures) return null;
  const sentences = [];
  if (identity) sentences.push(`${identity} is her identity: the same face, facial structure, age, ethnicity, skin tone and hair.`);
  if (outfit) sentences.push(`${outfit} is her wardrobe for this set: the same garments, colours, fabric, cut, trim and fit.`);
  if (location) sentences.push(`${location} is the location: the same architecture, materials, furniture, props, colours and light as the rest of the set.`);
  // Details come in lists: one picture per selected piercing or tattoo, each named so the sampler
  // can tell a hoop from a sleeve instead of averaging them into one ornament.
  const listed = (role) => Object.keys(roles)
    .filter((key) => key === role || key.startsWith(`${role}:`))
    .sort((a, b) => roles[a] - roles[b])
    .map((key) => `<Picture ${roles[key]}>`);
  const named = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0]);
  const piercings = listed('piercings');
  if (piercings.length) sentences.push(`${named(piercings)} ${piercings.length > 1 ? 'are close details of her piercings' : 'is a close detail of a piercing'}: the same metal, placement, size and count.`);
  const tattoos = listed('tattoos');
  if (tattoos.length) sentences.push(`${named(tattoos)} ${tattoos.length > 1 ? 'are close details of her tattoos' : 'is a close detail of a tattoo'}: the same linework, placement, scale and ink.`);
  const extras = listed('extra');
  if (extras.length) sentences.push(`${named(extras)} ${extras.length > 1 ? 'are extra references' : 'is an extra reference'} for this set: borrow the styling, light and palette, not a second woman.`);
  return { sentences, identity, outfit, location, continuity, pictures };
}

function buildMinimaxH3Paragraph(plan, shot, options = {}) {
  const sentences = [];
  // identityLine() closes with an instruction ("Keep her recognizable identity
  // consistent: …"); the H3 style keeps the description and leaves the
  // instruction to the continuity sentence added to every shot of the set.
  const identity = identityLine(plan.identity)
    .replace(/Keep her recognizable identity consistent:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '')
    // The list that followed the instruction starts in lower case: a new
    // sentence begins there now.
    .replace(/([.!?] )([a-z])/g, (match, dot, letter) => dot + letter.toUpperCase());
  sentences.push(`A naturalistic editorial photograph of ${identity}.`);

  // Framing and viewpoint first: the whole picture is legible before any detail.
  const touch = touchSentence(plan, shot);
  const explicit = explicitBeatForShot(plan, shot);
  const bucket = proportions.reconcileBucket(
    framingBucket(shot.framing_bucket || shot.framing || shot.frame),
    `${shot.frame || ''} ${shot.body_emphasis || ''}`,
  ) || proportions.FALLBACK;
  if (isStoryShot(shot) && shot.story_kind !== 'activity') {
    sentences.push('The frame shows her in the water, with the setting visible; the water and its edge naturally conceal the parts below the waterline.');
  } else if (explicit && bucket === 'close_up') {
    sentences.push('The frame is tight across her chest, waist and hips, with skin filling the frame and her face turned away or partly out of it.');
  } else if (explicit && bucket === 'medium') {
    sentences.push('The frame runs from mid-thigh to just above her head, with her whole torso and hips inside it and her face still visible.');
  } else {
    sentences.push(`${H3_FRAMING[bucket] || H3_FRAMING.full_body}.`);
  }
  sentences.push(`${H3_CAMERA[normalizeCameraAngle(shot.camera_angle)] || H3_CAMERA.eye_level}.`);
  // The lens, its distance and her proportions, said once: without them the whole figure
  // drifts into a close, wide-angle frame with a large head and chest.
  sentences.push(isStoryShot(shot) && shot.story_kind !== 'activity'
    ? `The camera keeps her and the setting in natural proportion, without requiring submerged body parts to be visible. ${proportions.proportionLine()}`
    : `${proportions.perspectiveLine(bucket)} ${proportions.proportionLine()}`);
  // The pictures the frame is built from, each one named with the job it does: a reference
  // that is not given a role gets used as a composition reference instead of a fact.
  const paragraphLegend = pictureLegend(options);
  if (paragraphLegend) sentences.push(...paragraphLegend.sentences);
  // The figure the set was shot with, said in positive words wherever the frame shows it.
  const figureLine = figures.figureLine(bucket, plan.identity && plan.identity.figure_id);
  if (figureLine) sentences.push(figureLine);
  const actionLine = String(shot.action_line || '').trim();
  if (actionLine) sentences.push(actionLine);

  // The pose as the state it is in, never as an instruction.
  const direction = lowerFirst(shot.direction);
  const override = lowerFirst(shot.pose_override);
  const piece = String(shot.body_emphasis || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  if (override) sentences.push(`The pose is pinned to one moment: ${override}.`);
  else if (direction) sentences.push(`The moment is one specific instant: ${direction}.`);
  else if (shot.pose_source === 'location_piece' && piece.length > 40) sentences.push(`${upperFirst(piece)}.`);
  else sentences.push(`${poseSentence({ ...shot, direction: '', pose_override: '', pose_source: '' })}.`);

  const face = String(shot.face || '').replace(/[.!?]+$/, '').trim();
  if (face) sentences.push(`Her expression is ${face}.`);
  // What her hands are doing with the body the wardrobe just uncovered.
  if (touch) sentences.push(touch);

  // Wardrobe, its material, and the state this frame holds it in. A pinned garment
  // state is the frame's wardrobe whatever level the arc put it on: the pin is the
  // later instruction, and the arc's undress beat would only argue with it.
  const clothed = (Boolean(shot.wardrobe_pinned) || shot.level !== 'level_4') && Boolean(shot.clothing_text);
  if (clothed) {
    const wardrobe = wardrobeSentence(plan, shot, { feetVisible: frameShowsFeet(bucket) });
    sentences.push(`${wardrobe} Every garment keeps exactly that colour, fabric, cut, trim and fit.`);
    sentences.push('The fabric reads as its own material, with believable weight, seams and folds.');
    const held = heldGarmentLine(shot);
    if (held) sentences.push(held);
  } else if (explicit && explicit.coverage) {
    sentences.push(upperFirst(explicit.coverage));
  } else {
    sentences.push('She is completely nude.');
  }
  const undress = clothed && !shot.wardrobe_pinned ? String(undressBeat(shot)).replace(/^Undress beat:\s*/, '').trim() : '';
  if (undress) sentences.push(upperFirst(undress));

  // The fixed set, its light, then the palette that ties the frame together.
  const location = plan.location || null;
  const zoneLabel = String(shot.zone_desc || shot.zone_id || '').trim();
  const place = location ? [location.name || location.id, zoneLabel].filter(Boolean).join(', ') : zoneLabel || 'the location';
  const setDescription = String((location && location.description) || '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  sentences.push(`The setting is ${place}${setDescription ? `: ${setDescription}` : ''}.`);
  if (setDescription) sentences.push('Every frame of the set shows the same room, with its materials, colours and props unchanged.');
  const light = String(shot.zone_lighting || (location && location.lighting) || '').replace(/[.!?]+$/, '').trim()
    || 'soft natural daylight';
  sentences.push(`The light is ${light}, falling softly enough to keep skin texture and facial detail believable.`);
  const mood = explicit
    ? explicit.mood
    : Number(String(shot.level).replace('level_', '')) >= 2
      ? 'sensual, unhurried editorial mood'
      : 'candid, playful anticipation';
  sentences.push(`The palette and finish carry ${mood}, with natural skin texture, sharp eyes in focus and a softly receding background.`);
  sentences.push('No lettering, logos or watermarks appear, and no one else is in the frame.');
  return sentences.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * MiniMax H3 Image, edit mode: the frame is *made by editing the frame before it*, so the
 * prompt is a change list instead of a caption. It speaks the same h3-image skill's edit
 * vocabulary the reference guard uses - every supplied image is a <Picture N>, the woman in it
 * is <Subject N>, what survives is stated once as preserved, and only the delta is described -
 * and it closes by naming the step the *next* frame will take, so the set walks forward in one
 * direction instead of each frame guessing where it is in the sequence.
 *
 * `options`:
 *   previous  the picture in slot 1 is the previous frame of the set (a chained run attaches it)
 *   pictures  how many pictures are attached in total, so the identity reference is <Picture 2>
 *   refMode   'inspire' marks the extra references as weak style references, not identity
 *   previousShot / nextShot  the plan's neighbours, when the run is not contiguous
 */
function buildMinimaxH3Edit(plan, shot, options = {}) {
  const previous = options.previous === true;
  const pictures = Number(options.pictures) || 0;
  const inspire = options.refMode === 'inspire';
  const before = options.previousShot || (plan.shots && plan.shots[shot.index - 1]) || null;
  const after = options.nextShot === undefined
    ? (plan.shots && plan.shots[shot.index + 1]) || null
    : options.nextShot;
  const sentences = [];

  const identity = identityLine(plan.identity)
    .replace(/Keep her recognizable identity consistent:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/([.!?] )([a-z])/g, (match, dot, letter) => dot + letter.toUpperCase());

  const explicit = explicitBeatForShot(plan, shot);
  const bucket = proportions.reconcileBucket(
    framingBucket(shot.framing_bucket || shot.framing || shot.frame),
    `${shot.frame || ''} ${shot.body_emphasis || ''}`,
  ) || proportions.FALLBACK;
  const angle = normalizeCameraAngle(shot.camera_angle);
  const location = plan.location || null;
  const zoneLabel = String(shot.zone_desc || shot.zone_id || '').trim();
  const place = location ? [location.name || location.id, zoneLabel].filter(Boolean).join(', ') : zoneLabel || 'the location';
  const setDescription = String((location && location.description) || '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const light = String(shot.zone_lighting || (location && location.lighting) || '').replace(/[.!?]+$/, '').trim()
    || 'soft natural daylight';

  // 1. What this frame is, and which pictures are being read. A run that carries the full
  // reference set names each picture by its role; `<Picture 1>` is always her identity, so the
  // canvas a chained frame edits is whichever picture the pack put the previous frame in.
  const legend = pictureLegend(options);
  const identityPic = (legend && legend.identity) || (pictures >= 1 ? '<Picture 1>' : '');
  const canvas = (legend && legend.continuity) || '<Picture 1>';
  if (previous) {
    sentences.push(`This frame is the next frame of one continuous photo set, made by editing ${canvas}, and it keeps that picture in every way except the changes written here.`);
    if (identityPic) {
      sentences.push(`<Subject 1> is the woman in ${identityPic}, photographed in ${place}.`);
      if (legend && legend.identity !== canvas) {
        sentences.push(`${canvas} is the frame being edited, and ${identityPic} is her identity reference; where the two differ, ${canvas} is the frame.`);
      }
    } else {
      sentences.push(`<Subject 1> is the woman in ${canvas}, photographed in ${place}.`);
    }
    if (!legend && pictures >= 2 && inspire) {
      sentences.push('<Picture 2> is a weak style reference only: borrow its styling, palette and light, and do not copy its forms or its person.');
    } else if (!legend && pictures >= 2) {
      sentences.push('<Picture 2> is the same woman photographed on her own, and it agrees with <Picture 1>; where the two differ, <Picture 1> is the frame being edited.');
    }
    if (legend) sentences.push(...legend.sentences.filter((line) => !line.startsWith(legend.identity)));
    // The skill's non-repetition rule: a fully preserved subject is named and then left alone.
    // Her face, body and hair are in the picture the frame is built from, so describing them
    // again would only invite the model to redraw them.
    sentences.push('<Subject 1> is fully preserved: the same face, facial structure, age, ethnicity, skin tone, hair color, length, texture, parting and hairstyle, body proportions, and the same photographic finish.');
  } else if (pictures >= 1) {
    sentences.push(`This is the first frame of one continuous photo set, and ${identityPic || '<Picture 1>'} is the woman's identity reference for it.`);
    sentences.push(`<Subject 1> is the woman in ${identityPic || '<Picture 1>'}: ${identity}, photographed in ${place}.`);
    if (legend) sentences.push(...legend.sentences.filter((line) => !line.startsWith(legend.identity)));
    if (options.initialPose) sentences.push('<Picture 2> is the starting image for composition and pose, adapted to the planned pose below; use the identity, wardrobe and location references for their own roles.');
    sentences.push(`<Subject 1> is fully preserved from ${identityPic || '<Picture 1>'}: the same face, facial structure, age, ethnicity, skin tone, hair and body proportions.`);
  } else {
    sentences.push(`This is the first frame of one continuous photo set: ${identity}, photographed in ${place}.`);
  }

  // 2. The set and its light: preserved while the frame stays in the same room, described in
  // full when the plan moves her, because new content has to be authored rather than assumed.
  const sameRoom = Boolean(before && String(before.zone_id) === String(shot.zone_id));
  if (sameRoom && previous) {
    sentences.push(`The room is fully preserved: the same architecture, materials, colours and props in the same places, at the same time of day.`);
  } else {
    sentences.push(`The setting is ${place}${setDescription ? `: ${setDescription}` : ''}.`);
  }
  sentences.push(`The light is ${light}, falling as it falls in the rest of the set, soft enough to keep skin texture and facial detail believable.`);

  // 3. The framing: unchanged, or the one move this frame makes.
  const beforeBucket = before
    ? proportions.reconcileBucket(
      framingBucket(before.framing_bucket || before.framing || before.frame),
      `${before.frame || ''} ${before.body_emphasis || ''}`,
    ) || proportions.FALLBACK
    : null;
  const sameCrop = Boolean(before && beforeBucket === bucket);
  const explicitCrop = explicit && bucket === 'close_up'
    ? 'The frame is tight across her chest, waist and hips, with skin filling the frame and her face turned away or partly out of it'
    : explicit && bucket === 'medium'
      ? 'The frame runs from mid-thigh to just above her head, with her whole torso and hips inside it and her face still visible'
      : H3_FRAMING[bucket] || H3_FRAMING.full_body;
  const cropLine = explicitCrop.charAt(0).toLowerCase() + explicitCrop.slice(1);
  const angleLine = (H3_CAMERA[angle] || H3_CAMERA.eye_level);
  const afterAngle = before ? normalizeCameraAngle(before.camera_angle) : null;
  if (previous && sameCrop && angle === afterAngle) {
    sentences.push(`The camera does not move: ${cropLine}, and ${angleLine.charAt(0).toLowerCase()}${angleLine.slice(1)}.`);
  } else if (previous) {
    sentences.push(`What changes is the camera: ${cropLine}, and ${angleLine.charAt(0).toLowerCase()}${angleLine.slice(1)}.`);
    sentences.push(`${proportions.perspectiveLine(bucket)} ${proportions.proportionLine()}`);
    const movedFigure = figures.figureLine(bucket, plan.identity && plan.identity.figure_id);
    if (movedFigure) sentences.push(movedFigure);
  } else {
    sentences.push(`${H3_FRAMING[bucket] || H3_FRAMING.full_body}.`);
    sentences.push(`${H3_CAMERA[angle] || H3_CAMERA.eye_level}.`);
    sentences.push(`${proportions.perspectiveLine(bucket)} ${proportions.proportionLine()}`);
    const openedFigure = figures.figureLine(bucket, plan.identity && plan.identity.figure_id);
    if (openedFigure) sentences.push(openedFigure);
  }

  // 4. The pose and the face: the body's new moment, not a re-caption of the old one.
  const override = lowerFirst(shot.pose_override);
  const direction = lowerFirst(shot.direction);
  const piece = String(shot.body_emphasis || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const poseLine = override
    ? `Her body takes one pinned moment: ${override}`
    : direction
      ? `Her body takes one specific instant: ${direction}`
      : shot.pose_source === 'location_piece' && piece.length > 40
        ? `${upperFirst(piece)}`
        : `${poseSentence({ ...shot, direction: '', pose_override: '', pose_source: '' })}`;
  sentences.push(previous ? `The pose is what changes: ${poseLine.charAt(0).toLowerCase()}${poseLine.slice(1)}.` : `${poseLine}.`);
  const face = String(shot.face || '').replace(/[.!?]+$/, '').trim();
  if (face) sentences.push(previous ? `Her expression changes to ${face}.` : `Her expression is ${face}.`);
  // In an edit chain the hands are one more thing that moves, so they are named as a change
  // rather than as a second pose.
  const touch = touchBeatFor(plan, shot);
  if (touch) sentences.push(previous ? `The hands change too: ${lowerFirst(touch.text)}.` : `${upperFirst(touch.text)}.`);

  // 5. The wardrobe: the one step this frame takes, and nothing further.
  const clothed = (Boolean(shot.wardrobe_pinned) || shot.level !== 'level_4') && Boolean(shot.clothing_text);
  const beforeClothed = before
    ? (Boolean(before.wardrobe_pinned) || before.level !== 'level_4') && Boolean(before.clothing_text)
    : false;
  // The shoes follow each frame's own crop, so the diff names them only where they can show.
  const feetVisible = frameShowsFeet(bucket);
  const wardrobe = wardrobeText(plan, shot, { feetVisible });
  const beforeWardrobe = before ? wardrobeText(plan, before, { feetVisible }) : '';
  const sameWardrobe = Boolean(previous && clothed && beforeClothed && beforeWardrobe === wardrobe);
  const bothNude = Boolean(previous && !clothed && !beforeClothed);
  const beat = String(undressBeat(shot)).replace(/^Undress beat:\s*/, '').replace(/[.!?]+$/, '').trim();
  const nude = explicit && explicit.coverage ? upperFirst(explicit.coverage) : 'She is completely nude.';
  if (bothNude) {
    sentences.push('The body state does not change: she is still completely nude, exactly as <Picture 1> shows her, and no fabric is introduced anywhere in the frame.');
  } else if (sameWardrobe) {
    sentences.push(`The wardrobe does not change: ${wardrobe}, exactly as <Picture 1> shows it.`);
  } else if (clothed) {
    if (previous) {
      // Only the pieces that actually moved belong under "What changes". Naming the rest again
      // would ask the model to redraw garments that <Picture 1> already settles.
      const beforePieces = new Map(((before && before.clothing_pieces) || []).map((entry) => [entry.id, entry]));
      const changed = (shot.clothing_pieces || []).filter((entry) => {
        const old = beforePieces.get(entry.id);
        return !old || String(old.state || '') !== String(entry.state || '') || String(old.base || '') !== String(entry.base || '');
      });
      const changedText = changed
        .map((entry) => [entry.base, entry.clause].filter(Boolean).join(', '))
        .join(', ');
      sentences.push(changedText && changed.length < (shot.clothing_pieces || []).length
        ? `What changes is the wardrobe: ${changedText}, and it keeps the colour, fabric, cut, trim and fit <Picture 1> gives it; everything else she has on stays exactly as <Picture 1> shows it.`
        : `What changes is the wardrobe: she now wears ${wardrobe}, and every garment keeps the colour, fabric, cut, trim and fit <Picture 1> gives it.`);
    } else {
      sentences.push(`${wardrobeSentence(plan, shot, { feetVisible })} Every garment reads as its own material, with believable weight, seams and folds.`);
    }
    if (beat) sentences.push(`${upperFirst(beat)}.`);
    const held = heldGarmentLine(shot);
    if (held) sentences.push(held);
  } else {
    sentences.push(previous ? `What changes is the wardrobe: it is gone. ${nude}` : nude);
  }

  // 6. The hand-off. This is the sentence that makes the template a sequence rather than a set
  // of unrelated pictures: the frame stops exactly one step short of where the next one goes.
  if (after) {
    const nextLevel = Number(String(after.level || '').replace('level_', ''));
    const thisLevel = Number(String(shot.level || '').replace('level_', ''));
    const nextMoving = String((after && (after.clothing_moving || '')) || '');
    const nextGarment = nextMoving
      ? (() => {
        const piece = (Array.isArray(after.clothing_pieces) ? after.clothing_pieces : [])
          .find((item) => String(item.id) === nextMoving);
        return piece ? (garmentNoun(piece) || '').toLowerCase() : '';
      })()
      : '';
    if (nextGarment) {
      sentences.push(`The next frame of the set moves the ${nextGarment} on by one step, so this frame stops short of it: nothing is opened, lifted or removed beyond the single change written above.`);
    } else if (nextLevel > thisLevel) {
      sentences.push('The next frame of the set is a further step out of the wardrobe, so this frame stops where it is and uncovers nothing more.');
    } else if (!clothed) {
      sentences.push('The next frame keeps the body state exactly as it is and changes only the pose and the camera, so nothing is put back on.');
    } else {
      sentences.push('The next frame keeps this wardrobe and changes only the pose and the camera, so the wardrobe stays exactly where this frame leaves it.');
    }
  } else if (previous) {
    sentences.push(clothed
      ? 'This is the last frame of the set: the wardrobe stays where this frame leaves it, and nothing is put back on.'
      : 'This is the last frame of the set: she stays exactly as bare as this frame leaves her, and nothing is put back on.');
  }

  // 7. Everything outside the change, and the picture's own finish.
  sentences.push(previous
    ? 'Nothing else in the frame changes: no new furniture, no new light, no new person, and the same lens, palette and finish as <Picture 1>.'
    : 'The palette and finish are natural skin texture, sharp eyes in focus and a softly receding background.');
  sentences.push('No lettering, logos or watermarks appear, and no one else is in the frame.');
  return sentences.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * MetArt-style single paragraph.
 */
function buildMetartParagraph(plan, shot, options = {}) {
  const id = identityLine(plan.identity);
  const pose = poseSentence(shot);
  // The look the plan gave this frame. A catalogued pose sets the body and leaves the face
  // open, so the face beat fills it in - chosen against the gaze the pose already sets, so the
  // frame is never told to look two ways at once. A hand-written brief that says its own face
  // wins, and the plan leaves it empty.
  const face = String(shot.face || '').replace(/[.!?]+$/, '').trim();
  const faceSentence = face ? `Her expression is ${face}. ` : '';
  // Levels 3 and 4 are the art-nude half of the set. The level alone is not
  // enough: an unstated nude gets quietly covered up, so the body state and an
  // erotic beat are spelled out for those shots. A pinned garment state answers
  // the wardrobe question itself, so the nude-tail direction stays out of it.
  // The hands first: a frame that gets a gesture cannot also be told to keep her hands away
  // from her chest, so the explicit line is chosen with that in mind.
  const touch = touchBeatFor(plan, shot);
  const touchSentenceText = touch ? `${upperFirst(touch.text)}. ` : '';
  const explicit = explicitBeatForShot(plan, shot);
  // The crop decides whether the shoes belong in this frame's wardrobe at all: a mid-thigh
  // frame cannot show a shoe, and naming one pulls the camera down to it.
  const declared = framingBucket(shot.framing_bucket || shot.framing || shot.frame);
  const toldFrame = explicitFrameText(explicit, shot);
  const bucket = proportions.reconcileBucket(declared, (toldFrame && toldFrame.frame)
    || shot.frame || 'full body visible from head to toe');
  const feetVisible = frameShowsFeet(bucket);
  const wardrobe = wardrobeText(plan, shot, { feetVisible });
  const clothed = (Boolean(shot.wardrobe_pinned) || shot.level !== 'level_4') && Boolean(wardrobe);
  const garments = clothed
    ? `${wardrobeSentence(plan, shot, { feetVisible })} The garments are fixed exactly as described here: same colour, fabric, cut, trim and fit, with nothing restyled, recoloured or replaced.`
    : '';
  const bodyState = explicit ? explicit.coverage : clothed ? '' : 'She is completely nude.';
  const undress = clothed && !shot.wardrobe_pinned ? undressBeat(shot) : '';
  const held = heldGarmentLine(shot);
  const clothing = [garments, bodyState, held, undress].filter(Boolean).join(' ');
  // One framing, one lens: the pose piece may have arrived with a lens word and a negation
  // of its own ("35mm lens", "no close up, no cropped body"), and a sampler reads those as
  // instructions - the head and chest grew, the body and the room shrank. The pose text is
  // cleaned, and the frame's own lens and distance are stated once, in positive words, from
  // data/asb/proportions.json. When the text describes another crop than its label, the
  // picture the text draws wins.
  const explicitFrame = explicitFrameText(explicit, shot);
  const rawFrame = explicitFrame ? explicitFrame.frame : shot.frame || 'full body visible from head to toe';
  const frame = proportions.sanitizeFrameText(rawFrame, { maxChars: 130, surface: shot.surface }) || 'the complete figure, head to feet, in a frame that keeps her whole body and its setting in scale';
  const framing = isStoryShot(shot) && shot.story_kind !== 'activity'
    ? 'Show her in the water with the setting visible; submerged body parts may be concealed by the water and its edge.'
    : (explicitFrame ? explicitFrame.framing : framingDirection(bucket));
  const camera = cameraAngleDirection(shot.camera_angle);
  const perspective = isStoryShot(shot) && shot.story_kind !== 'activity'
    ? 'Keep her and the setting in natural proportion, without requiring submerged body parts to be visible.'
    : proportions.perspectiveLine(bucket);
  const proportion = proportions.proportionLine();
  // A frame that shows her figure also states the body the set was shot with.
  const figure = figures.figureLine(bucket, plan.identity && plan.identity.figure_id);
  // The pictures this frame carries, each one named with its job. Only a run that attached
  // them gets the line, so a text-only set never mentions a <Picture 1> it does not have.
  const legend = pictureLegend(options);
  const legendLine = legend ? ` ${legend.sentences.join(' ')}` : '';
  // The camera is set to the garment's move, not to a generic crop: say so, or the sampler
  // recomposes the frame away from the gesture the set is built around.
  const actionLine = String(shot.action_line || '').trim();
  // A pinned wardrobe is already the frame's move; an arc tease would name another one.
  const tease = explicit || shot.wardrobe_pinned ? '' : teaseDirectionForShot(plan, shot);
  const location = plan.location || null;
  const zoneLabel = String(shot.zone_desc || shot.zone_id || '').trim();
  const place = location
    ? [location.name || location.id, zoneLabel].filter(Boolean).join(', ')
    : zoneLabel || 'the location';
  // The location is a fixed set, not a suggestion: its full hand-written
  // description goes into every shot so the same rooms keep the same
  // architecture, materials and dressing from frame to frame.
  const setDescription = String((location && location.description) || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.$/, '');
  const light =
    String(shot.zone_lighting || (location && location.lighting) || '').trim() ||
    'soft natural daylight, natural sun on skin';
  const mood = photoSetStyles.moodFor(options.editorialStyle) || (explicit
    ? explicit.mood
    : Number(String(shot.level).replace('level_', '')) >= 2
      ? 'sensual, unhurried editorial mood'
      : 'candid, playful anticipation');

  return (
    `This is a photograph of ${id}. ${pose}. ${faceSentence}${touchSentenceText}${clothing} ` +
    `${frame}. Framing direction: ${framing} Camera viewpoint: ${camera}. ` +
    `${perspective} ${proportion}${figure ? ` ${figure}` : ''}${legendLine} ` +
    `${actionLine ? `${actionLine} ` : ''}` +
    `${tease ? `Editorial tease beat: ${tease} ` : ''}` +
    `${explicit ? `Explicit direction: ${explicit.direction} ${explicit.stage} ` : ''}` +
    `The background is ${place}.${setDescription ? ` The location is fixed exactly as described: ${setDescription}. Do not substitute, redecorate or restyle it, and keep its materials, colours and props identical in every shot.` : ''} The lighting is ${light}, with soft, natural falloff that keeps skin texture and facial detail believable. ` +
    `The overall composition is ${mood}, photorealistic editorial photography, natural skin texture, sharp eyes, soft background, refined art direction.`
  ).replace(/\s+/g, ' ').trim();
}

/** The framing bucket of a shot, with the pose text reconciled against its label. */
function tagBucket(shot) {
  return proportions.reconcileBucket(
    framingBucket(shot.framing_bucket || shot.framing || shot.frame),
    `${shot.frame || ''} ${shot.body_emphasis || ''}`,
  );
}

/**
 * Dense tags (Civitai-style pile).
 */
function buildTagsOnly(plan, shot) {
  const id = plan.identity || {};
  const explicit = explicitBeatForShot(plan, shot);
  const tease = explicit ? '' : teaseDirectionForShot(plan, shot);
  // A tag pile reads as tags, not as sentences: the wardrobe goes in as the garments, the shoes
  // as one more item, and a frame whose feet show with nothing on them says so.
  const wardrobe = wardrobeParts(plan, shot, { feetVisible: frameShowsFeet(tagBucket(shot)) });
  const tags = [
    '1girl',
    'solo',
    id.age ? `${id.age} years old` : null,
    id.ethnicity,
    id.hair,
    id.eyes,
    id.body,
    figures.bustTag(id),
    id.skin,
    ...(shot.direction ? [shot.direction] : shot.pose_override ? [shot.pose_override] : [shot.pose_family, shot.body_emphasis]),
    shot.face,
    (touchBeatFor(plan, shot) || {}).text,
    shot.level === 'level_4'
      ? 'completely nude, full nudity, bare breasts, bare hips, pubic area visible'
      : [wardrobe.body, wardrobe.shoes && `${wardrobe.shoes}, worn on both feet, both visible`,
        wardrobe.barefoot && 'bare feet, no shoes'].filter(Boolean).join(', '),
    explicit && EXPLICIT_TAGS[explicit.level],
    explicit && explicit.direction,
    shot.zone_desc || shot.zone_id,
    plan.location && plan.location.name,
    plan.location && plan.location.description,
    shot.zone_lighting || (plan.location && plan.location.lighting),
    proportions.sanitizeFrameText((explicitFrameText(explicit, shot) || {}).frame || shot.frame, { surface: shot.surface }),
    `Framing direction: ${(explicitFrameText(explicit, shot) || {}).framing || framingDirection(tagBucket(shot))}`,
    `Camera viewpoint: ${cameraAngleDirection(shot.camera_angle)}`,
    `${proportions.lensFor(tagBucket(shot))}mm lens`,
    'natural adult proportions, head to body in scale',
    shot.action_line,
    shot.action_piece && `caught mid-move on the ${shot.action_piece}`,
    tease && `Editorial tease beat: ${tease}`,
    shot.clothing_text && undressBeat(shot),
    heldGarmentLine(shot),
    'photorealistic',
    'natural skin texture',
    'visible pores',
    'MetArt style',
    'sharp eyes',
    'soft background',
    'professional photography',
  ]
    .filter(Boolean)
    .map((t) => String(t).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  // The tag pile repeats itself once states and level tags overlap.
  const seen = new Set();
  return tags
    .filter((tag) => {
      const key = tag.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(', ');
}

function buildHeadshotPortrait(plan, shot, options = {}) {
  const rawIdentity = plan.identity || {};
  const identity = identityLine({ ...rawIdentity, prompt_prefix: '', body: '', breasts: '' });
  const face = shot.face || 'warm, confident expression with direct eye contact';
  const poseDirection = shot.direction
    ? `Follow this shot direction within the close-up framing: ${String(shot.direction).trim()}. `
    : shot.pose_override
      ? `Follow this selected pose cue within the close-up framing: ${String(shot.pose_override).trim()}. `
      : '';
  // A catalog card shows the face, not the room: one flat colour behind it.
  const location = options.card
    ? CARD_BACKDROP
    : plan.location
      ? `${plan.location.name || plan.location.id || 'the selected location'}${shot.zone_desc ? `, ${shot.zone_desc}` : ''}`
      : 'a softly blurred neutral background';
  const light = options.card
    ? 'soft, even studio portrait lighting'
    : String(shot.zone_lighting || (plan.location && plan.location.lighting) || '').trim() || 'soft, even portrait lighting';
  return (
    `A close-up headshot portrait photograph of ${identity}. Frame from the upper chest to just above the head, with her head and shoulders filling the image. ` +
    `Keep her face centered, clearly visible and sharply focused, with both eyes in crisp focus and natural proportions. Her expression is ${face}. ${poseDirection}` +
    `The background is ${location}. The lighting is ${light}, with soft falloff and subtle eye catchlights. ` +
    `Photorealistic editorial headshot, natural skin texture with visible pores, soft background, no full-body framing.`
  );
}

function outfitDetails(plan) {
  const outfit = plan.outfit || {};
  return (Array.isArray(outfit.pieces) ? outfit.pieces : [])
    .map((piece) => {
      const description = String(piece.base || piece.description || piece.worn_phrase || piece.name || '').trim();
      const category = String(piece.category || '').trim();
      if (!description) return '';
      return category ? `${category}: ${description}` : description;
    })
    .filter(Boolean);
}

function buildCharacterSheetPrompt(plan, viewId, selection = {}) {
  const view = CHARACTER_SHEET_VIEWS[viewId];
  if (!view) throw new Error(`Unknown character-sheet view: ${viewId}`);
  const identity = identityLine(plan && plan.identity);
  const outfit = plan && plan.outfit || {};
  const garments = outfitDetails(plan || {}).join('; ') || String(outfit.name || 'a simple, fully clothed neutral studio outfit');
  const viewDescription = {
    portrait: 'A centered, front-facing head-and-shoulders portrait, with the face fully visible and sharply focused.',
    front: 'A straight-on, full-length front view, standing neutrally with arms slightly away from the torso and the entire figure visible from head to feet.',
    profile: 'A precise full-length left-facing side-profile view, with the body turned ninety degrees to camera and the complete silhouette visible from head to feet.',
    back: 'A straight-on, full-length rear view from behind, with the back of the head and body facing camera, the face not visible, and the entire figure visible from head to feet.',
  }[viewId];
  const aesthetics = aestheticDirection(selection, { ...aestheticCoverage(plan.outfit, 'level_0'), consistent: true });
  return [
    `A photorealistic studio character-reference photograph of one clearly adult woman. ${identity}.`,
    'This image is one single view in a four-view character-sheet set, not a collage. Preserve the same recognizable face, age, skin tone, body proportions, hairstyle and hair color in every view.',
    `Use the same complete outfit in every view: ${garments}. Keep it fully worn and consistent.`,
    viewDescription,
    aesthetics,
    'Use a plain, seamless warm-neutral gray studio background, soft even lighting, natural relaxed posture, and realistic anatomy. No props, no extra people, no text, no labels, and no watermark.',
  ].filter(Boolean).join(' ');
}

function buildLocationReference(plan, shot) {
  const location = plan.location || {};
  const name = String(location.name || location.id || 'the selected location').trim();
  const description = String(location.description || location.overall_description || '').trim();
  const zone = String((shot && (shot.zone_desc || shot.zone_id)) || '').trim();
  const lighting = String(location.lighting || 'soft natural daylight').trim();
  const setting = description ? `Setting details: ${description}.` : '';
  const focus = zone
    ? `Feature the selected area, ${zone}, while keeping enough of the surrounding environment visible to communicate the layout.`
    : 'Show the overall layout and defining architectural or landscape features clearly.';
  return (
    `A photorealistic, standalone reference photograph of the selected location: ${name}. ${setting} ${focus} ` +
    `Use ${lighting} and a natural, wide environmental composition with realistic materials and an uncluttered, believable space. ` +
    `The location is completely unoccupied: no people, models, mannequins, bodies, or visible body parts. ` +
    `Professional location photography, balanced exposure, natural perspective, no text or watermark.`
  ).replace(/\s+/g, ' ').trim();
}

function buildOutfitFlatLay(plan, shot) {
  const outfit = plan.outfit || {};
  const name = String(outfit.name || outfit.id || 'the selected outfit').trim();
  const pieces = outfitDetails(plan);
  const fallback = String((shot && shot.clothing_text) || '').trim();
  const garments = pieces.length
    ? `Garments in this outfit: ${pieces.join('; ')}.`
    : fallback
      ? `Garment description: ${fallback}.`
      : `Use the selected outfit name, ${name}, as the clothing reference.`;
  return (
    `A standalone product photograph of the selected outfit, ${name}. ${garments} ` +
    `Display the complete coordinated outfit as a neat top-down flat lay, with every garment fully visible and arranged separately ${CARD_BACKDROP}. ` +
    `Show realistic fabric, stitching, fit, color, and garment details with accurate product-catalog lighting. ` +
    `The clothing is not being worn: no person, model, mannequin, body, skin, hands, or limbs. No text or watermark.`
  ).replace(/\s+/g, ' ').trim();
}

function buildOutfitOnModel(plan, shot, options = {}) {
  const outfit = plan.outfit || {};
  const location = plan.location || {};
  const rawIdentity = plan.identity || {};
  const identity = identityLine({ ...rawIdentity, prompt_prefix: '', body: '', breasts: '' });
  const name = String(outfit.name || outfit.id || 'the selected outfit').trim();
  const pieces = outfitDetails(plan);
  // A lookbook card, or a single shot of this style, shows the outfit as designed - except when
  // the frame was asked for with one garment in a named state, which is the whole point of the
  // pin. In a photo set the wardrobe moves, so the frame shows the state it was planned at.
  const asCard = Boolean(options.card) || (options.wardrobeArc !== true && !shot.wardrobe_pinned);
  // This template is always a full-length look: the shoes belong in it, in their own sentence.
  const state = String(wardrobeText(plan, shot, { feetVisible: true }) || '').trim();
  const clothed = !asCard && Boolean(shot) && Boolean(state) && shot.level !== 'level_4';
  const garments = (asCard || clothed) && state ? state : pieces.length ? pieces.join('; ') : name;
  // As an outfit card the model is the hanger: one flat colour behind her, no room.
  const place = [location.name || location.id, shot && (shot.zone_desc || shot.zone_id)].filter(Boolean).join(', ') || 'a clean, softly lit studio';
  const locationDetails = String(location.description || location.overall_description || '').trim();
  const setting = options.card
    ? `The background is ${CARD_BACKDROP}: no set, no room, no furniture.`
    : locationDetails ? `The setting is ${place}. Location details: ${locationDetails}.` : `The setting is ${place}.`;
  const lighting = options.card
    ? 'soft, even studio lighting that shows the fabric true to colour'
    : String(location.lighting || 'soft, even editorial fashion lighting').trim();
  const poseDirection = shot && shot.pose_override
    ? `Follow this selected pose cue: ${String(shot.pose_override).trim()}.${clothed || asCard ? ' Keep the whole outfit visible from head to shoes.' : ''}`
    : clothed || asCard
      ? 'She stands in a relaxed, poised catalog pose with her full outfit clearly visible from head to shoes.'
      : 'She holds one relaxed, poised catalog pose, with her whole body clearly in frame from head to shoes.';
  if (asCard) {
    return (
      `A full-length, fully clothed fashion lookbook photograph of ${identity}, wearing the complete selected outfit, ${name}: ${garments}. ` +
      `${poseDirection} ${setting} ` +
      `Use ${lighting} with realistic fabric color and texture, natural proportions, and a clean editorial composition. ` +
      `Keep every garment fully worn and in place; no undressing, nudity, exposed intimate areas, or additional people. No text or watermark.`
    ).replace(/\s+/g, ' ').trim();
  }
  // One frame of the planned undress: the wardrobe state is the frame's, not the outfit's.
  const wardrobe = clothed
    ? `wearing the selected outfit, ${name}, in exactly this state: ${garments}. Every garment keeps that colour, fabric, cut and fit`
    : 'wearing nothing at all: this frame is fully nude, with no garment, fabric or covering on her body';
  const beat = clothed ? String(undressBeat(shot) || '').trim() : '';
  const heldLine = heldGarmentLine(shot);
  const limit = clothed
    ? `${beat ? `${beat} ` : ''}The wardrobe goes exactly this far in this frame and no further: nothing else comes off, nothing is put back on, and no intimate areas are revealed that the state above does not already describe.`
    : 'Nothing is worn and nothing is added: no garment, towel, sheet or prop covers her, and no one else is in the frame.';
  return (
    `A full-length fashion lookbook photograph of ${identity}, ${wardrobe}. ` +
    `${heldLine ? `${heldLine} ` : ''}${poseDirection} ${setting} ` +
    `Use ${lighting} with realistic fabric color and texture, natural proportions, and a clean editorial composition. ` +
    `${limit} No text or watermark.`
  ).replace(/\s+/g, ' ').trim();
}

/**
 * Every catalog card is a swatch, not a scene: the item alone in front of one
 * flat colour. A location reference is the single exception - there the place
 * is the card.
 */
const CARD_BACKDROP =
  'a flat, uniform, single-colour backdrop: one solid colour filling the whole frame, evenly lit, '
  + 'with no gradient, no texture, no scenery, no furniture, no floor line, no horizon and no cast shadow';

function buildPoseSilhouettePrompt(pose) {
  const cue = String(pose && pose.prompt || '').replace(/\s+/g, ' ').trim();
  if (!cue) throw new Error('Choose a pose cue before generating its silhouette.');
  return (
    `Create one clean full-body pose-reference silhouette. Use only the body orientation and limb placement from this pose cue: ${cue}. ` +
    `Ignore the setting, furniture, clothing, lighting, camera, identity, facial expression, and mood. If the cue mentions an object, translate that interaction into a similar unsupported arm or hand gesture and omit the object. ` +
    `Show a single clearly adult, non-identifying, gender-neutral mannequin as one solid, featureless charcoal shape. ` +
    `Keep the whole figure visible from head to feet, centered, with readable limb positions and clear negative space between separated limbs. ` +
    `Use a simple flat 2D vector-pictogram style on ${CARD_BACKDROP} (that colour is a warm light gray), crisp smooth edges, even lighting. ` +
    `No face, hair, clothing texture, anatomy detail, skin detail, nudity, accessories, props, extra figures, text, labels, borders, or watermark.`
  ).replace(/\s+/g, ' ').trim();
}

function selectedAestheticReference(selection = {}) {
  const groupId = String(selection.asb_aesthetic_group || '').trim();
  const savedId = String(selection.asb_aesthetic_id || '').trim();
  const parts = savedId.split('--');
  const optionId = parts.length === 2 && parts[0] === groupId ? parts[1] : savedId;
  if (!['piercings', 'tattoos'].includes(groupId) || !optionId) return null;
  const group = OPTIONS.groups.find((item) => item.id === groupId);
  const option = group && group.options.find((item) => item.id === optionId);
  return option ? { groupId, group, option } : null;
}

function buildAestheticReferencePrompt(selection = {}) {
  const selected = selectedAestheticReference(selection);
  if (!selected) throw new Error('Choose a piercing or tattoo aesthetic before generating its reference image.');
  const { groupId, option } = selected;
  const name = String(option.en || option.id).trim();
  const description = String(option.p || option.en || option.id).replace(/\s+/g, ' ').trim();
  if (groupId === 'tattoos') {
    return (
      `Create a standalone tattoo-flash design reference for the selected aesthetic, ${name}: ${description}. ` +
      `Treat any body-part or placement wording only as design guidance; translate it into one centered, clearly legible ink motif with clean linework and restrained color ${CARD_BACKDROP}. ` +
      `Show the motif by itself, the way a flash sheet shows a design: not worn, not applied to a placement surface, not a mockup on anyone. ` +
      `No skin, body part, person, mannequin, lettering, labels, frame, or watermark.`
    ).replace(/\s+/g, ' ').trim();
  }
  return (
    `Create a premium product-catalog reference for the selected piercing aesthetic, ${name}: ${description}. ` +
    `Treat any body-part or wearing-position wording only as style guidance. Show only the relevant small polished jewelry piece or matched set, arranged neatly as an isolated, unworn object ${CARD_BACKDROP}. ` +
    `Use a close, clear product composition with realistic metal finish and soft studio light. ` +
    `This is a jewelry catalog shot, not a body shot: never worn, held, or photographed on anyone. ` +
    `No skin, body part, person, mannequin, anatomy, text, labels, frame, or watermark.`
  ).replace(/\s+/g, ' ').trim();
}

/**
 * What this shot's clothing hides. Plans carry the zones per shot; an
 * outfit-on-model reference always shows the complete outfit.
 */
function shotCoverage(plan, shot, template, wardrobeArc) {
  // An outfit-on-model *card* is the outfit as designed, so it is always fully worn. The
  // same template inside a photo set is one frame of the undress and follows the state
  // that frame was planned at.
  const card = template === 'outfit_model' && !wardrobeArc;
  if (!card && shot && Array.isArray(shot.covered_zones)) {
    return {
      covered: new Set(shot.covered_zones),
      clothed: Boolean(shot.clothed),
      sheer: new Set(Array.isArray(shot.sheer_zones) ? shot.sheer_zones : []),
    };
  }
  // Plans saved before per-shot coverage existed: nothing is worn in a nude shot, everything is worn
  // in an outfit-on-model reference, and the fully worn outfit is the safe assumption in between.
  if (!card && shot && (shot.level === 'level_4' || !shot.clothing_text)) {
    return { covered: new Set(), clothed: false, sheer: new Set() };
  }
  return aestheticCoverage(plan && plan.outfit, card ? 'level_0' : shot && shot.level);
}

/**
 * The shot with its camera words cleaned: a pose piece, a director's brief or a saved plan
 * can all carry "35mm lens", "no close up" or "no cropped body", and every sampler reads
 * them literally. Cleaning here means every template sees the same shot.
 */
function cleanShotText(shot) {
  if (!shot || typeof shot !== 'object') return shot;
  const clean = (value) => (value == null ? value : proportions.sanitizeFrameText(value));
  return {
    ...shot,
    frame: clean(shot.frame),
    body_emphasis: clean(shot.body_emphasis),
    direction: clean(shot.direction),
    pose_override: clean(shot.pose_override),
    action_line: clean(shot.action_line),
  };
}

function buildShotPrompt(plan, shot, template, selection = {}, options = {}) {
  const t = template || 'metart_paragraph';
  shot = cleanShotText(shot);
  let prompt;
  if (t === 'tags_only') prompt = buildTagsOnly(plan, shot);
  else if (t === 'headshot') prompt = buildHeadshotPortrait(plan, shot, options);
  else if (t === 'location_reference') prompt = buildLocationReference(plan, shot);
  else if (t === 'outfit_reference') prompt = buildOutfitFlatLay(plan, shot);
  else if (t === 'outfit_model') prompt = buildOutfitOnModel(plan, shot, options);
  else if (t === 'minimax_h3') prompt = buildMinimaxH3Paragraph(plan, shot, options);
  else if (t === 'minimax_h3_edit') prompt = buildMinimaxH3Edit(plan, shot, options);
  else prompt = buildMetartParagraph(plan, shot, photoSetStyles.moodFor(t) ? { ...options, editorialStyle: t } : options);
  if (!['location_reference', 'outfit_reference'].includes(t)) {
    prompt += options.card
      // One card, kept in the catalog: the identity is the subject, and there is
      // no set of shots to keep consistent with it.
      ? ' This is a single catalog card: keep exactly this adult model identity - the same face, facial structure, distinctive features, age, ethnicity, skin tone, hair and body proportions - never substitute, blend or redesign her, and put nobody else in the frame.'
      : t === 'tags_only'
        ? ', same adult model throughout the photo set, identical face and facial structure, same age ethnicity skin tone, same hair color length texture parting and hairstyle, same body proportions, no identity substitution blending or redesign'
        : t === 'minimax_h3'
          ? ' The same adult model appears in every frame of the set, with the same face, facial structure, age, ethnicity, skin tone, hair color, length, texture, parting and hairstyle, and body proportions; only the pose, expression, wardrobe state, framing and setting change from shot to shot.'
          : t === 'minimax_h3_edit'
            ? ' The same adult model appears in every frame of the set, with the same face, facial structure, age, ethnicity, skin tone, hair color, length, texture, parting and hairstyle, and body proportions, and each frame is edited from the one before it so the wardrobe and the pose only ever move forward.'
          : ' Across every photo-set shot, preserve exactly this adult model identity and the same facial structure, distinctive features, age, ethnicity, skin tone, hair color, length, texture, parting and hairstyle, and body proportions; do not substitute, blend, or redesign her. Change only the planned pose, expression, wardrobe state, framing, and location.';
    const aesthetics = aestheticDirection(selection, shotCoverage(plan, shot, t, options.wardrobeArc === true));
    if (aesthetics) prompt += ` ${aesthetics}`;
    const toy = toyDirection(selection);
    if (toy) prompt += ` ${toy}`;
  }
  return prompt;
}

/**
 * AI Path: the identity, the fixed set and the aesthetic stay in the studio's
 * hands; the pose, wardrobe, camera and mood come from the free-form scene the
 * user wrote (or the local model wrote for them).
 */
function buildAiPathPrompt(plan, selection, scene) {
  const text = String(scene || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const location = plan && plan.location ? plan.location : null;
  const setDescription = String((location && location.description) || '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const lighting = String((location && location.lighting) || '').trim() || 'soft natural daylight with gentle falloff';
  let prompt = `This is a photograph of ${identityLine(plan.identity)}. ${text} `;
  if (location && location.name) {
    prompt += `The background is ${location.name}.`;
    if (setDescription) prompt += ` The location is fixed exactly as described: ${setDescription}. Do not substitute, redecorate or restyle it.`;
    prompt += ` The lighting is ${lighting}, keeping skin texture and facial detail believable. `;
  }
  prompt += 'The overall composition is photorealistic editorial photography, natural skin texture, sharp eyes, soft background, refined art direction. ';
  prompt += 'Preserve exactly this adult model identity and the same facial structure, distinctive features, age, ethnicity, skin tone, hair color, length, texture, parting and hairstyle, and body proportions; do not substitute, blend, or redesign her.';
  // The user's own words decide how much skin is bare, so only hide a selected
  // piercing or tattoo when the scene actually keeps clothing over it.
  const nude = /\b(?:nude|naked|topless|undressed|no clothing|bare breasts)\b/i.test(text);
  const coverage = nude
    ? { covered: new Set(), clothed: false, sheer: new Set() }
    : aestheticCoverage(plan.outfit, 'level_1');
  const aesthetics = aestheticDirection(selection, coverage);
  if (aesthetics) prompt += ` ${aesthetics}`;
  const toy = toyDirection(selection);
  if (toy) prompt += ` ${toy}`;
  return prompt.replace(/\s+/g, ' ').trim();
}

/**
 * The Studio Editor edit paragraph: one picture, one change. Frame one of a set is authored from
 * her identity reference; this is the other half of the same idea, for a frame that already
 * exists and is being moved on. It is written in the H3 edit guide's vocabulary so the picture
 * it edits is named once, the woman is named rather than re-described, and only the change is
 * stated - everything else is preserved by saying so, not by writing it out again.
 */
function buildAiEditPrompt({ change, subject } = {}) {
  const text = String(change || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  if (!text) return '';
  const who = String(subject || '').replace(/\s+/g, ' ').trim() || 'the woman in <Picture 1>';
  return [
    '<Picture 1> is the picture being edited, and the result keeps it in every way except the change written here.',
    `<Subject 1> is ${who}.`,
    '<Subject 1> is fully preserved: the same face, facial structure, age, ethnicity, skin tone, hair and body proportions, the same set, props and time of day, and the same lens, palette and finish.',
    `What changes is this: ${lowerFirst(text)}.`,
    'Nothing else in the frame changes: no new person, no new furniture and no lettering, logos or watermarks, and the same light unless the change above moves it.',
    'Her adult proportions stay exact and the skin texture stays believable.',
  ].join(' ');
}

function referenceGuidance(template, refMode) {
  if (template === 'minimax_h3_edit') {
    // The paragraph is written around its pictures ("<Picture 1> is the frame being edited"),
    // so a guard appended after it would name them a second time, out of order.
    return '';
  }
  if (template === 'minimax_h3') {
    // The H3 edit guide names each reference and the content it supplies, then
    // states what is preserved and what changes.
    return refMode === 'inspire'
      ? 'The supplied images serve as weak style references for this new frame: borrow their styling, palette and lighting while freely adapting the forms, and keep the model identity described above.'
      : '<Picture 1> defines the identity of the model as <Subject 1>. <Subject 1> is fully preserved in the frame: the same face, facial structure, age, ethnicity, skin tone, hair and body proportions, with only the pose, expression, wardrobe state, framing and setting changing as described above.';
  }
  if (template === 'pose_silhouette') {
    return 'Use supplied references only for broad pose direction; keep the rendered output a non-identifying, featureless silhouette.';
  }
  if (template === 'aesthetic_reference') {
    return 'Use supplied references only for the selected aesthetic object or motif; do not include a person or body part.';
  }
  if (template === 'location_reference') {
    return 'Treat supplied reference images only as guidance for the location, palette, and lighting; keep the scene unoccupied with no person or model.';
  }
  if (template === 'outfit_reference') {
    return 'Treat supplied reference images only as guidance for garment design, fabric, and color; show the clothing as a flat lay with no person or model.';
  }
  return refMode === 'inspire'
    ? 'Treat the supplied reference images as visual inspiration for styling, palette, and lighting while keeping the selected adult model identity and this shot plan unchanged.'
    : 'Use the first supplied reference image as the identity anchor and primary identity guidance. Keep exactly the same adult face, age, ethnicity, skin tone, hair, distinctive features, and body proportions across every shot; do not substitute, blend, or redesign the model. Follow this shot plan for pose, expression, wardrobe, framing, and location.';
}

function buildAllPrompts(plan, template, selection = {}, options = {}) {
  // A chain template writes every frame around the pictures the frame will carry, and the
  // picture a chained frame edits is the one before it, so each prompt is given its own span.
  const chain = options.chain === true;
  return (plan.shots || []).map((shot) => ({
    index: shot.index,
    shotId: shot.shotId || null,
    level: shot.level,
    zone_id: shot.zone_id,
    seed: shot.seed,
    prompt: buildShotPrompt(plan, shot, template, selection, {
      ...options,
      ...(chain ? { previous: shot.index > 0 } : {}),
    }),
  }));
}

module.exports = {
  CARD_BACKDROP,
  CHARACTER_SHEET_VIEWS,
  buildMetartParagraph,
  buildMinimaxH3Paragraph,
  buildTagsOnly,
  buildShotPrompt,
  buildAllPrompts,
  buildCharacterSheetPrompt,
  buildAiPathPrompt,
  buildAiEditPrompt,
  buildLocationReference,
  buildOutfitFlatLay,
  buildOutfitOnModel,
  buildPoseSilhouettePrompt,
  buildAestheticReferencePrompt,
  undressBeat,
  wardrobeText,
  footwearIds,
  frameShowsFeet,
  aestheticDirection,
  toyDirection,
  aestheticCoverage,
  pieceCoveredZones,
  ZONE_BY_AESTHETIC_CATEGORY,
  referenceGuidance,
  buildMinimaxH3Edit,
  identityLine,
};
