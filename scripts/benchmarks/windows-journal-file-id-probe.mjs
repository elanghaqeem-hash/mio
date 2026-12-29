// Diagnostic only: Node stat identities, not a native Win32 handle guarantee.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileIdentity as identity,devComparable,sameFile as equal} from './windows-file-identity.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mio-file-id-'));
const target=path.join(root,'journal'), replacement=path.join(root,'replacement'), moved=path.join(root,'original');
let fd;
try {
  fs.writeFileSync(target,'original',{flag:'wx'});
  fs.writeFileSync(replacement,'replacement',{flag:'wx'});
  const before=identity(fs.lstatSync(target,{bigint:true}));
  fd=fs.openSync(target,'r');
  const held=identity(fs.fstatSync(fd,{bigint:true}));
  const other=identity(fs.lstatSync(replacement,{bigint:true}));
  // Emit the compared values before asserting: a bare exit code cannot distinguish an
  // unavailable file index (ino 0) from two genuinely inconsistent identities.
  console.log(JSON.stringify({diagnosis:'file-identity-inputs',platform:process.platform,
    node:process.version,tmpdirRoot:path.parse(os.tmpdir()).root,
    lstatDev:String(before.dev),lstatIno:String(before.ino),
    fstatDev:String(held.dev),fstatIno:String(held.ino),
    otherDev:String(other.dev),otherIno:String(other.ino),
    lstatInoUnavailable:before.ino===0n,fstatInoUnavailable:held.ino===0n,
    // When false, this runtime exposes no device id on one side, so the comparison
    // below rests on the file index alone and cross-volume distinction is unverified.
    pathnameDeviceIdComparable:devComparable(before,held)}));
  assert.ok(equal(before,held),'pathname/handle identity unavailable or inconsistent');
  assert.ok(!equal(held,other)&&other.ino!==0n,'distinct file identity unavailable');
  let outcome;
  try {fs.renameSync(target,moved);}
  catch(e) {if(!['EPERM','EACCES','EBUSY'].includes(e.code))throw e; outcome='rename_blocked';}
  if(!outcome){
    fs.renameSync(replacement,target);
    assert.ok(!equal(held,identity(fs.lstatSync(target,{bigint:true}))),'replacement not detected');
    assert.ok(equal(held,identity(fs.fstatSync(fd,{bigint:true}))),'held file identity changed');
    assert.equal(fs.readFileSync(fd,'utf8'),'original');
    outcome='replacement_detected';
  }
  console.log(JSON.stringify({platform:process.platform,node:process.version,outcome,
    productionDurability:false,nativeWin32HandleVerified:false,
    crossVolumeIdentityVerified:false}));
} finally {if(fd!==undefined)fs.closeSync(fd);fs.rmSync(root,{recursive:true,force:true});}
