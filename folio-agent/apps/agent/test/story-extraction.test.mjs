import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { bindExtraction } from '../src/story-extraction.ts'

test('candidate extraction binds exact sources, separates reveal and awareness, and declines missing evidence', () => {
  const sources = ['投信','发现'].map((text,index)=>({
    work:'tidepost', version:1, chapter:'letter', key:'evidence/block/p'+index, text, source:'manifest',
    digest:createHash('sha256').update(text+'\0manifest').digest('hex')
  }))
  const target={domain:'event',subject:'letter',predicate:'action',key:'letter'}
  const value={text:'信被投进邮筒。',assertionType:'fact',confidence:1,evidence:[1],reveal:2,awareness:{mio:1}}
  const bind=(raw,group=sources)=>bindExtraction(group,target,raw,'test-model')
  const claim=bind(value)
  assert.equal(claim.evidence[0].digest,sources[0].digest)
  assert.equal(claim.reveal.key,sources[1].key)
  assert.equal(claim.awareness.mio.key,sources[0].key)
  assert.throws(()=>bind({...value,reveal:4}))
  assert.throws(()=>bind({...value,evidence:[1,1]}))
  assert.throws(()=>bind({...value,awareness:{mio:4}}))
  assert.throws(()=>bind({missing:true}))
  assert.throws(()=>bind(value,[sources[0],{...sources[1],work:'other'}]))
  assert.throws(()=>bind(value,[{...sources[0],text:'编辑改变原文'}]))
})
