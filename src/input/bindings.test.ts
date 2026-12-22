// Run: npx tsx src/input/bindings.test.ts
import { bindKey, keyConflict, resetBindings, swapKey } from './bindings';

let fails = 0;
function check(name: string, ok: boolean) {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}
(globalThis as unknown as { localStorage: Pick<Storage, 'removeItem'> }).localStorage = { removeItem: () => undefined };

const b = resetBindings();
const keyOfBrake = b.keys.brake[0];
const keyOfPedal = b.keys.pedal[0];
check('a key of another action is a conflict', keyConflict(b, 'pedal', keyOfBrake)?.action === 'brake');
check('a free key is no conflict', keyConflict(b, 'pedal', 'KeyZ') === null);
check('the own key is no conflict', keyConflict(b, 'pedal', keyOfPedal) === null);
const s = resetBindings();
swapKey(s, 'pedal', 0, keyOfBrake);
check('swap: pedal gets the brake key', s.keys.pedal[0] === keyOfBrake);
check('swap: brake gets the old pedal key', s.keys.brake.includes(keyOfPedal) && !s.keys.brake.includes(keyOfBrake));
const t = resetBindings();
bindKey(t, 'pedal', 0, keyOfBrake);
check('take: brake loses the key', !t.keys.brake.includes(keyOfBrake) && t.keys.pedal[0] === keyOfBrake);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
