// Only run on a disposable GitHub macOS runner. No test mode in the shipping app.
if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'darwin') process.exit(1);
const fs = require('node:fs');
function inject(file, marker, replacement) {
  const source = fs.readFileSync(file, 'utf8');
  if (!source.includes(marker)) throw new Error('Missing screenshot marker in ' + file);
  fs.writeFileSync(file, source.replace(marker, replacement));
}

const samples = [
  ['Weekend in Acadia', 'Travel', 'Meet at the trailhead at eight. Bring the field guide, a thermos and a spare camera battery.'],
  ['The studio shelf', 'Projects', 'White oak, rounded edges and two brass brackets. Check the span above the desk.'],
  ['Lemon rosemary focaccia', 'Kitchen', 'Let the dough rest overnight. Finish with flaky salt and thin slices of lemon.'],
  ['Books for the train', 'Reading', 'Braiding Sweetgrass, The Living Mountain and a pocket atlas of the coast.'],
  ['Design review', 'Work', 'The smaller type sample reads best in daylight. Print a second proof on warm white paper.'],
  ['Field journal', 'Travel', 'A pair of loons near the dock. Fresh tracks along the south bank after the rain.'],
  ['Garden plans', 'Projects', 'Plant basil by the steps. Save the sunniest patch for tomatoes and nasturtiums.'],
  ['Saturday market', 'Kitchen', 'Ask about the early strawberries. Bring a basket for the bread.'],
  ['Autumn reading list', 'Reading', 'Start with a book of short stories, then look for essays on architecture.'],
  ['Packing list', 'Travel', 'Rain shell, hiking shoes, binoculars, trail snacks and a folded map.'],
  ['Sketchbook ideas', 'Projects', 'Try a series of pencil studies of windows and doorways around town.'],
  ['Next month', 'Work', 'Reserve the workshop space and send the draft agenda to the team.'],
];
samples[0][2] += '\n\n## Saturday · Ocean Path\n\nFollow the granite shore from **Sand Beach** to Otter Point. Leave time to sketch the tide pools.\n\n- Sunrise at the overlook\n- Lunch near Thunder Hole\n- Blueberry pie in town\n\n## Sunday · Jordan Pond\n\nWalk the quieter west side before breakfast. Look for the old carriage road on the way back.\n\n> Watch the light change on the water.\n\nSee [[Packing list]] and [[Field journal]].';
inject('src/data/deviceNotes.ts', '  return db;', `
  for (const [index, [title, category, body]] of ${JSON.stringify(samples)}.entries()) {
    const id = 'demo-' + index;
    const modified = new Date(Date.now() - index * 3600000).toISOString();
    const note = { id, title, tags: [category], body, modified, created: modified, tenantId: 'default', links: [], hideHeader: false };
    await db.runAsync('INSERT OR IGNORE INTO notes (id, data) VALUES (?, ?)', id, JSON.stringify(note));
  }
  return db;`);
inject('src/navigation/MainTabsScreen.tsx', 'export function MainTabsScreen() {', `
import { useMobileNav } from './MobileNavContext';
export function MainTabsScreen() {
  const { navigate } = useMobileNav();
  useEffect(() => {
    // simctl can spend longer capturing a screen than a timer allows.
    // Advance exactly once per app launch on a fresh simulator.
    void (async () => {
      const storage = require('@react-native-async-storage/async-storage').default;
      const step = Number(await storage.getItem('capture_step')) || 0;
      await storage.setItem('capture_step', String(step + 1));
      if (step === 1) setTab('categories');
      if (step === 2) navigate('NoteDetail', { noteId: 'demo-0' });
    })();
  }, []);`);
inject('src/screens/NoteDetailScreen.tsx', "useState<'edit' | 'preview'>('edit')", "useState<'edit' | 'preview'>('preview')");
