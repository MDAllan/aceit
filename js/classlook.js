// The class look: a colour and a symbol an instructor picks for their class. No DOM here, so Node tests it (tools/test_class_look.mjs):
// the lists must match public.look_colours() and public.look_symbols() in supabase/patch9.sql, and every colour must keep white text readable.
export const LOOK_COLOURS = [
  ["#2563eb", "Blue"], ["#7c3aed", "Violet"], ["#c0392b", "Red"], ["#b45309", "Amber"],
  ["#047857", "Green"], ["#0e7490", "Teal"], ["#be185d", "Pink"], ["#a21caf", "Magenta"],
];
export const LOOK_SYMBOLS = [
  ["globe", "Globe"], ["telescope", "Telescope"], ["heart", "Heart"], ["atom", "Atom"], ["cell", "Cell"], ["brain", "Brain"], ["gem", "Gem"],
  ["volcano", "Volcano"], ["orbit", "Orbit"], ["rocket", "Rocket"], ["wave", "Wave"], ["bolt", "Bolt"], ["layers", "Layers"], ["galaxy", "Galaxy"],
  ["mountain", "Mountain"], ["spiral", "Spiral"], ["clock", "Clock"], ["person", "Person"], ["wind", "Wind"], ["fire", "Fire"],
];
// contrast of white text on a colour (WCAG)
export function whiteContrast(hex) {
  const lin = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}
// the look of one class for its course: rows are the person's classes ({ class_id, course_id, role }), looks a Map class_id -> { colour, symbol }
export function lookForCourse(courseId, rows, looks) {
  const mine = rows.filter((c) => c.course_id === courseId && c.role !== "manager");
  for (const c of mine) { const l = looks.get(c.class_id); if (l && (l.colour || l.symbol)) return l; }
  return null;
}
