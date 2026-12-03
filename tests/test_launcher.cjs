const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
test('new tab action always creates the packaged desk rather than activating an existing tab',async()=>{
  const handlers={},created=[],elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{value:'',options:[],addEventListener:(event,fn)=>{handlers[id+':'+event]=fn;},replaceChildren(){},append(){}});return elements.get(id);};
  const context=vm.createContext({document:{getElementById:el},window:{close(){}},chrome:{runtime:{getURL:path=>'chrome-extension://test/'+path,sendMessage:async()=>({tabs:[],cacheCount:0})},windows:{getCurrent:async()=>({id:7})},tabs:{create:async value=>created.push(value),query:()=>{throw Error('must not search existing tabs');}}}});
  vm.runInContext(fs.readFileSync('browser_extension/popup.js','utf8'),context);
  await Promise.resolve();await handlers['open-tab:click']();
  assert.equal(created[0].url,'chrome-extension://test/desk.html');assert.equal(created[0].windowId,7);
});
test('the worker and desktop ship inside the extension',()=>{
  const manifest=JSON.parse(fs.readFileSync('browser_extension/manifest.json','utf8'));
  assert.deepEqual(manifest.permissions.sort(),['sidePanel','storage']);
  assert.ok(manifest.host_permissions.every(host=>host.startsWith('https://')));
  assert.equal(manifest.externally_connectable,undefined);
  assert.equal(manifest.web_accessible_resources,undefined);
  assert.equal(manifest.background.type,'module');
  assert.ok(fs.existsSync('browser_extension/'+manifest.background.service_worker));
});
