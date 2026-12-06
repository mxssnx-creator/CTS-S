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
