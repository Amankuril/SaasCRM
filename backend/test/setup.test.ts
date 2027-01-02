import { afterEach, beforeEach, expect, it } from 'vitest';
import { done, institute, type Institute } from './eduHelpers.js';

let I: Institute;
beforeEach(async () => {
  I = await institute();
});
afterEach(done);

type Steps = Record<string, { done: boolean; count: number }>;
const steps = async () => (await I.get('/setup').expect(200)).body.steps as Steps;

it('ticks a step off when the record is there, and never by itself', async () => {
  const before = await steps();
  expect(before.students).toEqual({ done: false, count: 0 });
  expect(before.attendance!.done).toBe(false);
  expect(before.payments!.done).toBe(false);
  expect(before.details!.done).toBe(false);

  const b = await I.batch(null, 'Setup');
  await I.student(b, 'Asha');
  await I.patch('/institute', { address: '12 MP Nagar', phone: '0755 4001234' }).expect(200);
  const after = await steps();
  expect(after.courses!.done && after.batches!.done && after.details!.done).toBe(true);
  expect(after.students).toEqual({ done: true, count: 1 });
  expect(after.attendance!.done).toBe(false);
});
