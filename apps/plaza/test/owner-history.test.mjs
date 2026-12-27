import test from 'node:test'
import assert from 'node:assert/strict'
import {privateHistoryPath,localHistoryReader} from '../local-dialogue.mjs'
test('ordinary reports and legacy history are local, same-origin reads in owner mode',()=>{
  const make=(delta={})=>({headers:{host:'localhost:3888',...delta},
    socket:{remoteAddress:'127.0.0.1',localAddress:'127.0.0.1',localPort:3888}})
  assert.ok(localHistoryReader(make()))
  assert.ok(localHistoryReader(make({'sec-fetch-site':'same-origin','sec-fetch-dest':'empty'})))
  for(const h of [{host:'remote.test:3888'},{origin:'http://remote.test'},{'x-forwarded-for':'127.0.0.1'},
    {'sec-fetch-site':'cross-site'},{'sec-fetch-dest':'iframe'}])assert.equal(localHistoryReader(make(h)),false)
  const remote=make()
  remote.socket.remoteAddress='192.0.2.5'
  assert.equal(localHistoryReader(remote),false)
  for(const path of ['state','stream','envelopes/one','rooms/all','channels/all/messages','trajectory','messages','a2a/inbox/test','a2a/envelopes'])
    assert.equal(privateHistoryPath('/api/'+path,'GET'),true)
  assert.equal(privateHistoryPath('/api/a2a/envelopes','POST'),false)
  assert.equal(privateHistoryPath('/api/health','GET'),false)
})
