/**
 * Units.gs — measurement library.
 *
 * Every quantity is normalised to a BASE unit per dimension:
 *   mass   -> g     (mg, g, kg, oz, lb)
 *   volume -> ml    (ml, cl, dl, l, tsp, tbsp, cup, fl oz, gal)
 *   count  -> pc    (pc, dozen)
 *
 * Each product can have a "content per unit" (e.g. 1 btl = 750 ml, 1 pack = 500 g). It comes from, in order:
 *   1. Products columns ContentQty + ContentUnit (set on the product form)  -> source "set"
 *   2. the Pack size text, e.g. "75cl", "500 g", "6 x 1L"                    -> source "pack size"
 *   3. a size in the product name, e.g. "Prosecco Doc 75cl"                  -> source "name"
 *   4. the Unit itself when it is a measure, e.g. Unit "kg" = 1 kg           -> source "unit"
 * The Kitchen Pull-out flow (Kitchen.gs) uses it to record leftovers in g / ml.
 */

const UNIT_BASE = { mass: 'g', volume: 'ml', count: 'pc' };

/** factor = how many base units in one of this unit. */
const UNIT_DEFS = {
  mg: { dim: 'mass', f: 0.001, label: 'mg' },
  g: { dim: 'mass', f: 1, label: 'g' }, gr: { dim: 'mass', f: 1 }, gm: { dim: 'mass', f: 1 }, gram: { dim: 'mass', f: 1 }, grams: { dim: 'mass', f: 1 }, grs: { dim: 'mass', f: 1 },
  kg: { dim: 'mass', f: 1000, label: 'kg' }, kgs: { dim: 'mass', f: 1000 }, kilo: { dim: 'mass', f: 1000 }, kilos: { dim: 'mass', f: 1000 }, kilogram: { dim: 'mass', f: 1000 },
  oz: { dim: 'mass', f: 28.3495, label: 'oz' },
  lb: { dim: 'mass', f: 453.592, label: 'lb' }, lbs: { dim: 'mass', f: 453.592 },

  ml: { dim: 'volume', f: 1, label: 'ml' }, mls: { dim: 'volume', f: 1 }, cc: { dim: 'volume', f: 1 },
  cl: { dim: 'volume', f: 10, label: 'cl' },
  dl: { dim: 'volume', f: 100, label: 'dl' },
  l: { dim: 'volume', f: 1000, label: 'L' }, lt: { dim: 'volume', f: 1000 }, ltr: { dim: 'volume', f: 1000 }, ltrs: { dim: 'volume', f: 1000 },
  liter: { dim: 'volume', f: 1000 }, litre: { dim: 'volume', f: 1000 }, liters: { dim: 'volume', f: 1000 }, litres: { dim: 'volume', f: 1000 },
  tsp: { dim: 'volume', f: 4.92892, label: 'tsp' },
  tbsp: { dim: 'volume', f: 14.7868, label: 'tbsp' },
  cup: { dim: 'volume', f: 240, label: 'cup' }, cups: { dim: 'volume', f: 240 },
  floz: { dim: 'volume', f: 29.5735, label: 'fl oz' },
  gal: { dim: 'volume', f: 3785.41, label: 'gal' },

  pc: { dim: 'count', f: 1, label: 'pc' }, pcs: { dim: 'count', f: 1 }, piece: { dim: 'count', f: 1 }, pieces: { dim: 'count', f: 1 },
  ea: { dim: 'count', f: 1 }, each: { dim: 'count', f: 1 },
  dozen: { dim: 'count', f: 12, label: 'dozen' }, doz: { dim: 'count', f: 12 },
};

/** Units offered in dropdowns, per dimension (first = base). */
const UNIT_CHOICES = {
  mass: ['g', 'kg', 'mg', 'oz', 'lb'],
  volume: ['ml', 'cl', 'dl', 'l', 'tsp', 'tbsp', 'cup', 'floz', 'gal'],
  count: ['pc', 'dozen'],
};

/** "Fl. Oz" -> "floz", "L" -> "l", "Kgs." -> "kgs" */
function unitKey_(u) { return str_(u).toLowerCase().replace(/[.\s]/g, ''); }

function unitInfo_(u) { const d = UNIT_DEFS[unitKey_(u)]; return d ? Object.assign({ key: unitKey_(u) }, d) : null; }

/** 1.5, "kg" -> { base: 1500, dim: 'mass' }. Throws on an unknown unit. */
function toBase_(qty, unit) {
  const info = unitInfo_(unit);
  if (!info) throw new Error('Unknown unit "' + unit + '". Use g, kg, ml, L, cl, oz, pc…');
  return { base: num_(qty) * info.f, dim: info.dim };
}

/** Converts between units of the same dimension. */
function convertUnit_(qty, from, to) {
  const a = unitInfo_(from), b = unitInfo_(to);
  if (!a || !b) throw new Error('Unknown unit.');
  if (a.dim !== b.dim) throw new Error('Cannot convert ' + a.dim + ' (' + from + ') to ' + b.dim + ' (' + to + ').');
  return num_(qty) * a.f / b.f;
}

function roundQty_(n, dp) { const p = Math.pow(10, dp === undefined ? 3 : dp); return Math.round(n * p) / p; }

/** 1500, 'mass' -> "1.5 kg"; 650 -> "650 g"; 2250, 'volume' -> "2.25 L". */
function fmtBase_(base, dim) {
  base = num_(base);
  if (dim === 'mass') return Math.abs(base) >= 1000 ? roundQty_(base / 1000) + ' kg' : roundQty_(base, 1) + ' g';
  if (dim === 'volume') return Math.abs(base) >= 1000 ? roundQty_(base / 1000) + ' L' : roundQty_(base, 1) + ' ml';
  return roundQty_(base, 2) + ' pc';
}

/**
 * Reads a size out of free text: "75cl", "500 G", "1.5L", "6 x 1L", "12x330ml", "Prosecco Doc 75cl".
 * Returns { qty, unit, base, dim } for the whole pack, or null.
 */
function parseSize_(text) {
  const s = str_(text).replace(/,(\d)/g, '.$1');
  if (!s) return null;
  const re = /(?:(\d+(?:\.\d+)?)\s*[x×*]\s*)?(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|[a-zA-Z]+)\b/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const info = unitInfo_(m[3]);
    if (!info || info.dim === 'count') continue;           // "6 pcs" in a name is not a content size
    const mult = m[1] ? num_(m[1]) : 1;
    const qty = num_(m[2]) * mult;
    if (!(qty > 0)) continue;
    return { qty: qty, unit: info.label || info.key, base: qty * info.f, dim: info.dim };
  }
  return null;
}

/** Content of ONE stock unit of a product (see top of file). Returns null if unknown. */
function productContent_(p) {
  let c = null, source = '';
  const cq = num_(p.ContentQty), cu = str_(p.ContentUnit);
  if (cq > 0 && unitInfo_(cu)) {
    const b = toBase_(cq, cu);
    c = { qty: cq, unit: unitInfo_(cu).label || unitKey_(cu), base: b.base, dim: b.dim }; source = 'set';
  }
  if (!c) { c = parseSize_(p.PackSize); if (c) source = 'pack size'; }
  if (!c) { c = parseSize_(p.Name); if (c) source = 'name'; }
  if (!c) {
    const info = unitInfo_(p.Unit);
    if (info) { c = { qty: 1, unit: info.label || info.key, base: info.f, dim: info.dim }; source = 'unit'; }
  }
  if (!c) return null;
  return {
    base: c.base, dim: c.dim, baseUnit: UNIT_BASE[c.dim], source: source,
    label: fmtBase_(c.base, c.dim), per: str_(p.Unit) || 'unit',
  };
}

/** Sent to the browser in bootstrap so the web app converts with the same table. */
function unitsForClient_() {
  const defs = {};
  Object.keys(UNIT_DEFS).forEach(k => { defs[k] = { dim: UNIT_DEFS[k].dim, f: UNIT_DEFS[k].f, label: UNIT_DEFS[k].label || k }; });
  return { defs: defs, choices: UNIT_CHOICES, base: UNIT_BASE };
}
