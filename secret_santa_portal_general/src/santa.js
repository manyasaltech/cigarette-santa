'use strict';

const crypto = require('node:crypto');

const INTEREST_OPTIONS = [
  'Books & Reading',
  'Coffee & Tea',
  'Tech & Gadgets',
  'Gaming',
  'Cozy & Home',
  'Music & Vinyl',
  'Art & Stationery',
  'Snacks & Gourmet',
  'Fitness & Outdoors',
  'Self-Care & Spa',
  'Movies & Pop Culture',
  'Fashion & Accessories',
  'Cooking & Baking',
  'Plants & Gardening',
  'Board Games & Puzzles',
];

const VIBE_OPTIONS = [
  'Cozy & Thoughtful',
  'Practical & Useful',
  'Fun & Quirky',
  'Edible & Treats',
  'Creative & DIY',
  'Surprise Me',
];

class ValidationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function cleanText(val, maxLen) {
  return String(val || '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function generateReceiptCode() {
  const num = crypto.randomInt(1000, 9999);
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const c1 = chars[crypto.randomInt(0, chars.length)];
  const c2 = chars[crypto.randomInt(0, chars.length)];
  return `NP-${c1}${c2}${num}`;
}

function normalizeEntryInput(body) {
  if (!body || typeof body !== 'object') {
    throw new ValidationError('Invalid submission payload.');
  }

  const fullName = cleanText(body.fullName, 100);
  const preferredName = cleanText(body.preferredName, 60);
  const contact = cleanText(body.contact, 160);
  const groupName = cleanText(body.groupName, 80);
  const extraInterests = cleanText(body.extraInterests, 300);
  const wishlist = cleanText(body.wishlist, 1000);
  const dislikesAllergies = cleanText(body.dislikesAllergies, 500);
  const vibeStyle = cleanText(body.vibeStyle, 60) || 'Surprise Me';
  const shirtSize = cleanText(body.shirtSize, 20);
  const favoriteTreat = cleanText(body.favoriteTreat, 120);
  const favoriteColor = cleanText(body.favoriteColor, 60);
  const avoidPairing = cleanText(body.avoidPairing, 120);
  const santaNote = cleanText(body.santaNote, 500);

  let interests = [];
  if (Array.isArray(body.interests)) {
    interests = body.interests
      .map((item) => cleanText(item, 50))
      .filter(Boolean)
      .slice(0, 20);
  }

  if (fullName.length < 2) {
    throw new ValidationError('Please enter your full name (at least 2 characters).');
  }
  if (contact.length < 3) {
    throw new ValidationError(
      'Please enter an email or contact handle so organizers can reach you.'
    );
  }
  if (interests.length === 0 && extraInterests.length < 2) {
    throw new ValidationError(
      'Please pick at least one interest tag or type a few hobbies.'
    );
  }
  if (wishlist.length < 3) {
    throw new ValidationError(
      'Please share at least one wish list idea or gift clue.'
    );
  }

  return {
    fullName,
    preferredName,
    contact,
    groupName,
    interests,
    extraInterests,
    wishlist,
    dislikesAllergies,
    vibeStyle,
    shirtSize,
    favoriteTreat,
    favoriteColor,
    avoidPairing,
    santaNote,
  };
}

const JUNK_TEXT_REGEX =
  /^(test(ing)?|asdf+|qwer(ty)?|zxcv+|foo|bar|baz|dummy|fake|spam|none|na|n\/a|null|nil|idk|1234+|abc+|xyz+|lol+|bruh|ok+)$/i;

function looksLikeGibberish(str) {
  const s = String(str || '').trim();
  if (!s) return false;
  if (JUNK_TEXT_REGEX.test(s)) return true;
  if (/(.)\1{4,}/.test(s)) return true;
  return false;
}

function analyzeEntriesForFlags(rows) {
  const activeRows = rows.filter((r) => r.status === 'active');

  const contactCounts = new Map();
  const nameCounts = new Map();

  for (const r of activeRows) {
    const c = r.contact.trim().toLowerCase();
    const n = r.full_name.trim().toLowerCase();
    contactCounts.set(c, (contactCounts.get(c) || 0) + 1);
    nameCounts.set(n, (nameCounts.get(n) || 0) + 1);
  }

  return rows.map((r) => {
    const flags = [];
    const interests = safeParseJsonArray(r.interests_json);
    const normContact = r.contact.trim().toLowerCase();
    const normName = r.full_name.trim().toLowerCase();
    const letterCount = (r.full_name.match(/[a-zA-Z\p{L}]/gu) || []).length;

    if (r.status === 'active') {
      if ((contactCounts.get(normContact) || 0) > 1) {
        flags.push('duplicate_contact');
      }
      if ((nameCounts.get(normName) || 0) > 1) {
        flags.push('duplicate_name');
      }
    }

    if (
      letterCount < 2 ||
      looksLikeGibberish(r.full_name) ||
      looksLikeGibberish(r.wishlist) ||
      looksLikeGibberish(r.contact.split('@')[0])
    ) {
      flags.push('looks_like_junk');
    }

    if (
      r.wishlist.trim().length < 6 &&
      interests.length === 0 &&
      r.extra_interests.trim().length < 3
    ) {
      flags.push('low_detail');
    }

    return {
      id: Number(r.id),
      receiptCode: r.receipt_code,
      fullName: r.full_name,
      preferredName: r.preferred_name,
      contact: r.contact,
      groupName: r.group_name,
      interests,
      extraInterests: r.extra_interests,
      wishlist: r.wishlist,
      dislikesAllergies: r.dislikes_allergies,
      vibeStyle: r.vibe_style,
      shirtSize: r.shirt_size,
      favoriteTreat: r.favorite_treat,
      favoriteColor: r.favorite_color,
      avoidPairing: r.avoid_pairing,
      santaNote: r.santa_note,
      status: r.status,
      junkReason: r.junk_reason,
      createdAt: r.created_at,
      flags,
      isLikelyJunk: flags.length > 0,
    };
  });
}

function safeParseJsonArray(str) {
  try {
    const parsed = JSON.parse(str || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function cryptoShuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function solveDerangement(ids, excludedByGiver, avoidMutual) {
  const n = ids.length;
  const assignedReceiver = new Map(); // giverId -> receiverId
  const usedReceivers = new Set();
  let steps = 0;
  const MAX_STEPS = 80000;

  // Build candidate lists once; shuffle each time for true randomness
  const candidatesByGiver = new Map();
  for (const gid of ids) {
    const excluded = excludedByGiver.get(gid) || new Set([gid]);
    const valid = ids.filter((rid) => !excluded.has(rid));
    if (valid.length === 0) {
      return null;
    }
    candidatesByGiver.set(gid, cryptoShuffle(valid));
  }

  function getValidRemaining(gid) {
    const base = candidatesByGiver.get(gid);
    const out = [];
    for (const rid of base) {
      if (usedReceivers.has(rid)) continue;
      if (avoidMutual && assignedReceiver.get(rid) === gid) continue;
      out.push(rid);
    }
    return out;
  }

  function backtrack() {
    steps += 1;
    if (steps > MAX_STEPS) return false;
    if (assignedReceiver.size === n) return true;

    // MRV heuristic: pick unassigned giver with fewest valid receivers
    let bestGiver = null;
    let bestChoices = null;

    for (const gid of ids) {
      if (assignedReceiver.has(gid)) continue;
      const choices = getValidRemaining(gid);
      if (choices.length === 0) return false;
      if (bestChoices === null || choices.length < bestChoices.length) {
        bestGiver = gid;
        bestChoices = choices;
        if (choices.length === 1) break;
      }
    }

    for (const rid of bestChoices) {
      assignedReceiver.set(bestGiver, rid);
      usedReceivers.add(rid);

      if (backtrack()) return true;

      assignedReceiver.delete(bestGiver);
      usedReceivers.delete(rid);
    }

    return false;
  }

  if (!backtrack()) {
    return null;
  }

  return ids.map((gid) => ({
    giverId: gid,
    receiverId: assignedReceiver.get(gid),
  }));
}

function generateSecretSantaPairings(participants, options = {}) {
  if (!Array.isArray(participants) || participants.length < 2) {
    throw new ValidationError(
      'At least 2 active participants are required to randomise Secret Santa pairs.'
    );
  }

  const ids = cryptoShuffle(participants.map((p) => p.id));
  const idSet = new Set(ids);
  const exclusions = Array.isArray(options.exclusions) ? options.exclusions : [];
  const requestedAvoidMutual =
    options.avoidMutual !== undefined ? Boolean(options.avoidMutual) : true;

  const excludedByGiver = new Map();
  for (const id of ids) {
    excludedByGiver.set(id, new Set([id]));
  }
  for (const ex of exclusions) {
    if (idSet.has(ex.giverId) && idSet.has(ex.blockedId)) {
      excludedByGiver.get(ex.giverId).add(ex.blockedId);
    }
  }

  const effectiveAvoidMutual = requestedAvoidMutual && ids.length >= 3;
  let pairs = solveDerangement(ids, excludedByGiver, effectiveAvoidMutual);
  let mutualAvoided = effectiveAvoidMutual;

  if (!pairs && effectiveAvoidMutual) {
    // Fallback if strict exclusions force a 2-person swap
    pairs = solveDerangement(ids, excludedByGiver, false);
    mutualAvoided = false;
  }

  if (!pairs) {
    throw new ValidationError(
      'Unable to find a valid Secret Santa pairing with the current exclusion rules. Try removing a restriction.'
    );
  }

  // Final defensive verification of invariants
  const giversSeen = new Set();
  const receiversSeen = new Set();
  for (const pair of pairs) {
    if (pair.giverId === pair.receiverId) {
      throw new Error('Pairing invariant failed: self-assignment detected.');
    }
    if (excludedByGiver.get(pair.giverId).has(pair.receiverId)) {
      throw new Error('Pairing invariant failed: excluded assignment detected.');
    }
    giversSeen.add(pair.giverId);
    receiversSeen.add(pair.receiverId);
  }
  if (giversSeen.size !== ids.length || receiversSeen.size !== ids.length) {
    throw new Error('Pairing invariant failed: incomplete bijection.');
  }

  return {
    pairs,
    mutualAvoided,
  };
}

function escapeCsvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildPairingsCsv(richPairs) {
  const headers = [
    'Giver Name',
    'Giver Contact',
    'Receiver Name',
    'Receiver Contact',
    'Receiver Group',
    'Receiver Interests',
    'Receiver Wishlist',
    'Receiver Dislikes/Allergies',
    'Receiver Vibe',
    'Receiver Shirt Size',
    'Receiver Favorite Treat',
    'Receiver Favorite Color',
    'Secret Note',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const pair of richPairs) {
    const r = pair.receiver;
    const g = pair.giver;
    const interestsStr = [
      ...(r.interests || []),
      r.extraInterests ? r.extraInterests : '',
    ]
      .filter(Boolean)
      .join('; ');

    lines.push(
      [
        g.fullName,
        g.contact,
        r.fullName,
        r.contact,
        r.groupName,
        interestsStr,
        r.wishlist,
        r.dislikesAllergies,
        r.vibeStyle,
        r.shirtSize,
        r.favoriteTreat,
        r.favoriteColor,
        r.santaNote,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

module.exports = {
  INTEREST_OPTIONS,
  VIBE_OPTIONS,
  ValidationError,
  generateReceiptCode,
  normalizeEntryInput,
  analyzeEntriesForFlags,
  generateSecretSantaPairings,
  buildPairingsCsv,
};
