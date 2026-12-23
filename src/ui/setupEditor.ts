import { GEARINGS, PRESSURES, SUSPENSIONS, TYRES, parseSetup, type BikeSetup } from '../physics/setup';

const OPTIONS = {
  tyre: { label: 'Tyres', values: TYRES, names: { dry: 'Dry tyres', mud: 'Mud tyres' }, help: 'Dry tyres roll fast on dry and damp ground. Mud tyres bite in the wet and drag on dry ground.' },
  pressure: { label: 'Pressure', values: PRESSURES, names: { low: 'Low', mid: 'Medium', high: 'High' }, help: 'Low pressure grips more and soaks up small bumps, rolls a little slower, and with Realism on it flats more easily on rock.' },
  susp: { label: 'Suspension', values: SUSPENSIONS, names: { soft: 'Soft', bal: 'Balanced', firm: 'Firm' }, help: 'Soft keeps grip on roots and rock. Firm pumps and pedals better and is a little faster on smooth ground.' },
  gear: { label: 'Gearing', values: GEARINGS, names: { short: 'Short', mid: 'Medium', tall: 'Tall' }, help: 'Short accelerates harder out of the gate and slow turns. Tall pedals to a higher speed.' },
} as const;

type Key = keyof typeof OPTIONS;

/** The editors on the page (the menu and the weekend screen): a change in one shows in the others. */
const editors: (() => void)[] = [];

/** Bike setup selects in a container: four labelled selects with a short help line. */
export function setupEditor(box: HTMLElement, get: () => BikeSetup, set: (s: BikeSetup) => void) {
  box.textContent = '';
  box.classList.add('setup-row');
  const selects: Partial<Record<Key, HTMLSelectElement>> = {};
  const help = document.createElement('div');
  help.className = 'ctl-note setup-help';
  for (const key of Object.keys(OPTIONS) as Key[]) {
    const o = OPTIONS[key];
    const label = document.createElement('label');
    label.className = 'setup-pick';
    const span = document.createElement('span');
    span.textContent = o.label;
    const sel = document.createElement('select');
    sel.dataset.setup = key;
    sel.setAttribute('aria-label', o.label);
    for (const v of o.values) {
      const op = document.createElement('option');
      op.value = v;
      op.textContent = (o.names as Record<string, string>)[v];
      sel.appendChild(op);
    }
    sel.addEventListener('change', () => {
      const s = parseSetup({ ...get(), [key]: sel.value });
      set(s);
      help.textContent = o.help;
      for (const f of editors) f();
    });
    sel.addEventListener('focus', () => (help.textContent = o.help));
    label.append(span, sel);
    box.appendChild(label);
    selects[key] = sel;
  }
  box.appendChild(help);
  const refresh = () => {
    const s = get();
    for (const key of Object.keys(selects) as Key[]) selects[key]!.value = s[key];
  };
  editors.push(refresh);
  refresh();
}

/** Show the current setup in every editor (after a change from elsewhere, e.g. the debug hook). */
export function refreshSetupEditors() {
  for (const f of editors) f();
}
