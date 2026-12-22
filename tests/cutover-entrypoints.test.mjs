import test from 'node:test';
import assert from 'node:assert/strict';
test('both Supabase handlers request the configured cutover without publishing it', async () => {
  const originalDeno = globalThis.Deno;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('No network in release tests'); };
  try {
    for (const [name, expected] of [['entry',false],['staging',true]]) {
      const reads = []; let handle;
      globalThis.Deno = {
        env:{get(key){ reads.push(key); return key === 'PRACHAT_FREE_GRANT_CUTOVER_MS' ? '1990000000000' : ''; }},
        serve(callback){ handle = callback; },
      };
      await import('../supabase/'+name+'.mjs');
      assert.equal(reads.filter(k=>k==='PRACHAT_FREE_GRANT_CUTOVER_MS').length,1);
      assert.equal(typeof handle,'function');
      const r=await handle(new Request('https://fixture.invalid/prachat/health'));
      assert.equal(r.status,200);
      const body=await r.json();
      assert.equal(body.testOnly,expected);
      assert.equal(body.livePaymentsEnabled,false);
      assert.doesNotMatch(JSON.stringify(body),/1990000000000|FREE_GRANT_CUTOVER/);
    }
  } finally {
    if (originalDeno === undefined) delete globalThis.Deno;
    else globalThis.Deno = originalDeno;
    globalThis.fetch = originalFetch;
  }
});
