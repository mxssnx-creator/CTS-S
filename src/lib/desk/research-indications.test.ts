import assert from 'node:assert/strict';
import test from 'node:test';
import { NEW_SIGNALS, researchDirection } from './research-indications.ts';

test('new signals never inspect entry or future bars, for all windows', () => {
  const close=Array.from({ length: 60 }, (_,i)=>100+i/12+Math.sin(i));
  for (const type of NEW_SIGNALS) {
    for (const lookback of [8,16,32]) {
      const by=(v: number[])=>researchDirection(type,lookback,v,v.map(x=>x+.5),v.map(x=>x-.5),48,1,102,101);
      const changed=close.map((x,i)=>i>=48?x*10:x);
      assert.equal(by(close),by(changed));
    }
  }
});

test('inside expansion requires an actual inside bar and a closed breakout', () => {
  const close = [98, 99, 99.5, 100, 100.3, 100.7, 101.2, 120];
  const high = [99, 100, 100.5, 100.5, 101, 100.9, 101.5, 120];
  const low = [97, 98, 99, 99.5, 100, 100.45, 100.8, 119];
  assert.equal(researchDirection('inside-expansion', 4, close, high, low, 7, 1, 101, 100), 'long');
  low[5] = 99.9;
  assert.equal(researchDirection('inside-expansion', 4, close, high, low, 7, 1, 101, 100), null);
});

test('swing reclaim requires a breached range and a reclaim on the closed bar', () => {
  const close = [100, 100, 100.5, 100, 101, 101, 101.25];
  const high = [102, 102, 103, 102, 103, 104, 102];
  const low = [100, 100, 100, 100, 100, 100, 99.8];
  assert.equal(researchDirection('swing-reclaim', 4, close, high, low, 7, 1, 101, 100), 'long');
  low[6] = 100;
  assert.equal(researchDirection('swing-reclaim', 4, close, high, low, 7, 1, 101, 100), null);
});
