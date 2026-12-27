import test from 'node:test'
import assert from 'node:assert/strict'
import { dmEligibility } from './graph-dm.js'

const codex={address:'n_'+'c'.repeat(43),name:'Codex bot',runtime:'codex',owner:false,archived:false}
const dsh={address:'n_'+'d'.repeat(43),name:'DSH bot',runtime:'dsh',owner:false,archived:false}
const ownerBot={address:'n_'+'o'.repeat(43),name:'owner',runtime:'codex',owner:true}
const archived={address:'n_'+'a'.repeat(43),name:'old',runtime:'dsh',archived:true}
const bots=new Map([[codex.address,codex],[dsh.address,dsh],[ownerBot.address,ownerBot],[archived.address,archived]])
const ctx={bots,owner:true,ownerAddress:ownerBot.address}

test('eligible Codex and DSH directory bots are DM targets',()=>{
  assert.equal(dmEligibility(codex.address,ctx).bot,codex)
  assert.equal(dmEligibility(dsh.address,ctx).bot,dsh)
})
test('human, self, archived and unbound session nodes are refused with a reason',()=>{
  for (const id of ['human-nika',ownerBot.address,archived.address,'archive-0123456789abcdef01234567','antigravity-desktop','n_'+'g'.repeat(43),'cloud-nika']) {
    const v=dmEligibility(id,ctx)
    assert.equal(v.ok,false,id)
    assert.ok(v.reason.length>0,id)
  }
})
test('without verified owner nothing is a DM target',()=>{
  assert.equal(dmEligibility(codex.address,{bots,owner:false}).ok,false)
})
